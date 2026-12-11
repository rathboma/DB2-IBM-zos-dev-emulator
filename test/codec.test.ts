import { describe, expect, it } from 'vitest'
import { getCodec } from '../src/codec/ccsid'
import {
  formatDate,
  formatTime,
  normalizeDate,
  normalizeTime,
  normalizeTimestamp,
} from '../src/codec/datetime'
import {
  decodeHexFloat,
  decodePacked,
  encodeHexFloat,
  encodePacked,
  formatDecimal,
} from '../src/codec/numbers'

describe('hexadecimal floating point', () => {
  it('matches the bytes IBM drivers decode', () => {
    // From research/traces/jcc-zos-query-hexfloat.txt: JCC read these as 1.5 and -2.25.
    expect(encodeHexFloat(1.5, 4).toString('hex')).toBe('41180000')
    expect(encodeHexFloat(-2.25, 8).toString('hex')).toBe('c124000000000000')
    expect(encodeHexFloat(0, 8).toString('hex')).toBe('0000000000000000')
  })

  it('round-trips every double exactly', () => {
    for (const v of [
      0.1,
      -118.625,
      1e-70,
      7e75,
      Math.PI,
      -Number.MIN_VALUE * 2 ** 900,
      123456789.123,
    ]) {
      expect(decodeHexFloat(encodeHexFloat(v, 8))).toBe(v)
    }
  })

  it('rounds REAL to 24 fraction bits', () => {
    expect(decodeHexFloat(encodeHexFloat(0.1, 4))).toBeCloseTo(0.1, 6)
  })

  it('refuses values outside the HFP range', () => {
    expect(() => encodeHexFloat(1e80, 8)).toThrow(RangeError)
    expect(() => encodeHexFloat(Infinity, 8)).toThrow(RangeError)
  })
})

describe('packed decimal', () => {
  it('encodes with sign nibbles C and D', () => {
    expect(encodePacked('123.45', 5, 2).toString('hex')).toBe('12345c')
    expect(encodePacked('-1.5', 4, 1).toString('hex')).toBe('00015d')
    expect(decodePacked(Buffer.from('00015d', 'hex'), 1)).toBe('-1.5')
  })

  it('formats to the scale', () => {
    expect(formatDecimal(1.5, 2)).toBe('1.50')
    expect(formatDecimal('-0.000', 2)).toBe('0.00')
    expect(() => encodePacked('1000', 3, 0)).toThrow(RangeError)
  })
})

describe('EBCDIC', () => {
  it('round-trips CCSID 37 and differs from 1047 where it should', () => {
    const c37 = getCodec(37)
    expect(c37.encode('A1 é').toString('hex')).toBe('c1f14051')
    expect(c37.decode(c37.encode('Hello [x]'))).toBe('Hello [x]')
    expect(getCodec(1047).encode('[')[0]).toBe(0xad)
    expect(c37.encode('[')[0]).toBe(0xba)
  })
})

describe('date and time formats', () => {
  it('reads every Db2 format and writes the configured one', () => {
    expect(normalizeDate('02/29/2024')).toBe('2024-02-29')
    expect(normalizeDate('29.02.2024')).toBe('2024-02-29')
    expect(normalizeTime('01:14 PM')).toBe('13.14.00')
    expect(formatDate('2024-02-29', 'USA')).toBe('02/29/2024')
    expect(formatDate('2024-02-29', 'EUR')).toBe('29.02.2024')
    expect(formatTime('13.14.15', 'USA')).toBe('01:14 PM')
    expect(formatTime('13.14.15', 'JIS')).toBe('13:14:15')
    expect(normalizeTimestamp('2024-02-29T13:14:15.5', 6)).toBe('2024-02-29-13.14.15.500000')
  })
})
