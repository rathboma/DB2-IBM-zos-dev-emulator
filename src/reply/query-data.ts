import { formatDate, formatTime, normalizeTimestamp } from '../codec/datetime'
import type { DateTimeFormat } from '../codec/datetime'
import { getCodec } from '../codec/ccsid'
import { encodeDecfloat } from '../codec/decfloat'
import { encodeHexFloat, encodePacked, encodeZoned } from '../codec/numbers'
import { SqlType } from '../engine/types'
import type { WireField } from './columns'
import { encodeLob, isLob } from './lobs'
import type { LobSink } from './lobs'

const NGDA = 0x76
const CPT = 0x7f
const SQLDTAGRP = 0xd0
const PER_TRIPLET = 84
/** RLO SQLCADTA (X'E0'): SQLCAGRP once, SQLDTAGRP once. */
const RLO_SQLCADTA = [0x09, 0x71, 0xe0, 0x54, 0x00, 0x01, 0xd0, 0x00, 0x01]
/** RLO SQLDTARD (X'F0'): SQLCADTA repeated. */
const RLO_SQLDTARD = [0x06, 0x71, 0xf0, 0xe0, 0x00, 0x00]
/** First local id for overridden fields; clear of the DRDA type codes in use. */
const FIRST_LID = 0x90

/**
 * QRYDSC for the fields. A field whose CCSID is not the session's (a Unicode
 * column in an EBCDIC subsystem) gets a late environmental descriptor: an
 * MDD naming its DRDA type and an SDA with its CCSID, under a local id that
 * the NGDA entry then uses in place of the type code. The MDD class/type
 * bytes and the SDA's FD:OCA type, character size and mode are not taken
 * from a real z/OS capture.
 */
export function queryDescriptor(fields: WireField[]): Buffer {
  const lids = new Map<string, number>()
  const out: number[] = []
  const entries = fields.map((f) => {
    if (!f.override) return f.drdaType
    const key = `${f.drdaType}:${f.ccsid}`
    let lid = lids.get(key)
    if (lid === undefined) {
      lid = FIRST_LID + lids.size
      lids.set(key, lid)
      const graphic = (f.drdaType >= 0x36 && f.drdaType <= 0x3b) || (f.drdaType & ~1) === 0xcc
      out.push(0x07, 0x78, 0x00, 0x05, 0x01, 0x01, f.drdaType)
      out.push(0x0c, 0x70, lid, 0x10, ...u32(f.ccsid), graphic ? 2 : 1, 0x00, 0x7f, 0xff)
    }
    return lid
  })
  for (let i = 0; i === 0 || i < fields.length; i += PER_TRIPLET) {
    const chunk = fields.slice(i, i + PER_TRIPLET)
    out.push(3 + chunk.length * 3, i === 0 ? NGDA : CPT, i === 0 ? SQLDTAGRP : 0x00)
    chunk.forEach((f, k) => out.push(entries[i + k]!, f.length >> 8, f.length & 0xff))
  }
  out.push(...RLO_SQLCADTA, ...RLO_SQLDTARD)
  return Buffer.from(out)
}

const u32 = (v: number) => [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff]

export interface RowContext {
  hexFloat: boolean
  dateFormat: DateTimeFormat
  timeFormat: DateTimeFormat
  /** CCSID for DATE/TIME/TIMESTAMP text (the session's SBCS). */
  sbcs: number
  /** Where LOB values go; needed only for rows with LOB columns. */
  lobs?: LobSink
}

/** One QRYDTA row: null SQLCAGRP, SQLDTAGRP indicator, then each value. */
export function encodeRow(values: unknown[], fields: WireField[], ctx: RowContext): Buffer {
  const parts: Buffer[] = [Buffer.of(0xff, 0x00)]
  fields.forEach((f, i) => {
    const v = values[i]
    if (f.type.nullable) {
      if (v === null || v === undefined) {
        parts.push(Buffer.of(0xff))
        return
      }
      parts.push(Buffer.of(0x00))
    } else if (v === null || v === undefined) {
      throw new Error(`null in NOT NULL column ${i + 1}`)
    }
    if (isLob(f)) {
      if (!ctx.lobs) throw new Error('LOB column without a LOB sink')
      parts.push(encodeLob(v, f, ctx.lobs))
    } else parts.push(encodeValue(v, f, ctx))
  })
  return Buffer.concat(parts)
}

