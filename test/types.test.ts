import { afterEach, describe, expect, it } from 'vitest'
import { decodeDecfloat, encodeDecfloat } from '../src/codec/decfloat'
import { normalizeTimestampTz } from '../src/codec/datetime'
import { decodeZoned, encodeZoned } from '../src/codec/numbers'
import { Database } from '../src/engine/database'
import { EngineSession } from '../src/engine/special'
import { DRDA_TIMESTAMP_TZ, wireField } from '../src/reply/columns'
import { encodeRow } from '../src/reply/query-data'
import { clientFormat, decodeSqldta } from '../src/session/parameters'
import { CP } from '../src/wire/codepoints.generated'
import { ddm } from '../src/wire/ddm'

const ebcdic = { sbcs: 37, mixed: 65534, graphic: 65534 }
const unicode = { sbcs: 367, mixed: 1208, graphic: 1200 }
const ctx = { hexFloat: true, dateFormat: 'ISO', timeFormat: 'ISO', sbcs: 37 } as const

describe('data types', () => {
  let db: Database
  afterEach(() => db?.close())
  const session = new EngineSession(1, 'IBMUSER', 'DSNLOC1')
  const run = (sql: string, values: unknown[] = []) => db.prepare(sql, session).run(session, values)
  const columns = (sql: string) => db.prepare(sql, session).columns

  describe('DECFLOAT', () => {
    it('encodes IEEE 754-2008 decimal64 and decimal128, big-endian', () => {
      // Reference bytes from the IEEE 754-2008 encodings (DPD).
      expect(encodeDecfloat('1', 8).toString('hex')).toBe('2238000000000001')
      expect(encodeDecfloat('-7.50', 8).toString('hex')).toBe('a2300000000003d0')
      expect(encodeDecfloat('1', 16).toString('hex')).toBe('22080000000000000000000000000001')
      expect(decodeDecfloat(Buffer.from('2238000000000001', 'hex'), 0, 8)).toBe('1')
      expect(decodeDecfloat(encodeDecfloat('Infinity', 16), 0, 16)).toBe('Infinity')
    })

    it('creates DECFLOAT(16) and (34) columns and keeps exact values', () => {
      db = new Database()
      run('CREATE TABLE DF (A DECFLOAT(16), B DECFLOAT, C DECFLOAT(34))')
      run('INSERT INTO DF VALUES (?, ?, ?)', [
        '123.4500',
        '-1E+10',
        '1234567890123456789012345678901234567',
      ])
      expect(
        columns('SELECT A, B, C FROM DF').map((c) => [
          c.type.name,
          c.type.length,
          c.type.precision,
        ]),
      ).toEqual([
        ['DECFLOAT', 8, 16],
        ['DECFLOAT', 16, 34],
        ['DECFLOAT', 16, 34],
      ])
      // DECFLOAT(34) rounds half-even to 34 digits.
      expect(run('SELECT A, B, C FROM DF').rows).toEqual([
        ['123.4500', '-1E+10', '1.234567890123456789012345678901235E+36'],
      ])
      expect(() => run('INSERT INTO DF (A) VALUES (?)', ['abc'])).toThrow(
        expect.objectContaining({ sqlcode: -420 }),
      )
      // A literal is stored as written and checked on the way out.
      run("INSERT INTO DF (A) VALUES ('abc')")
      expect(() => run('SELECT A FROM DF')).toThrow(expect.objectContaining({ sqlcode: -420 }))
      expect(() => run('CREATE TABLE DF2 (A DECFLOAT(20))')).toThrow(
        expect.objectContaining({ sqlcode: -604 }),
      )
    })

    it("goes on the wire as DRDA X'BA' with an 8- or 16-byte value", () => {
      db = new Database()
      run('CREATE TABLE DF (A DECFLOAT(16) NOT NULL)')
      const [col] = columns('SELECT A FROM DF')
      const f = wireField(col!.type, ebcdic, unicode, ebcdic)
      expect([f.drdaType, f.length, f.ccsid]).toEqual([0xba, 8, 0])
      expect(encodeRow(['1'], [f], ctx).toString('hex')).toBe('ff00' + '2238000000000001')
    })

    it('reads DECFLOAT parameters', () => {
      const fdodsc = Buffer.from([0x06, 0x76, 0xd0, 0xbb, 0x00, 0x10])
      const fdodta = Buffer.concat([Buffer.of(0, 0), encodeDecfloat('-0.05', 16)])
      const sqldta = ddm(CP.SQLDTA, ddm(CP.FDODSC, fdodsc), ddm(CP.FDODTA, fdodta))
      const fmt = clientFormat('QTDSQLX86', {})
      expect(decodeSqldta(sqldta.subarray(4), [], fmt)).toEqual(['-0.05'])
    })
  })

  it('casts to DECFLOAT and timestamps without SQLite numeric affinity', () => {
    db = new Database()
    const { rows } = run(
      "SELECT CAST('1234567890123456789012345678901234' AS DECFLOAT(34)), CAST('1.500' AS DECFLOAT), " +
        "CAST('2024-01-01 10:00:00+05:00' AS TIMESTAMP WITH TIME ZONE), " +
        "CAST('2024-01-01-10.00.00' AS TIMESTAMP) FROM SYSIBM.SYSDUMMY1",
    )
    expect(rows).toEqual([
      [
        '1234567890123456789012345678901234',
        '1.500',
        '2024-01-01-10.00.00.000000+05:00',
        '2024-01-01-10.00.00.000000',
      ],
    ])
    expect(() => run("SELECT CAST('x' AS TIMESTAMP) FROM SYSIBM.SYSDUMMY1")).toThrow(
      expect.objectContaining({ sqlcode: -180 }),
    )
  })

  describe('TIMESTAMP WITH TIME ZONE', () => {
    it('normalizes the string forms clients send', () => {
      expect(normalizeTimestampTz('2024-02-29-13.45.30.123456+05:30')).toBe(
        '2024-02-29-13.45.30.123456+05:30',
      )
      expect(normalizeTimestampTz('2024-02-29T13:45:30.5Z')).toBe(
        '2024-02-29-13.45.30.500000+00:00',
      )
      expect(normalizeTimestampTz('2024-02-29 13:45:30 -0800', 0)).toBe('2024-02-29-13.45.30-08:00')
      expect(normalizeTimestampTz('2024-02-29-13.45.30')).toBe('2024-02-29-13.45.30.000000+00:00')
      expect(() => normalizeTimestampTz('2024-02-29-13.45.30+15:00')).toThrow(RangeError)
      expect(() => normalizeTimestampTz('2024-02-29-13.45.30+05:30garbage')).toThrow(RangeError)
      expect(() => normalizeTimestampTz('2024-02-29')).toThrow(RangeError)
    })

    it('creates columns, stores values and describes them as SQLTYPE 2448', () => {
      db = new Database()
      run(
        'CREATE TABLE TZ (A TIMESTAMP WITH TIME ZONE, B TIMESTAMP(0) WITH TIME ZONE, C TIMESTAMP WITHOUT TIME ZONE)',
      )
      run('INSERT INTO TZ VALUES (?, ?, ?)', [
        '2024-02-29 13:45:30.123+05:30',
        '2024-02-29-13.45.30.9-08:00',
        '2024-02-29-13.45.30',
      ])
      const cols = columns('SELECT A, B, C FROM TZ')
      expect(cols.map((c) => [c.type.name, c.type.sqlType, c.type.length])).toEqual([
        ['TIMESTAMP WITH TIME ZONE', 2448, 32],
        ['TIMESTAMP WITH TIME ZONE', 2448, 25],
        ['TIMESTAMP', 392, 26],
      ])
      expect(run('SELECT A, B FROM TZ').rows).toEqual([
        ['2024-02-29-13.45.30.123000+05:30', '2024-02-29-13.45.30-08:00'],
      ])
      expect(run("SELECT COLTYPE FROM SYSIBM.SYSCOLUMNS WHERE TBNAME = 'TZ'").rows).toEqual([
        ['TIMESTZ'],
        ['TIMESTZ'],
        ['TIMESTMP'],
      ])
    })

    it('orders by instant, and reads literals in their own zone', () => {
      db = new Database()
      run('CREATE TABLE TZO (ID INT, T TIMESTAMP(0) WITH TIME ZONE)')
      for (const [id, t] of [
        [1, '2024-01-01-10.00.00+05:00'],
        [2, '2024-01-01-06.00.00+00:00'],
        [3, '2024-01-01-05.30.00-01:00'],
        [4, '2023-12-31-23.30.00-09:00'],
      ] as const)
        run('INSERT INTO TZO VALUES (?, ?)', [id, t])
      run("INSERT INTO TZO VALUES (5, '2024-01-01-12.00.00+01:00')")
      expect(run('SELECT ID FROM TZO WHERE ID < 5 ORDER BY T').rows).toEqual([
        [1n],
        [2n],
        [3n],
        [4n],
      ])
      expect(run('SELECT T FROM TZO WHERE ID IN (1, 4, 5) ORDER BY ID').rows).toEqual([
        ['2024-01-01-10.00.00+05:00'],
        ['2023-12-31-23.30.00-09:00'],
        ['2024-01-01-12.00.00+01:00'],
      ])
    })

    it('goes on the wire as a fixed-length EBCDIC string', () => {
      db = new Database()
      run('CREATE TABLE TZ (A TIMESTAMP(0) WITH TIME ZONE NOT NULL)')
      const [col] = columns('SELECT A FROM TZ')
      const f = wireField(col!.type, ebcdic, unicode, ebcdic)
      expect([f.drdaType, f.length, f.ccsid]).toEqual([DRDA_TIMESTAMP_TZ, 25, 37])
      const row = encodeRow(['2024-02-29-13.45.30-08:00'], [f], ctx)
      expect(row.length).toBe(2 + 25)
      expect(row.subarray(2, 6).toString('hex')).toBe('f2f0f2f4')
      expect(row.subarray(21).toString('hex')).toBe('60f0f87af0f0') // "-08:00"
    })
  })
})

