/**
 * IBM System/370 hexadecimal floating point (HFP), as Db2 for z/OS sends REAL
 * and DOUBLE under TYPDEFNAM QTDSQL370: a sign bit, a 7-bit excess-64
 * exponent of 16, then a 24-bit (REAL) or 56-bit (DOUBLE) fraction whose first
 * hex digit is nonzero. Zero is all zero bytes. HFP has no NaN or infinity.
 */
export function encodeHexFloat(value: number, size: 4 | 8): Buffer {
  const out = Buffer.alloc(size)
  if (value === 0 || Number.isNaN(value)) return out
  if (!Number.isFinite(value)) throw new RangeError('HFP has no infinity')
  const sign = value < 0 ? 0x80 : 0
  let m = Math.abs(value)
  let exp = 0
  while (m >= 1) {
    m /= 16
    exp++
  }
  while (m < 1 / 16) {
    m *= 16
    exp--
  }
  const fractionBits = size === 4 ? 24 : 56
  // m is in [1/16, 1) with at most 53 significant bits, so m * 2^56 is exact.
  let fraction = BigInt(Math.round(m * 2 ** fractionBits))
  if (fraction >= 1n << BigInt(fractionBits)) {
    fraction >>= 4n
    exp++
  }
  const biased = exp + 64
  if (biased > 127) throw new RangeError(`${value} is too large for HFP`)
  if (biased < 0) return out // underflow: zero
  out[0] = sign | biased
  for (let i = size - 1; i >= 1; i--) {
    out[i] = Number(fraction & 0xffn)
    fraction >>= 8n
  }
  return out
}

export function decodeHexFloat(b: Uint8Array): number {
  let fraction = 0n
  for (let i = 1; i < b.length; i++) fraction = (fraction << 8n) | BigInt(b[i]!)
  if (fraction === 0n) return 0
  const exp = (b[0]! & 0x7f) - 64
  const bits = (b.length - 1) * 8
  const value = Number(fraction) / 2 ** bits
  return (b[0]! & 0x80 ? -1 : 1) * value * 16 ** exp
}

/** Packed decimal of DECIMAL(precision, scale) from a decimal string. */
export function encodePacked(text: string, precision: number, scale: number): Buffer {
  const match = /^([+-]?)(\d*)(?:\.(\d*))?$/.exec(text.trim())
  if (!match) throw new RangeError(`not a decimal: ${text}`)
  const negative = match[1] === '-'
  const fraction = (match[3] ?? '').padEnd(scale, '0').slice(0, scale)
  const whole = (match[2] ?? '').replace(/^0+/, '')
  if (whole.length > precision - scale)
    throw new RangeError(`${text} overflows DECIMAL(${precision},${scale})`)
  const digits = (whole + fraction).padStart(precision, '0')
  const nibbles = (precision % 2 === 0 ? '0' : '') + digits
  const out = Buffer.alloc(Math.floor(precision / 2) + 1)
  for (let i = 0; i < nibbles.length; i++) {
    const d = Number(nibbles[i])
    out[i >> 1]! |= i % 2 === 0 ? d << 4 : d
  }
  out[out.length - 1]! |= negative && /[1-9]/.test(digits) ? 0x0d : 0x0c
  return out
}

/**
 * Zoned decimal (IBM i NUMERIC): one EBCDIC digit per byte, zone X'F', the
 * last byte's zone the sign (X'F' positive, X'D' negative).
 */
export function encodeZoned(text: string, precision: number, scale: number): Buffer {
  const packed = encodePacked(text, precision, scale)
  const negative = (packed[packed.length - 1]! & 0x0f) === 0x0d
  const nibbles = packed.toString('hex').slice(precision % 2 === 0 ? 1 : 0, -1)
  const out = Buffer.from([...nibbles].map((d) => 0xf0 | Number(d)))
  if (negative) out[out.length - 1] = 0xd0 | (out[out.length - 1]! & 0x0f)
  return out
}

/** Decimal string from zoned decimal bytes. */
export function decodeZoned(b: Uint8Array, scale: number): string {
  const packed = Buffer.alloc(Math.floor(b.length / 2) + 1)
  const nibbles =
    (b.length % 2 === 0 ? '0' : '') + [...b].map((x) => (x & 0x0f).toString()).join('')
  for (let i = 0; i < nibbles.length; i++)
    packed[i >> 1]! |= i % 2 === 0 ? Number(nibbles[i]) << 4 : Number(nibbles[i])
  const zone = b[b.length - 1]! & 0xf0
  packed[packed.length - 1]! |= zone === 0xd0 || zone === 0xb0 ? 0x0d : 0x0c
  return decodePacked(packed, scale)
}

/** Decimal string from packed decimal bytes. */
export function decodePacked(b: Uint8Array, scale: number): string {
  let digits = ''
  for (let i = 0; i < b.length; i++) {
    digits += (b[i]! >> 4).toString()
    if (i < b.length - 1) digits += (b[i]! & 0x0f).toString()
  }
  const sign = b[b.length - 1]! & 0x0f
  const negative = sign === 0x0d || sign === 0x0b
  let whole = digits.slice(0, digits.length - scale).replace(/^0+/, '') || '0'
  const fraction = scale > 0 ? '.' + digits.slice(digits.length - scale) : ''
  if (negative) whole = '-' + whole
  return whole + fraction
}

/** Format a decimal value with exactly `scale` fraction digits. */
export function formatDecimal(value: unknown, scale: number): string {
  const text = typeof value === 'number' ? value.toFixed(scale) : String(value).trim()
  const match = /^([+-]?)(\d*)(?:\.(\d*))?$/.exec(text)
  if (!match) throw new RangeError(`not a decimal: ${text}`)
  const whole = (match[2] ?? '').replace(/^0+/, '') || '0'
  const fraction = (match[3] ?? '').padEnd(scale, '0').slice(0, scale)
  const sign = match[1] === '-' && /[1-9]/.test(whole + fraction) ? '-' : ''
  return sign + whole + (scale > 0 ? '.' + fraction : '')
}
