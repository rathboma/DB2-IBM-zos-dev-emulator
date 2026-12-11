import { fromSqlite } from '../engine/sql-error'
import { SqlError } from '../engine/sql-error'
import { wireField } from '../reply/columns'
import { openQueryReply, rdbReply, Svrcod, svrcod } from '../reply/messages'
import { queryDescriptor } from '../reply/query-data'
import type { RowContext } from '../reply/query-data'
import { NO_DATA, sqlcard } from '../reply/sqlca'
import { CP } from '../wire/codepoints.generated'
import { ddm, readUnsigned, u8 } from '../wire/ddm'
import { ProtocolViolation } from '../wire/errors'
import { object, reply } from './command'
import type { Command, ReplyItem } from './command'
import type { Connection } from './connection'
import { sectionKey } from './packages'
import { blockSizeOf, expireReferences, finished, hasLobs, nextBlocks } from './queries'
import type { OpenQuery } from './queries'
import { errorCard, parameterSets, preparedIn, section, sqlcaContext } from './sql-support'

const rowContext = (conn: Connection): RowContext => ({
  hexFloat: conn.config.hexFloat,
  dateFormat: conn.config.dateFormat,
  timeFormat: conn.config.timeFormat,
  sbcs: conn.config.ebcdic.sbcs,
})

/** OPNQFLRM and the SQLCARD saying why the cursor did not open. */
function openFailed(conn: Connection, err: unknown): ReplyItem[] {
  return [
    reply(rdbReply(CP.OPNQFLRM, Svrcod.ERROR, conn.config.location, conn.ddm)),
    errorCard(conn, err),
  ]
}

/**
 * Cursors in the CLI/JDBC packages SYSxHxyy are declared WITH HOLD (they
 * stay open across COMMIT); SYSxNxyy ones are not.
 */
const heldPackage = (id: string) => /^SYS[SL]H/.test(id)

const signed16 = (b: Buffer | undefined) => (b && b.length === 2 ? b.readInt16BE() : undefined)

/**
 * OPNQRY: run the prepared query and answer OPNQRYRM, QRYDSC and the first
 * blocks. When every row fits, ENDQRYRM and SQLCARD +100 follow at once and
 * the cursor is closed (fast implicit close, as z/OS does for read-only
 * cursors without LOBs). FOR UPDATE cursors, and ambiguous ones when
 * CURRENTDATA is YES, use fixed row protocol: no rows until CNTQRY.
 */
export function opnqry(conn: Connection, cmd: Command): ReplyItem[] {
  let q: OpenQuery
  try {
    const ref = section(conn, cmd)
    const p = preparedIn(conn, ref)
    if (p.kind !== 'query') throw new SqlError(-517, '07005', [`S${ref.section}`])
    const values = parameterSets(conn, cmd)[0] ?? []
    const { rows = [] } = p.run(conn.engine!, values)
    const cfg = conn.config
    const fixedRow = p.forUpdate || (cfg.currentData && !p.readOnly)
    const lobFormat = {
      dynamic: cmd.params.get(CP.DYNDTAFMT)?.[0] === 0xf1,
      small: Number(readUnsigned(cmd.params.get(CP.SMLDTASZ)) ?? 32767),
      medium: Number(readUnsigned(cmd.params.get(CP.MEDDTASZ)) ?? 1024 * 1024),
    }
    q = {
      instance: conn.nextQueryId++,
      section: sectionKey(ref),
      fields: p.columns.map((c) =>
        wireField(c.type, cfg.ebcdic, cfg.unicode, cfg.ebcdic, {
          lobPlaceholder: lobFormat.dynamic ? 9 : 8,
          zonedNumeric: cfg.profile === 'ibmi',
        }),
      ),
      rows,
      next: 0,
      carry: Buffer.alloc(0),
      extdta: [],
      lobFormat,
      references: new Map(),
      nextReference: 1n,
      fixedRow,
      hold: heldPackage(ref.packageId),
      blockSize: blockSizeOf(readUnsigned(cmd.params.get(CP.QRYBLKSZ))),
      maxExtra: signed16(cmd.params.get(CP.MAXBLKEXT)) ?? 0,
    }
  } catch (err) {
    return openFailed(conn, fromSqlite(err))
  }
  conn.queries.set(q.instance, q)
  const out: ReplyItem[] = [
    reply(
      openQueryReply({
        fixedRow: q.fixedRow,
        hold: q.hold,
        updatable: q.fixedRow,
        instance: q.instance,
      }),
    ),
    object(ddm(CP.QRYDSC, queryDescriptor(q.fields))),
  ]
  if (!q.fixedRow) out.push(...dataReplies(conn, q, cmd))
  return out
}

