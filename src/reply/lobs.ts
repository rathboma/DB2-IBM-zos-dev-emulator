import { getCodec } from '../codec/ccsid'
import { SqlType } from '../engine/types'
import type { WireField } from './columns'

/**
 * How the client asked for LOB values in OPNQRY. Without DYNDTAFMT every
 * non-empty value goes as an EXTDTA object after the row. With it, values
 * up to SMLDTASZ bytes go inside the row, up to MEDDTASZ as EXTDTA, and
 * larger ones stay on the server behind a progressive reference that the
 * client reads with GETNXTCHK.
 */
export interface LobFormat {
  dynamic: boolean
  small: number
  medium: number
}

/** Where a row's LOB values go when they do not travel inside it. */
export interface LobSink {
  format: LobFormat
  /** An EXTDTA body to send after the query block that ends this row. */
  external(body: Buffer): void
  /** Keep the value on the server; returns its 8-byte progressive reference. */
  reference(value: Buffer, nullable: boolean): Buffer
}

const STATUS_INLINE = 0x01
const STATUS_EXTDTA = 0x02
const STATUS_REFERENCE = 0x03

export const isLob = (f: WireField) =>
  f.type.sqlType === SqlType.BLOB ||
  f.type.sqlType === SqlType.CLOB ||
  f.type.sqlType === SqlType.DBCLOB ||
  f.type.sqlType === SqlType.XML

/** A LOB value's bytes on the wire: BLOB as is, CLOB and DBCLOB in the field's CCSID. */
export function lobBytes(v: unknown, f: WireField): Buffer {
  if (f.type.sqlType === SqlType.BLOB) return Buffer.from(v as Uint8Array)
  return getCodec(f.ccsid).encode(String(v))
}

/**
 * The placeholder a LOB value leaves in its row (an optional status byte,
 * then the 8-byte length in bytes, or characters for DBCLOB), and the value
 * itself when it travels inside the row.
 */
export function encodeLob(v: unknown, f: WireField, sink: LobSink): Buffer {
  const bytes = lobBytes(v, f)
  const length = Buffer.alloc(8)
  length.writeBigUInt64BE(
    BigInt(f.type.sqlType === SqlType.DBCLOB ? bytes.length / 2 : bytes.length),
  )
  const external = () => {
    if (bytes.length > 0)
      sink.external(f.type.nullable ? Buffer.concat([Buffer.of(0), bytes]) : bytes)
  }
  const { format } = sink
  if (!format.dynamic) {
    external()
    return length
  }
  if (bytes.length <= format.small) return Buffer.concat([Buffer.of(STATUS_INLINE), length, bytes])
  if (bytes.length <= format.medium) {
    external()
    return Buffer.concat([Buffer.of(STATUS_EXTDTA), length])
  }
  const ref = sink.reference(bytes, f.type.nullable)
  return Buffer.concat([Buffer.of(STATUS_REFERENCE), length, ref])
}
