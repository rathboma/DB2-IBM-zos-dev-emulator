import { getCodec } from '../codec/ccsid'
import type { Prepared, RunResult } from '../engine/database'
import { SqlError, fromSqlite } from '../engine/sql-error'
import { wireField } from '../reply/columns'
import { endUow } from '../reply/messages'
import { sqlcard } from '../reply/sqlca'
import { emptySqldard, sqldard } from '../reply/sqldard'
import { CP } from '../wire/codepoints.generated'
import { readUnsigned } from '../wire/ddm'
import { ProtocolViolation } from '../wire/errors'
import { object, reply } from './command'
import type { Command, Handler, ReplyItem } from './command'
import type { Connection } from './connection'
import { sectionKey } from './packages'
import type { PackageRef } from './packages'
import { cntqry, clsqry, getnxtchk, opnqry } from './query-commands'
import {
  endUnitOfWork,
  errorCard,
  parameterSets,
  preparedIn,
  ranReply,
  section,
  sqlcaContext,
  statementText,
} from './sql-support'

const isTrue = (b: Buffer | undefined) => b !== undefined && b[0] === 0xf1

function prepare(conn: Connection, cmd: Command): ReplyItem[] {
  let ref: PackageRef
  try {
    ref = section(conn, cmd)
  } catch (err) {
    return [errorCard(conn, err)]
  }
  const key = sectionKey(ref)
  try {
    const prepared = conn.db.prepare(statementText(conn, cmd), conn.engine!)
    conn.sections.set(key, { prepared })
    if (!isTrue(cmd.params.get(CP.RTNSQLDA)) || prepared.kind !== 'query')
      return [object(sqlcard(undefined, sqlcaContext(conn)))]
    const typ = readUnsigned(cmd.params.get(CP.TYPSQLDA)) ?? 0
    return [describeReply(conn, prepared, typ >= 4)]
  } catch (err) {
    if (err instanceof ProtocolViolation) throw err
    conn.sections.set(key, { error: fromSqlite(err) })
    return [errorCard(conn, err)]
  }
}

export function describeReply(conn: Connection, p: Prepared, extended: boolean): ReplyItem {
  const ctx = {
    ...sqlcaContext(conn),
    sqlam: conn.sqlam,
    names: getCodec(conn.config.ebcdic.sbcs),
    extended,
  }
  const fields = p.columns.map((c) =>
    wireField(c.type, conn.config.ebcdic, conn.config.unicode, conn.config.ebcdic, {
      zonedNumeric: conn.config.profile === 'ibmi',
    }),
  )
  return object(sqldard({ sqlcode: 0, sqlstate: '00000' }, p.columns, fields, ctx))
}

function describe(conn: Connection, cmd: Command): ReplyItem[] {
  try {
    const p = preparedIn(conn, section(conn, cmd))
    const typ = readUnsigned(cmd.params.get(CP.TYPSQLDA)) ?? 0
    const input = typ === 1 || typ === 3 || typ === 5
    if (input) {
      if (p.params.length === 0) return [object(sqlcard(undefined, sqlcaContext(conn)))]
      const columns = p.params.map((type, i) => ({ name: String(i + 1), type, unnamed: true }))
      return [describeReply(conn, { ...p, columns }, typ === 5)]
    }
    if (p.columns.length === 0) {
      const ctx = {
        ...sqlcaContext(conn),
        sqlam: conn.sqlam,
        names: getCodec(conn.config.ebcdic.sbcs),
        extended: false,
      }
      return [object(emptySqldard(undefined, ctx))]
    }
    return [describeReply(conn, p, typ >= 4)]
  } catch (err) {
    return [errorCard(conn, err)]
  }
}

function executeImmediate(conn: Connection, cmd: Command): ReplyItem[] {
  try {
    section(conn, cmd)
    const p = conn.db.prepare(statementText(conn, cmd), conn.engine!)
    if (p.kind === 'query') throw new SqlError(-84, '42612', [])
    return ranReply(conn, p, p.run(conn.engine!, []))
  } catch (err) {
    if (err instanceof ProtocolViolation) throw err
    return [errorCard(conn, err)]
  }
}

function execute(conn: Connection, cmd: Command): ReplyItem[] {
  try {
    const ref = section(conn, cmd)
    const procedure = cmd.params.get(CP.PRCNAM)
    const p = procedure
      ? conn.db.prepare(`CALL ${conn.ddm.decode(procedure).trim()}`, conn.engine!)
      : preparedIn(conn, ref, true)
    const sets = parameterSets(conn, cmd)
    let total: RunResult = { rowCount: 0, noRows: false }
    for (const values of sets.length ? sets : [[]]) {
      const r = p.run(conn.engine!, values)
      total = { rowCount: total.rowCount + r.rowCount, noRows: r.noRows }
    }
    return ranReply(conn, p, total)
  } catch (err) {
    if (err instanceof ProtocolViolation) throw err
    return [errorCard(conn, err)]
  }
}

/** EXCSQLSET: SET statements (client info, CURRENT SQLID, ...), one SQLSTT each. */
function executeSet(conn: Connection, cmd: Command): ReplyItem[] {
  try {
    section(conn, cmd)
    for (const o of cmd.objects.filter((x) => x.codePoint === CP.SQLSTT)) {
      const text = statementText(conn, { ...cmd, objects: [o] })
      conn.db.prepare(text, conn.engine!).run(conn.engine!, [])
    }
    return [object(sqlcard(undefined, sqlcaContext(conn)))]
  } catch (err) {
    if (err instanceof ProtocolViolation) throw err
    return [errorCard(conn, err)]
  }
}

function commitOrRollback(commit: boolean): Handler {
  return (conn) => {
    endUnitOfWork(conn, commit)
    return [
      reply(endUow(commit, conn.config.location, conn.ddm)),
      object(sqlcard(undefined, sqlcaContext(conn))),
    ]
  }
}

export const sqlHandlers = new Map<number, Handler>([
  [CP.PRPSQLSTT, prepare],
  [CP.DSCSQLSTT, describe],
  [CP.OPNQRY, opnqry],
  [CP.GETNXTCHK, getnxtchk],
  [CP.CNTQRY, cntqry],
  [CP.CLSQRY, clsqry],
  [CP.EXCSQLIMM, executeImmediate],
  [CP.EXCSQLSTT, execute],
  [CP.EXCSQLSET, executeSet],
  [CP.RDBCMM, commitOrRollback(true)],
  [CP.RDBRLLBCK, commitOrRollback(false)],
])
