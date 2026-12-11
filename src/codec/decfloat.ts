// Copied from rathboma/db2-node src/types/decfloat.ts (same licence). Keep the two in step.
import { DECLET_TO_NUMBER, NUMBER_TO_DECLET } from './dpd'

// DECFLOAT(16) and DECFLOAT(34): IEEE 754-2008 decimal64 / decimal128 with
// densely packed decimal coefficients. Db2 sends them big-endian whatever
// TYPDEFNAM says (checked against Db2 11.5 on x86).

interface Format {
  bytes: 8 | 16
  digits: number
  bias: number
  /** Bits of exponent continuation after the combination field. */
  expBits: number
}

const FORMATS: Record<8 | 16, Format> = {
  8: { bytes: 8, digits: 16, bias: 398, expBits: 8 },
  16: { bytes: 16, digits: 34, bias: 6176, expBits: 12 },
}

function formatOf(bytes: number): Format {
  const f = FORMATS[bytes as 8 | 16]
  if (!f) throw new RangeError(`DECFLOAT must be 8 or 16 bytes, not ${bytes}`)
  return f
}

/**
 * Decode DECFLOAT to a string in IEEE/Db2 scientific-string form: `1.1`,
 * `-0`, `1.0E+10`, `NaN`, `SNaN`, `-Infinity`.
 */
export function decodeDecfloat(b: Uint8Array, at: number, size: number): string {
  const f = formatOf(size)
  let v = 0n
  for (let i = 0; i < f.bytes; i++) v = (v << 8n) | BigInt(b[at + i]!)
  const total = f.bytes * 8
  const sign = (v >> BigInt(total - 1)) & 1n ? '-' : ''
  const g = Number((v >> BigInt(total - 6)) & 0x1fn)
  const contBits = total - 6 - f.expBits
  const expCont = Number((v >> BigInt(contBits)) & ((1n << BigInt(f.expBits)) - 1n))
  if (g === 0b11110) return `${sign}Infinity`
  if (g === 0b11111) return `${sign}${expCont >> (f.expBits - 1) ? 'SNaN' : 'NaN'}`
  let expHigh: number, msd: number
  if (g >> 3 !== 0b11) [expHigh, msd] = [g >> 3, g & 0b111]
  else [expHigh, msd] = [(g >> 1) & 0b11, 8 + (g & 1)]
  const exponent = ((expHigh << f.expBits) | expCont) - f.bias
  let digits = String(msd)
  for (let shift = contBits - 10; shift >= 0; shift -= 10) {
    const declet = Number((v >> BigInt(shift)) & 0x3ffn)
    digits += String(DECLET_TO_NUMBER[declet]).padStart(3, '0')
  }
  return sign + toScientificString(digits.replace(/^0+(?=\d)/, ''), exponent)
}

/** General Decimal Arithmetic to-scientific-string for coefficient and exponent. */
export function toScientificString(coefficient: string, exponent: number): string {
  const adjusted = exponent + coefficient.length - 1
  if (exponent <= 0 && adjusted >= -6) {
    if (exponent === 0) return coefficient
    const point = coefficient.length + exponent
    return point > 0
      ? `${coefficient.slice(0, point)}.${coefficient.slice(point)}`
      : `0.${'0'.repeat(-point)}${coefficient}`
  }
  const mantissa =
    coefficient.length > 1 ? `${coefficient[0]}.${coefficient.slice(1)}` : coefficient
  return `${mantissa}E${adjusted >= 0 ? '+' : '-'}${Math.abs(adjusted)}`
}

const SPECIAL = /^\s*([-+]?)(nan|snan|inf|infinity)\s*$/i
const NUMBER = /^\s*([-+]?)(\d*)(?:\.(\d*))?(?:[eE]([-+]?\d+))?\s*$/

/**
 * Encode a number, bigint or numeric string as DECFLOAT of `size` bytes.
 * Extra digits round half-even (Db2's default DECFLOAT rounding); an
 * exponent too large is a RangeError.
 */
