import { decodeDecfloat, encodeDecfloat } from '../codec/decfloat'
import {
  normalizeDate,
  normalizeTime,
  normalizeTimestamp,
  normalizeTimestampTz,
  shiftTimestamp,
  zoneMinutes,
} from '../codec/datetime'
import { formatDecimal } from '../codec/numbers'
import { SqlError } from './sql-error'
import { SqlType } from './types'
import type { Db2Type } from './types'

/** A value SQLite can bind. */
export type SqliteValue = null | number | bigint | string | Uint8Array

/**
 * Convert a parameter value to what is stored for a column of type `t`:
 * DATE/TIME/TIMESTAMP in canonical ISO form, DECIMAL as an exact string,
 * CHAR without trailing blanks (Db2 compares CHAR blank-padded).
 */
export function toStored(t: Db2Type | undefined, v: unknown): SqliteValue {
  if (v === null || v === undefined) return null
  if (typeof v === 'boolean') return v ? 1 : 0
  if (!t) return plain(v)
  try {
    switch (t.sqlType) {
      case SqlType.DATE:
        return normalizeDate(String(v))
      case SqlType.TIME:
        return normalizeTime(String(v))
      case SqlType.TIMESTAMP:
        return normalizeTimestamp(String(v), t.scale)
      case SqlType.TIMESTAMP_TZ:
        return storedTimestampTz(String(v), t.scale)
      case SqlType.DECIMAL:
        return formatDecimal(v, t.scale)
      case SqlType.DECFLOAT:
        return canonicalDecfloat(v, t.length as 8 | 16)
      case SqlType.BOOLEAN:
        return booleanValue(v)
      case SqlType.SMALLINT:
      case SqlType.INTEGER:
      case SqlType.BIGINT:
        return typeof v === 'string' ? BigInt(v.trim()) : plain(v)
      case SqlType.FLOAT:
        return Number(v)
      case SqlType.CHAR:
        return typeof v === 'string' ? v.replace(/ +$/, '') : plain(v)
      default:
        return plain(v)
    }
  } catch (err) {
    if (err instanceof SqlError) throw err
    if (t.sqlType === SqlType.DECFLOAT) {
      if (err instanceof RangeError) throw new SqlError(-406, '22003', [])
      throw new SqlError(-420, '22018', [String(v).slice(0, 30), 'DECFLOAT'])
    }
    throw new SqlError(-180, '22007', [t.name, String(v).slice(0, 30)])
  }
}

/**
 * TIMESTAMP WITH TIME ZONE is stored with its timestamp moved to UTC and its
 * own zone kept after a `Z` (`2024-02-29-08.15.30.000000Z+05:30` for
 * 13:45:30 +05:30), so text order is time order. `fromStored` moves it back.
 */
function storedTimestampTz(text: string, scale: number): string {
  const canonical = normalizeTimestampTz(text, scale)
  const zone = canonical.slice(-6)
  return `${shiftTimestamp(canonical.slice(0, -6), -zoneMinutes(canonical))}Z${zone}`
}

/**
 * DECFLOAT is stored as its exact scientific string, rounded to the column's
 * precision. SQLite sees text, so arithmetic on it is SQLite's, not decimal.
 */
function canonicalDecfloat(v: unknown, size: 8 | 16): string {
  const value = typeof v === 'string' ? v : typeof v === 'number' ? v : String(v)
  return decodeDecfloat(encodeDecfloat(value, size), 0, size)
}

/** BOOLEAN from a parameter: true/false, 1/0, or the strings Db2 casts. */
function booleanValue(v: unknown): number {
  if (typeof v === 'number' || typeof v === 'bigint') return Number(v) ? 1 : 0
  const text = String(v).trim().toUpperCase()
  if (['TRUE', 'T', 'YES', 'Y', 'ON', '1'].includes(text)) return 1
  if (['FALSE', 'F', 'NO', 'N', 'OFF', '0'].includes(text)) return 0
  throw new RangeError(`not a boolean: ${String(v)}`)
}

function plain(v: unknown): SqliteValue {
  if (typeof v === 'number' || typeof v === 'bigint' || typeof v === 'string') return v
  if (v instanceof Uint8Array) return v
  return String(v)
}

/**
 * Convert a stored value to the JS value the wire encoder expects for type
 * `t`. A value SQL put in unchecked (a literal in INSERT, a CAST) that does
 * not fit the type fails here, with the SQLCODE Db2 gives on the way in.
 */
export function fromStored(t: Db2Type, v: unknown): unknown {
  try {
    return readStored(t, v)
  } catch (err) {
    if (err instanceof SqlError) throw err
    if (t.sqlType === SqlType.DECFLOAT || t.sqlType === SqlType.DECIMAL)
      throw new SqlError(-420, '22018', [String(v).slice(0, 30), t.name])
    throw new SqlError(-180, '22007', [t.name, String(v).slice(0, 30)])
  }
}

function readStored(t: Db2Type, v: unknown): unknown {
  if (v === null || v === undefined) return null
  switch (t.sqlType) {
    case SqlType.SMALLINT:
    case SqlType.INTEGER:
    case SqlType.BIGINT:
      return typeof v === 'bigint' ? v : BigInt(Math.trunc(Number(v)))
    case SqlType.FLOAT:
      return Number(v)
    case SqlType.DECIMAL:
      return formatDecimal(typeof v === 'bigint' ? v.toString() : v, t.scale)
    case SqlType.DECFLOAT:
      return canonicalDecfloat(typeof v === 'bigint' ? v.toString() : v, t.length as 8 | 16)
    case SqlType.TIMESTAMP_TZ: {
      // Stored in UTC with the zone after it; a literal arrives in its own zone.
      const stored = String(v)
      const utc = /^(.*)Z([-+]\d{2}:\d{2})$/.exec(stored)
      if (!utc) return normalizeTimestampTz(stored, t.scale)
      const canonical = normalizeTimestampTz(utc[1]! + utc[2]!, t.scale)
      return shiftTimestamp(canonical.slice(0, -6), zoneMinutes(canonical)) + utc[2]!
    }
    case SqlType.TIMESTAMP:
      return normalizeTimestamp(String(v), t.scale)
    case SqlType.BOOLEAN:
      // A literal such as 'true' is stored as written.
      return booleanValue(v)
    case SqlType.BINARY:
    case SqlType.VARBINARY:
    case SqlType.ROWID:
    case SqlType.BLOB:
      return Buffer.from(v instanceof Uint8Array ? v : Buffer.from(String(v)))
    default:
      if (t.charKind === 'bit')
        return Buffer.from(v instanceof Uint8Array ? v : Buffer.from(String(v), 'latin1'))
      return v instanceof Uint8Array ? Buffer.from(v).toString('latin1') : String(v)
  }
}
