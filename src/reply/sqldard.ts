import type { Codec } from '../codec/ccsid'
import type { ResultColumn } from '../engine/describe'
import { CP } from '../wire/codepoints.generated'
import { ddm } from '../wire/ddm'
import { encodeSqlcaGroup, vcs } from './sqlca'
import type { SqlCa, SqlcaContext } from './sqlca'
import type { WireField } from './columns'

export interface SqldardContext extends SqlcaContext {
  /** Negotiated SQLAM level: 10 and above use the layout Db2 LUW 11.5 sends. */
  sqlam: number
  /** Codec for names (the single-byte slot of each name pair). */
  names: Codec
  /** Extended describe (TYPSQLDA 1, 3, 5): include SQLDXGRP. */
  extended: boolean
}

const NULL = 0xff
const PRESENT = 0x00

const short = (v: number) => {
  const b = Buffer.alloc(2)
  b.writeInt16BE(v)
  return b
}

/** An empty mixed-slot string, then the text in the single-byte slot. */
const pair = (text: string, codec: Codec) =>
  Buffer.concat([vcs(Buffer.alloc(0)), vcs(codec.encode(text))])

/**
 * SQLDARD: SQLCAGRP, SQLDHGRP, SQLNUMROW, then one SQLDAGRP per column.
 *
 * Below SQLAM 10 this is the DRDA 4 layout (as Apache Derby writes it).
 * From SQLAM 10 it adds what Db2 LUW 11.5 sends at that level: 8 bytes after
 * SQLCCSID, three empty strings closing SQLDHGRP, and two shorts and a name
 * pair in SQLDXGRP. Which level Db2 for z/OS 12/13 negotiates, and whether
 * its SQLAM 10 layout matches LUW's, is not verified (see research/).
 */
export function sqldard(
  ca: SqlCa | undefined,
  columns: ResultColumn[],
  fields: WireField[],
  ctx: SqldardContext,
): Buffer {
  const parts: Buffer[] = [encodeSqlcaGroup(ca, ctx), statementHeader(ctx), short(columns.length)]
  columns.forEach((c, i) => parts.push(column(c, fields[i]!, ctx)))
  return ddm(CP.SQLDARD, ...parts)
}

/** SQLCARD-shaped SQLDARD for a statement with no columns. */
export function emptySqldard(ca: SqlCa | undefined, ctx: SqldardContext): Buffer {
  return ddm(CP.SQLDARD, encodeSqlcaGroup(ca, ctx), statementHeader(ctx), short(0))
}

function statementHeader(ctx: SqldardContext): Buffer {
  const parts = [Buffer.of(PRESENT), Buffer.alloc(12), vcs(Buffer.alloc(0)), pair('', ctx.names)]
  if (ctx.sqlam >= 10) parts.push(Buffer.alloc(6))
  return Buffer.concat(parts)
}

function column(c: ResultColumn, f: WireField, ctx: SqldardContext): Buffer {
  const t = c.type
  const head = Buffer.alloc(16)
  head.writeInt16BE(t.precision, 0)
  head.writeInt16BE(t.scale, 2)
  head.writeBigInt64BE(BigInt(t.sqlType === 484 ? t.precision : t.length), 4)
  head.writeInt16BE((f.sqlType ?? t.sqlType) + (t.nullable ? 1 : 0), 12)
  head.writeUInt16BE(f.ccsid, 14)
  const parts: Buffer[] = [head]
  if (ctx.sqlam >= 10) parts.push(Buffer.alloc(8))
  parts.push(
    Buffer.of(PRESENT),
    short(c.unnamed ? 1 : 0),
    pair(c.name, ctx.names),
    pair('', ctx.names), // SQLLABEL
    pair('', ctx.names), // SQLCOMMENTS
    Buffer.of(NULL), // SQLUDTGRP
  )
  parts.push(ctx.extended ? extendedGroup(c, ctx) : Buffer.of(NULL))
  return Buffer.concat(parts)
}

/** SQLDXGRP: key member, updatable, generated, parameter mode, names. */
function extendedGroup(c: ResultColumn, ctx: SqldardContext): Buffer {
  const shorts = ctx.sqlam >= 10 ? 6 : 4
  const parts = [
    Buffer.of(PRESENT),
    Buffer.alloc(shorts * 2),
    vcs(c.table ? ctx.names.encode(ctx.location) : Buffer.alloc(0)), // SQLXRDBNAM
    pair('', ctx.names), // SQLXCORNAME
    pair(c.table ?? '', ctx.names), // SQLXBASENAME
    pair(c.schema ?? '', ctx.names), // SQLXSCHEMA
    pair(c.baseColumn ?? '', ctx.names), // SQLXNAME
  ]
  if (ctx.sqlam >= 10) parts.push(pair('', ctx.names))
  return Buffer.concat(parts)
}