function encodeValue(v: unknown, f: WireField, ctx: RowContext): Buffer {
  const t = f.type
  switch (t.sqlType) {
    case SqlType.SMALLINT:
    case SqlType.INTEGER:
    case SqlType.BIGINT: {
      const b = Buffer.alloc(t.length)
      if (t.length === 2) b.writeInt16BE(Number(v))
      else if (t.length === 4) b.writeInt32BE(Number(v))
      else b.writeBigInt64BE(BigInt(v as bigint))
      return b
    }
    case SqlType.FLOAT: {
      const size = t.length as 4 | 8
      if (ctx.hexFloat) return encodeHexFloat(Number(v), size)
      const b = Buffer.alloc(size)
      if (size === 4) b.writeFloatBE(Number(v))
      else b.writeDoubleBE(Number(v))
      return b
    }
    case SqlType.DECIMAL:
      if ((f.drdaType & ~1) === 0x10) return encodeZoned(String(v), t.precision, t.scale)
      return encodePacked(String(v), t.precision, t.scale)
    case SqlType.BOOLEAN:
      return Buffer.of(Number(v) ? 1 : 0)
    case SqlType.DECFLOAT:
      // IEEE 754-2008 decimal, big-endian whatever TYPDEFNAM says (dsnudk10).
      return encodeDecfloat(String(v), t.length as 8 | 16)
    case SqlType.TIMESTAMP_TZ:
      return fixed(getCodec(ctx.sbcs).encode(String(v)), t.length, 0x40)
    case SqlType.DATE:
      return getCodec(ctx.sbcs).encode(formatDate(String(v), ctx.dateFormat))
    case SqlType.TIME:
      return getCodec(ctx.sbcs).encode(formatTime(String(v), ctx.timeFormat))
    case SqlType.TIMESTAMP:
      return fixed(
        getCodec(ctx.sbcs).encode(normalizeTimestamp(String(v), t.scale)),
        t.length,
        0x40,
      )
    case SqlType.BINARY:
      return fixed(v as Buffer, t.length, 0)
    case SqlType.VARBINARY:
    case SqlType.ROWID:
      return varying(v as Buffer, 1)
    default:
      return characters(v, f)
  }
}

function characters(v: unknown, f: WireField): Buffer {
  const t = f.type
  const fixedType = t.sqlType === SqlType.CHAR || t.sqlType === SqlType.GRAPHIC
  if (t.charKind === 'bit') {
    const bytes = v as Buffer
    return fixedType ? fixed(bytes, t.length, 0x40) : varying(bytes, 1)
  }
  const codec = getCodec(f.ccsid)
  const graphic = t.charKind === 'graphic'
  // CHAR(n) is n bytes, so pad after encoding; GRAPHIC(n) is n characters.
  const text = fixedType && graphic ? String(v).padEnd(t.length) : String(v)
  const bytes = codec.encode(text)
  if (fixedType) return fixed(bytes, graphic ? t.length * 2 : t.length, codec.encode(' ')[0]!)
  return varying(bytes, graphic ? 2 : 1)
}

function fixed(bytes: Buffer, length: number, pad: number): Buffer {
  const out = Buffer.alloc(length, pad)
  bytes.copy(out, 0, 0, Math.min(bytes.length, length))
  return out
}

/** 2-byte length (in characters for graphic data), then the bytes. */
function varying(bytes: Buffer, unit: number): Buffer {
  const len = Buffer.alloc(2)
  len.writeUInt16BE(bytes.length / unit)
  return Buffer.concat([len, bytes])
}
