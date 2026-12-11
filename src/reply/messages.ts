import type { Codec } from '../codec/ccsid'
import { CP } from '../wire/codepoints.generated'
import { ddm, u16, u64, u8 } from '../wire/ddm'

/** Severity codes of reply messages. */
export const Svrcod = { INFO: 0, WARNING: 4, ERROR: 8, SEVERE: 16 } as const

/** RDBNAM as DDM sends it: 18 bytes, blank padded, in the DDM CCSID. */
export function rdbnam(name: string, codec: Codec): Buffer {
  return ddm(CP.RDBNAM, codec.encode(name.padEnd(18)))
}

export const svrcod = (v: number) => u16(CP.SVRCOD, v)

/** A reply message carrying SVRCOD and RDBNAM, plus any other parameters. */
export function rdbReply(
  cp: number,
  severity: number,
  location: string,
  codec: Codec,
  ...extra: Buffer[]
): Buffer {
  return ddm(cp, svrcod(severity), rdbnam(location, codec), ...extra)
}

export const endUow = (committed: boolean, location: string, codec: Codec) =>
  ddm(
    CP.ENDUOWRM,
    svrcod(Svrcod.WARNING),
    u8(CP.UOWDSP, committed ? 1 : 2),
    rdbnam(location, codec),
  )

/** CMDNSPRM: the command is not supported. */
export const commandNotSupported = (command: number) =>
  ddm(CP.CMDNSPRM, svrcod(Svrcod.ERROR), u16(CP.CODPNT, command))

/** PRCCNVRM: conversational protocol error (e.g. SQL before ACCRDB). */
export const protocolError = (code: number) =>
  ddm(CP.PRCCNVRM, svrcod(Svrcod.ERROR), u8(CP.PRCCNVCD, code))

/** SYNTAXRM: a command or object the server cannot parse. */
export const syntaxError = (code: number, codePoint: number) =>
  ddm(CP.SYNTAXRM, svrcod(Svrcod.ERROR), u8(CP.SYNERRCD, code), u16(CP.CODPNT, codePoint))

export interface OpenQueryInfo {
  fixedRow: boolean
  hold: boolean
  updatable: boolean
  instance: bigint
}

/** OPNQRYRM: the cursor is open. */
export function openQueryReply(q: OpenQueryInfo): Buffer {
  return ddm(
    CP.OPNQRYRM,
    svrcod(Svrcod.INFO),
    u16(CP.QRYPRCTYP, q.fixedRow ? CP.FIXROWPRC : CP.LMTBLKPRC),
    u8(CP.SQLCSRHLD, q.hold ? 0xf1 : 0xf0),
    u8(CP.QRYATTSCR, 0xf0),
    u8(CP.QRYATTSNS, 0x01),
    u8(CP.QRYATTUPD, q.updatable ? 0x04 : 0x01),
    u64(CP.QRYINSID, q.instance),
  )
}
