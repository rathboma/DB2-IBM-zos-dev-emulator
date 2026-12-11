import type { Codec } from '../codec/ccsid'
import { CP } from '../wire/codepoints.generated'
import { ddm } from '../wire/ddm'

/** What goes in an SQLCA. */
export interface SqlCa {
  sqlcode: number
  sqlstate: string
  tokens?: string[]
  /** SQLERRD(1..6); SQLERRD(3) is the row count of an INSERT, UPDATE or DELETE. */
  errd?: number[]
  /** SQLWARN0..A as 11 characters. */
  warn?: string
}

export interface SqlcaContext {
  /** SBCS codec of the subsystem (EBCDIC): SQLSTATE, SQLERRP and tokens. */
  codec: Codec
  location: string
}

const NULL = 0xff
const TOKEN_SEPARATOR = 0xff
/** Db2 for z/OS limits SQLERRMC to 70 bytes. */
const MAX_TOKENS = 70

export const SUCCESS: SqlCa = { sqlcode: 0, sqlstate: '00000' }
export const NO_DATA: SqlCa = { sqlcode: 100, sqlstate: '02000' }

/**
 * SQLCAGRP as Db2 for z/OS writes it: big-endian numbers, EBCDIC text,
 * SQLERRP starting with `DSN`, and message tokens joined by X'FF' in
 * SQLERRMSG_s (the single-byte slot, since a MIXED=NO subsystem has no mixed
 * CCSID). SQLDIAGGRP is always null.
 */
export function encodeSqlcaGroup(ca: SqlCa | undefined, ctx: SqlcaContext): Buffer {
  if (!ca) return Buffer.of(NULL)
  const head = Buffer.alloc(5)
  head.writeInt32BE(ca.sqlcode, 1)
  const errd = Buffer.alloc(24)
  ;(ca.errd ?? []).forEach((v, i) => errd.writeInt32BE(v, i * 4))
  const tokens = joinTokens(ca.tokens ?? [], ctx.codec)
  return Buffer.concat([
    head,
    ctx.codec.encode(ca.sqlstate.padEnd(5, '0').slice(0, 5)),
    ctx.codec.encode((ca.sqlcode < 0 ? 'DSNXRRC' : 'DSN').padEnd(8)),
    Buffer.of(0), // SQLCAXGRP present
    errd,
    ctx.codec.encode((ca.warn ?? '').padEnd(11).slice(0, 11)),
    vcs(ctx.codec.encode(ctx.location)),
    vcs(Buffer.alloc(0)), // SQLERRMSG_m
    vcs(tokens), // SQLERRMSG_s
    Buffer.of(NULL), // SQLDIAGGRP
  ])
}

function joinTokens(tokens: string[], codec: Codec): Buffer {
  const parts: Buffer[] = []
  tokens.forEach((t, i) => {
    if (i > 0) parts.push(Buffer.of(TOKEN_SEPARATOR))
    parts.push(codec.encode(t))
  })
  return Buffer.concat(parts).subarray(0, MAX_TOKENS)
}

/** A 2-byte big-endian length, then the bytes. */
export function vcs(bytes: Buffer): Buffer {
  const len = Buffer.alloc(2)
  len.writeUInt16BE(bytes.length)
  return Buffer.concat([len, bytes])
}

export function sqlcard(ca: SqlCa | undefined, ctx: SqlcaContext): Buffer {
  return ddm(CP.SQLCARD, encodeSqlcaGroup(ca, ctx))
}
