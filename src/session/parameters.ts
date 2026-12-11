import { decodeDecfloat } from '../codec/decfloat'
import { decodeHexFloat, decodePacked, decodeZoned } from '../codec/numbers'
import { DRDA_TIMESTAMP_TZ } from '../reply/columns'
import { getCodec } from '../codec/ccsid'
import type { CcsidSet } from '../config'
import { SqlError } from '../engine/sql-error'
import { CP } from '../wire/codepoints.generated'
import { readObjects } from '../wire/ddm'
import { ProtocolViolation } from '../wire/errors'

/** How the client represents its data: from its ACCRDB TYPDEFNAM/TYPDEFOVR. */
export interface ClientFormat {
  littleEndian: boolean
  hexFloat: boolean
  ccsids: CcsidSet
}

export function clientFormat(typdefnam: string, ccsids: Partial<CcsidSet>): ClientFormat {
  return {
    littleEndian: typdefnam === 'QTDSQLX86' || typdefnam === 'QTDSQLVAX',
    hexFloat: typdefnam === 'QTDSQL370',
    ccsids: {
      sbcs: ccsids.sbcs ?? 500,
      mixed: ccsids.mixed ?? 1208,
      graphic: ccsids.graphic ?? 1200,
    },
  }
}

interface Field {
  type: number
  length: number
}

/** A LOB parameter whose value follows in an EXTDTA object: its CCSID, or 0 for BLOB. */
class LobLater {
  constructor(readonly ccsid: number) {}
}

/**
 * Decode an SQLDTA (FDODSC + FDODTA) into parameter values, in the client's
 * own representation. LOB values come from the EXTDTA objects that follow.
 */
export function decodeSqldta(sqldta: Buffer, extdta: Buffer[], fmt: ClientFormat): unknown[] {
  const parts = new Map(readObjects(sqldta).map((o) => [o.codePoint, o.data]))
  const fdodsc = parts.get(CP.FDODSC)
  const fdodta = parts.get(CP.FDODTA)
  if (!fdodsc || !fdodta) throw new ProtocolViolation('SQLDTA without FDODSC and FDODTA')
  const fields = descriptorFields(fdodsc)
  const r = new Reader(fdodta)
  if (r.u8() !== 0) return fields.map(() => null) // whole group null
  const values = fields.map((f) => {
    if (f.type % 2 === 1 && r.u8() >= 0x80) return null
    return readValue(r, f, fmt)
  })
  let next = 0
  return values.map((v) => {
    if (!(v instanceof LobLater)) return v
    const data = extdta[next++]
    if (!data) throw new ProtocolViolation('missing EXTDTA for a LOB parameter')
    if (data[0] === 0xff) return null
    const bytes = Buffer.from(data.subarray(1))
    return v.ccsid ? getCodec(v.ccsid).decode(bytes) : bytes
  })
}

function descriptorFields(d: Buffer): Field[] {
  const out: Field[] = []
  let pos = 0
  while (pos < d.length) {
    const length = d[pos]!
    const type = d[pos + 1]!
    if (length < 3 || pos + length > d.length)
      throw new ProtocolViolation('bad FDODSC triplet', pos)
    if (type === 0x76 || type === 0x7f) {
      for (let p = pos + 3; p + 3 <= pos + length; p += 3)
        out.push({ type: d[p]!, length: d.readUInt16BE(p + 1) })
    }
    pos += length
  }
  return out
}

class Reader {
  pos = 0
  constructor(readonly b: Buffer) {}
  take(n: number): Buffer {
    if (this.pos + n > this.b.length)
      throw new ProtocolViolation('FDODTA shorter than its descriptor', this.pos)
    const out = this.b.subarray(this.pos, this.pos + n)
    this.pos += n
    return out
  }
  u8() {
    return this.take(1)[0]!
  }
  u16() {
    return this.take(2).readUInt16BE()
  }
}

function readValue(r: Reader, f: Field, fmt: ClientFormat): unknown {
  const type = f.type & ~1
  const le = fmt.littleEndian
  const text = (ccsid: number, bytes: Buffer) => getCodec(ccsid).decode(bytes)
  if (type === DRDA_TIMESTAMP_TZ) return text(fmt.ccsids.sbcs, r.take(f.length)).trim()
  switch (type) {
    case 0x02:
      return BigInt(le ? r.take(4).readInt32LE() : r.take(4).readInt32BE())
    case 0x04:
      return BigInt(le ? r.take(2).readInt16LE() : r.take(2).readInt16BE())
    case 0x16:
      return le ? r.take(8).readBigInt64LE() : r.take(8).readBigInt64BE()
    case 0x0a:
    case 0x0c: {
      const b = r.take(f.length)
      if (fmt.hexFloat) return decodeHexFloat(b)
      if (f.length === 4) return le ? b.readFloatLE() : b.readFloatBE()
      return le ? b.readDoubleLE() : b.readDoubleBE()
    }
    case 0x10:
      return decodeZoned(r.take(f.length >> 8), f.length & 0xff)
    case 0xba:
      return decodeDecfloat(r.take(f.length), 0, f.length)
    case 0x0e:
      return decodePacked(r.take(Math.floor((f.length >> 8) / 2) + 1), f.length & 0xff)
    case 0x20:
    case 0x22:
    case 0x24:
    case 0xb6:
      return text(fmt.ccsids.sbcs, r.take(f.length)).trim()
    case 0x26:
    case 0xc0:
      return Buffer.from(r.take(f.length))
    case 0x28:
    case 0x2a:
    case 0xc2:
      return Buffer.from(r.take(r.u16()))
    case 0x30:
      return text(fmt.ccsids.sbcs, r.take(f.length))
    case 0x32:
    case 0x34:
      return text(fmt.ccsids.sbcs, r.take(r.u16()))
    case 0x3c:
      return text(fmt.ccsids.mixed, r.take(f.length))
    case 0x3e:
    case 0x40:
      return text(fmt.ccsids.mixed, r.take(r.u16()))
    case 0x36:
      return text(fmt.ccsids.graphic, r.take(f.length * 2))
    case 0x38:
    case 0x3a:
      return text(fmt.ccsids.graphic, r.take(r.u16() * 2))
    case 0xbe:
      return r.u8() !== 0
    case 0xc6: // XMLSEE: UTF-8 XML in EXTDTA
    case 0xc8:
    case 0xca:
    case 0xcc:
    case 0xce: {
      r.take(f.length & 0x7fff) // placeholder: the value is in EXTDTA
      const ccsids = {
        0xc8: 0,
        0xca: fmt.ccsids.sbcs,
        0xcc: fmt.ccsids.graphic,
        0xce: fmt.ccsids.mixed,
        0xc6: 1208,
      }
      return new LobLater(ccsids[type])
    }
    default:
      throw new SqlError(
        -301,
        '07006',
        [String(type)],
        `emulator: parameter DRDA type X'${type.toString(16)}' not supported`,
      )
  }
}