/**
 * QRYDTA blocks (and EXTDTA), then ENDQRYRM + SQLCARD +100 once the rows
 * run out. A cursor with LOB columns stays open after its last rows (no
 * fast implicit close, as on z/OS), so their progressive references can
 * still be read; it ends at the next CNTQRY.
 */
function dataReplies(conn: Connection, q: OpenQuery, cmd: Command): ReplyItem[] {
  const rowset = readUnsigned(cmd.params.get(CP.QRYROWSET))
  expireReferences(q)
  let out: ReplyItem[]
  try {
    out = nextBlocks(q, rowContext(conn), rowset).map((o) => object(ddm(o.codePoint, o.data)))
  } catch (err) {
    // A value that cannot be sent (a CCSID with no characters for it, say)
    // ends the query with an error, as a failed fetch does on Db2.
    conn.queries.delete(q.instance)
    return [
      reply(rdbReply(CP.ENDQRYRM, Svrcod.ERROR, conn.config.location, conn.ddm)),
      errorCard(conn, fetchError(err)),
    ]
  }
  if (finished(q) && (out.length === 0 || (!q.fixedRow && !hasLobs(q)))) {
    conn.queries.delete(q.instance)
    out.push(reply(rdbReply(CP.ENDQRYRM, Svrcod.WARNING, conn.config.location, conn.ddm)))
    out.push(object(sqlcard(NO_DATA, sqlcaContext(conn))))
  }
  return out
}

function fetchError(err: unknown): SqlError {
  if (err instanceof SqlError) return err
  const message = (err as Error).message
  // SQLCODE -332: no conversion defined between the CCSIDs.
  if (/CCSID|encod/i.test(message)) return new SqlError(-332, '57017', [], message)
  return new SqlError(-901, '58004', [message.slice(0, 70)], message)
}

/** QRYINSID: an 8-byte query instance id. */
function queryInstance(cmd: Command): bigint | undefined {
  const id = cmd.params.get(CP.QRYINSID)
  if (!id) return undefined
  if (id.length !== 8) throw new ProtocolViolation(`QRYINSID of ${id.length} bytes`)
  return id.readBigUInt64BE()
}

function queryNotOpen(conn: Connection): ReplyItem[] {
  return [reply(rdbReply(CP.QRYNOPRM, Svrcod.ERROR, conn.config.location, conn.ddm))]
}

export function cntqry(conn: Connection, cmd: Command): ReplyItem[] {
  const q = conn.queries.get(queryInstance(cmd) ?? -1n)
  if (!q) return queryNotOpen(conn)
  const size = readUnsigned(cmd.params.get(CP.QRYBLKSZ))
  if (size) q.blockSize = blockSizeOf(size)
  const extra = signed16(cmd.params.get(CP.MAXBLKEXT))
  if (extra !== undefined) q.maxExtra = extra
  return dataReplies(conn, q, cmd)
}

export function clsqry(conn: Connection, cmd: Command): ReplyItem[] {
  const instance = queryInstance(cmd)
  if (instance === undefined || !conn.queries.delete(instance)) return queryNotOpen(conn)
  return [object(sqlcard(undefined, sqlcaContext(conn)))]
}

/**
 * GETNXTCHK: the next chunk of a LOB value left behind a progressive
 * reference: EXTDTA (a null indicator for a nullable column, then up to
 * GETNXTLEN bytes) and ENDDTARM, whose ENDDTA says when it was the last.
 * A reference lives until the next CNTQRY on its cursor (-423 after that);
 * a closed cursor gives -501.
 */
export function getnxtchk(conn: Connection, cmd: Command): ReplyItem[] {
  const q = conn.queries.get(queryInstance(cmd) ?? -1n)
  if (!q) return [errorCard(conn, new SqlError(-501, '24501', []))]
  const ref = q.references.get(cmd.params.get(CP.GETNXTREF)?.toString('hex') ?? '')
  if (!ref) return [errorCard(conn, new SqlError(-423, '0F001', []))]
  if (cmd.params.get(CP.GETNXTFST)?.[0] === 0xf1) ref.pos = 0
  const max = readUnsigned(cmd.params.get(CP.GETNXTLEN)) ?? ref.data.length
  const chunk = ref.data.subarray(ref.pos, ref.pos + max)
  ref.pos += chunk.length
  const last = ref.pos >= ref.data.length
  return [
    object(ddm(CP.EXTDTA, ref.nullable ? Buffer.concat([Buffer.of(0), chunk]) : chunk)),
    reply(ddm(CP.ENDDTARM, svrcod(Svrcod.INFO), u8(CP.ENDDTA, last ? 0xf1 : 0xf0))),
  ]
}