export function encodeDecfloat(value: unknown, size: 8 | 16): Buffer {
  const f = formatOf(size)
  const text = decfloatText(value)
  const special = SPECIAL.exec(text)
  if (special) {
    const kind = special[2]!.toLowerCase()
    const g = kind.startsWith('i') ? 0b11110 : 0b11111
    const signaling = kind === 'snan' ? 1n : 0n
    return pack(f, special[1] === '-', g, signaling << BigInt(f.expBits - 1), 0n)
  }
  const m = NUMBER.exec(text)
  if (!m || (m[2] === '' && (m[3] ?? '') === '')) {
    throw new TypeError(`${String(value).slice(0, 40)} is not a DECFLOAT value`)
  }
  let digits = (m[2]! + (m[3] ?? '')).replace(/^0+(?=\d)/, '')
  let exponent = Number(m[4] ?? 0) - (m[3] ?? '').length
  ;[digits, exponent] = fitCoefficient(digits, exponent, f)
  const biased = exponent + f.bias
  const coefficient = digits.padStart(f.digits, '0')
  const msd = Number(coefficient[0])
  const expHigh = biased >> f.expBits
  const g = msd < 8 ? (expHigh << 3) | msd : 0b11000 | (expHigh << 1) | (msd & 1)
  let declets = 0n
  for (let i = 1; i < coefficient.length; i += 3) {
    declets = (declets << 10n) | BigInt(NUMBER_TO_DECLET[Number(coefficient.slice(i, i + 3))]!)
  }
  const expCont = BigInt(biased & ((1 << f.expBits) - 1))
  return pack(f, m[1] === '-', g, expCont, declets)
}

function decfloatText(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'bigint') return value.toString()
  if (typeof value === 'number') {
    if (Number.isNaN(value)) return 'NaN'
    if (!Number.isFinite(value)) return value > 0 ? 'Infinity' : '-Infinity'
    return Object.is(value, -0) ? '-0' : String(value)
  }
  throw new TypeError(`${String(value).slice(0, 40)} is not a DECFLOAT value`)
}

/** Round to the format's precision and bring the exponent into range. */
function fitCoefficient(digits: string, exponent: number, f: Format): [string, number] {
  const qmax = (3 << f.expBits) - 1 - f.bias // largest biased exponent minus bias
  const qmin = -f.bias
  const excess = Math.max(digits.length - f.digits, qmin - exponent)
  if (excess > 0) [digits, exponent] = roundHalfEven(digits, excess, exponent)
  if (digits.length > f.digits) [digits, exponent] = roundHalfEven(digits, 1, exponent)
  if (/^0*$/.test(digits)) return ['0', Math.min(Math.max(exponent, qmin), qmax)]
  if (exponent > qmax) {
    // Fold down: pad the coefficient with zeros if it still fits.
    const pad = exponent - qmax
    if (digits.length + pad > f.digits) {
      throw new RangeError(`value is too large for DECFLOAT(${f.digits})`)
    }
    return [digits + '0'.repeat(pad), qmax]
  }
  return [digits, exponent]
}

function roundHalfEven(digits: string, drop: number, exponent: number): [string, number] {
  if (drop >= digits.length + 1) return ['0', exponent + drop]
  const keep = digits.slice(0, Math.max(digits.length - drop, 0)) || '0'
  const dropped = digits.slice(Math.max(digits.length - drop, 0)).padStart(drop, '0')
  const first = Number(dropped[0])
  const rest = /[1-9]/.test(dropped.slice(1))
  const odd = Number(keep[keep.length - 1]) % 2 === 1
  const up = first > 5 || (first === 5 && (rest || odd))
  const rounded = up ? (BigInt(keep) + 1n).toString() : keep
  return [rounded.replace(/^0+(?=\d)/, ''), exponent + drop]
}

function pack(f: Format, negative: boolean, g: number, expCont: bigint, declets: bigint): Buffer {
  const total = f.bytes * 8
  const contBits = BigInt(total - 6 - f.expBits)
  let v = (negative ? 1n : 0n) << BigInt(total - 1)
  v |= BigInt(g) << BigInt(total - 6)
  v |= expCont << contBits
  v |= declets
  const out = Buffer.alloc(f.bytes)
  for (let i = f.bytes - 1; i >= 0; i--) {
    out[i] = Number(v & 0xffn)
    v >>= 8n
  }
  return out
}