describe('other types', () => {
  const session = new EngineSession(1, 'IBMUSER', 'DSNLOC1')
  const cols = (ddl: string, select: string) => {
    const db = new Database()
    db.prepare(ddl, session).run(session, [])
    const c = db.prepare(select, session).columns
    db.close()
    return c
  }

  it('encodes and decodes zoned decimal with F and D zones', () => {
    expect(encodeZoned('-12.5', 5, 2).toString('hex')).toBe('f0f1f2f5d0')
    expect(encodeZoned('12.5', 4, 1).toString('hex')).toBe('f0f1f2f5')
    expect(decodeZoned(Buffer.from('f0f1f2f5d0', 'hex'), 2)).toBe('-12.50')
    expect(decodeZoned(Buffer.from('f1b2', 'hex'), 0)).toBe('-12')
  })

  it('sends NUMERIC zoned on IBM i and packed on z/OS', () => {
    const [n] = cols('CREATE TABLE Z (N NUMERIC(5,2) NOT NULL)', 'SELECT N FROM Z')
    const zos = wireField(n!.type, ebcdic, unicode, ebcdic)
    const ibmi = wireField(n!.type, ebcdic, unicode, ebcdic, { zonedNumeric: true })
    expect([zos.drdaType, zos.sqlType]).toEqual([0x0e, undefined])
    expect([ibmi.drdaType, ibmi.length, ibmi.sqlType]).toEqual([0x10, 0x0502, 488])
    expect(encodeRow(['-1.5'], [ibmi], ctx).subarray(2).toString('hex')).toBe('f0f0f1f5d0')
  })

  it('describes BOOLEAN, XML and the national and long type names', () => {
    const c = cols(
      'CREATE TABLE O (B BOOLEAN, X XML, N NCHAR(2), V NATIONAL CHARACTER VARYING(5), ' +
        'L NCLOB(1K), LV LONG VARCHAR, C CHAR LARGE OBJECT(2K))',
      'SELECT * FROM O',
    )
    expect(c.map((x) => [x.type.name, x.type.sqlType, x.type.scheme])).toEqual([
      ['BOOLEAN', 2436, 'EBCDIC'],
      ['XML', 988, 'UNICODE'],
      ['GRAPHIC', 468, 'UNICODE'],
      ['VARGRAPHIC', 464, 'UNICODE'],
      ['DBCLOB', 412, 'UNICODE'],
      ['VARCHAR', 448, 'EBCDIC'],
      ['CLOB', 408, 'EBCDIC'],
    ])
    const [b, x] = c.map((col) =>
      wireField(col.type, ebcdic, unicode, ebcdic, { lobPlaceholder: 9 }),
    )
    expect([b!.drdaType, b!.length]).toEqual([0xbf, 1])
    expect([x!.drdaType, x!.length, x!.ccsid, x!.override]).toEqual([0xc7, 0x8009, 1208, true])
  })
})
