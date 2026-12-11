import { fromSqlite } from '../engine/sql-error'
import { SqlError } from '../engine/sql-error'
import { wireField } from '../reply/columns'
import { openQueryReply, rdbReply, Svrcod } from '../reply/messages'
import { queryDescriptor } from '../reply/query-data'
import type { RowContext } from '../reply/query-data'
import { NO_DATA, sqlcard } from '../reply/sqlca'
import { CP } from '../wire/codepoints.generated'
import { ddm, readUnsigned } from '../wire/ddm'
import { ProtocolViolation } from '../wire/errors'
import { object, reply } from './command'
import type { Command, ReplyItem } from './command'
import type { Connection } from './connection'
import { sectionKey } from './packages'
import { blockSizeOf, finished, nextBlocks } from './queries'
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
    q = {
      instance: conn.nextQueryId++,
      section: sectionKey(ref),
      fields: p.columns.map((c) => wireField(c.type, cfg.ebcdic, cfg.unicode, cfg.ebcdic)),
      rows,
      next: 0,
      carry: Buffer.alloc(0),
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

/** QRYDTA blocks, then ENDQRYRM + SQLCARD +100 once the rows run out. */
function dataReplies(conn: Connection, q: OpenQuery, cmd: Command): ReplyItem[] {
  const rowset = readUnsigned(cmd.params.get(CP.QRYROWSET))
  const out = nextBlocks(q, rowContext(conn), rowset).map((b) => object(ddm(CP.QRYDTA, b)))
  if (finished(q) && (out.length === 0 || !q.fixedRow)) {
    conn.queries.delete(q.instance)
    out.push(reply(rdbReply(CP.ENDQRYRM, Svrcod.WARNING, conn.config.location, conn.ddm)))
    out.push(object(sqlcard(NO_DATA, sqlcaContext(conn))))
  }
  return out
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
