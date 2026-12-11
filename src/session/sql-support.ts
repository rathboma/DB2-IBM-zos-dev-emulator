import { getCodec } from '../codec/ccsid'
import type { Prepared, RunResult } from '../engine/database'
import { SqlError, fromSqlite } from '../engine/sql-error'
import { endUow, rdbReply, Svrcod } from '../reply/messages'
import { sqlcard } from '../reply/sqlca'
import type { SqlCa, SqlcaContext } from '../reply/sqlca'
import { CP } from '../wire/codepoints.generated'
import { ProtocolViolation } from '../wire/errors'
import { findObject, object, reply } from './command'
import type { Command, ReplyItem } from './command'
import type { Connection } from './connection'
import { checkBound, parsePkgnamcsn, sectionKey } from './packages'
import type { PackageRef } from './packages'
import { decodeSqldta } from './parameters'

export const sqlcaContext = (conn: Connection): SqlcaContext => ({
  codec: getCodec(conn.config.ebcdic.sbcs),
  location: conn.config.location,
})

/** SQLCARD for an error (or warning) the statement raised. */
export const errorCard = (conn: Connection, err: unknown): ReplyItem => {
  const e = fromSqlite(err)
  return object(
    sqlcard({ sqlcode: e.sqlcode, sqlstate: e.sqlstate, tokens: e.tokens }, sqlcaContext(conn)),
  )
}

/** The package section a command names, after checking the package exists. */
export function section(conn: Connection, cmd: Command): PackageRef {
  const ref = parsePkgnamcsn(cmd.params.get(CP.PKGNAMCSN), conn.ddm)
  checkBound(ref, conn.config.packages)
  return ref
}

/** Statement text from SQLSTT: the mixed part, else the single-byte part. */
export function statementText(conn: Connection, cmd: Command): string {
  const data = findObject(cmd, CP.SQLSTT)
  if (!data) throw new ProtocolViolation('no SQLSTT')
  const client = conn.client!
  const parts: string[] = []
  let pos = 0
  for (const ccsid of [client.ccsids.mixed, client.ccsids.sbcs]) {
    if (pos >= data.length || data[pos] === 0xff) {
      pos++
      continue
    }
    let len = data.readUInt32BE(pos + 1)
    if (pos + 5 + len > data.length) len = data.readUInt32LE(pos + 1)
    parts.push(getCodec(ccsid).decode(data.subarray(pos + 5, pos + 5 + len)))
    pos += 5 + len
  }
  return parts.join('')
}

/** Parameter values from the SQLDTA (and EXTDTA) objects of a command, one set per SQLDTA. */
export function parameterSets(conn: Connection, cmd: Command): unknown[][] {
  const sets: unknown[][] = []
  for (let i = 0; i < cmd.objects.length; i++) {
    if (cmd.objects[i]!.codePoint !== CP.SQLDTA) continue
    const extdta: Buffer[] = []
    for (let k = i + 1; k < cmd.objects.length && cmd.objects[k]!.codePoint === CP.EXTDTA; k++)
      extdta.push(cmd.objects[k]!.data)
    sets.push(decodeSqldta(cmd.objects[i]!.data, extdta, conn.client!))
  }
  return sets
}

/**
 * The statement prepared in a section, or the error its PREPARE got. A
 * section with none fails as z/OS does: -514 for a cursor (OPEN, DESCRIBE),
 * -518 for EXECUTE.
 */
export function preparedIn(conn: Connection, ref: PackageRef, execute = false): Prepared {
  const state = conn.sections.get(sectionKey(ref))
  if (state?.error) throw state.error
  if (!state?.prepared) {
    if (execute) throw new SqlError(-518, '07003', [])
    throw new SqlError(-514, '26501', [`S${ref.section}`])
  }
  return state.prepared
}

/** Replies for a statement that ran: RDBUPDRM on the first change of a unit of work, then SQLCARD. */
export function ranReply(conn: Connection, p: Prepared, result: RunResult): ReplyItem[] {
  const out: ReplyItem[] = []
  const writes = p.kind === 'dml' || p.kind === 'ddl'
  if (writes && !conn.updated) {
    conn.updated = true
    out.push(reply(rdbReply(CP.RDBUPDRM, Svrcod.INFO, conn.config.location, conn.ddm)))
  }
  if (p.kind === 'commit' || p.kind === 'rollback') {
    endUnitOfWork(conn, p.kind === 'commit')
    out.push(reply(endUow(p.kind === 'commit', conn.config.location, conn.ddm)))
  }
  const ca: SqlCa = result.noRows
    ? { sqlcode: 100, sqlstate: '02000', errd: [0, 0, 0, -1, 0, 0] }
    : { sqlcode: 0, sqlstate: '00000', errd: [0, 0, result.rowCount, -1, 0, 0] }
  out.push(object(sqlcard(ca, sqlcaContext(conn))))
  return out
}

/**
 * End the unit of work: commit or roll back, and close cursors not held.
 * Without KEEPDYNAMIC, prepared statements go too, except those of held
 * cursors still open.
 */
export function endUnitOfWork(conn: Connection, commit: boolean) {
  if (commit) conn.db.commit(conn.id)
  else conn.db.rollback(conn.id)
  conn.updated = false
  for (const [id, q] of conn.queries) if (!q.hold || !commit) conn.queries.delete(id)
  if (conn.config.keepDynamic) return
  const open = new Set([...conn.queries.values()].map((q) => q.section))
  for (const key of conn.sections.keys()) if (!open.has(key)) conn.sections.delete(key)
}
