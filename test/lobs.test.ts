import { describe, expect, it } from 'vitest'
import { Database } from '../src/engine/database'
import { EngineSession } from '../src/engine/special'
import { wireField } from '../src/reply/columns'
import { encodeLob } from '../src/reply/lobs'
import type { LobSink } from '../src/reply/lobs'
import { nextBlocks } from '../src/session/queries'
import type { OpenQuery } from '../src/session/queries'
import { CP } from '../src/wire/codepoints.generated'

const ebcdic = { sbcs: 37, mixed: 65534, graphic: 65534 }
const unicode = { sbcs: 367, mixed: 1208, graphic: 1200 }
const ctx = { hexFloat: true, dateFormat: 'ISO', timeFormat: 'ISO', sbcs: 37 } as const

function columns(ddl: string, select: string) {
  const db = new Database()
  const s = new EngineSession(1, 'IBMUSER', 'DSNLOC1')
  db.prepare(ddl, s).run(s, [])
  const cols = db.prepare(select, s).columns
  db.close()
  return cols
}

function sink(dynamic: boolean): LobSink & { externals: Buffer[]; refs: Buffer[] } {
  const externals: Buffer[] = []
  const refs: Buffer[] = []
  return {
    format: { dynamic, small: 4, medium: 8 },
    externals,
    refs,
    external: (b) => externals.push(b),
    reference: (v) => (refs.push(v), Buffer.alloc(8, refs.length)),
  }
}

describe('LOBs', () => {
  it('parses BLOB, CLOB and DBCLOB with K, M and G lengths', () => {
    const cols = columns(
      'CREATE TABLE L (A BLOB, B BLOB(2G), C CLOB(64K), D DBCLOB(1M), E CLOB(10) FOR MIXED DATA)',
      'SELECT A, B, C, D, E FROM L',
    )
    expect(cols.map((c) => [c.type.name, c.type.sqlType, c.type.length, c.type.charKind])).toEqual([
      ['BLOB', 404, 1048576, undefined],
      ['BLOB', 404, 2147483647, undefined],
      ['CLOB', 408, 65536, 'sbcs'],
      ['DBCLOB', 412, 1048576, 'graphic'],
      ['CLOB', 408, 10, 'mixed'],
    ])
  })

  it('describes LOB fields by DRDA type and placeholder size', () => {
    const cols = columns(
      'CREATE TABLE L (B BLOB NOT NULL, C CLOB FOR SBCS DATA, D DBCLOB, M CLOB) CCSID UNICODE',
      'SELECT B, C, D, M FROM L',
    )
    const fields = cols.map((c) =>
      wireField(c.type, ebcdic, unicode, ebcdic, { lobPlaceholder: 9 }),
    )
    expect(fields.map((f) => [f.drdaType, f.length, f.ccsid, f.override])).toEqual([
      [0xc8, 0x8009, 0, false],
      [0xcb, 0x8009, 367, true],
      [0xcd, 0x8009, 1200, true],
      [0xcf, 0x8009, 1208, true],
    ])
  })

  it('sends values inline, as EXTDTA or by reference with DYNDTAFMT', () => {
    const [col] = columns('CREATE TABLE L (B BLOB)', 'SELECT B FROM L')
    const f = wireField(col!.type, ebcdic, unicode, ebcdic, { lobPlaceholder: 9 })
    const s = sink(true)
    expect(encodeLob(Buffer.from('abc'), f, s).toString('hex')).toBe(
      '01' + '0000000000000003' + '616263',
    )
    expect(encodeLob(Buffer.alloc(6, 1), f, s).toString('hex')).toBe('02' + '0000000000000006')
    expect(s.externals).toEqual([Buffer.from([0, 1, 1, 1, 1, 1, 1])])
    expect(encodeLob(Buffer.alloc(9, 2), f, s).toString('hex')).toBe(
      '03' + '0000000000000009' + '0101010101010101',
    )
    expect(s.refs).toEqual([Buffer.alloc(9, 2)])
  })

  it('sends every non-empty value as EXTDTA without DYNDTAFMT', () => {
    const [col] = columns('CREATE TABLE L (C DBCLOB NOT NULL) CCSID UNICODE', 'SELECT C FROM L')
    const f = wireField(col!.type, ebcdic, unicode, ebcdic)
    const s = sink(false)
    // DBCLOB lengths count characters.
    expect(encodeLob('ab', f, s).toString('hex')).toBe('0000000000000002')
    expect(encodeLob('', f, s).toString('hex')).toBe('0000000000000000')
    expect(s.externals).toEqual([Buffer.from('0061006200', 'hex').subarray(0, 4)])
  })

  it('ends a query block at a row with EXTDTA and sends the EXTDTA after it', () => {
    const [id, lob] = columns(
      'CREATE TABLE L (ID INT NOT NULL, B BLOB NOT NULL)',
      'SELECT ID, B FROM L',
    )
    const fields = [id!, lob!].map((c) =>
      wireField(c.type, ebcdic, unicode, ebcdic, { lobPlaceholder: 9 }),
    )
    const q: OpenQuery = {
      instance: 1n,
      section: 'x',
      fields,
      rows: [
        [1n, Buffer.alloc(2, 1)],
        [2n, Buffer.alloc(100, 2)],
        [3n, Buffer.alloc(2, 3)],
      ],
      next: 0,
      carry: Buffer.alloc(0),
      extdta: [],
      fixedRow: false,
      hold: false,
      blockSize: 32767,
      maxExtra: 10,
      lobFormat: { dynamic: true, small: 10, medium: 1000 },
      references: new Map(),
      nextReference: 1n,
    }
    const out = nextBlocks(q, ctx)
    expect(out.map((o) => o.codePoint)).toEqual([CP.QRYDTA, CP.EXTDTA, CP.QRYDTA])
    expect(out[1]!.data).toEqual(Buffer.alloc(100, 2))
  })
})
