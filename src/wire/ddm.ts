import { ProtocolViolation } from './errors'

/** One DDM object: a code point and its data (parameters or a value). */
export interface DdmObject {
  codePoint: number
  data: Buffer
}

/**
 * Read the DDM objects in `data` (LL CP data ...). A length with the high
 * bit set is the DDM extended-length form: the low bits give the header
 * size, 4 plus the bytes after the code point that hold the data length.
 */
export function readObjects(data: Buffer): DdmObject[] {
  const out: DdmObject[] = []
  let pos = 0
  while (pos < data.length) {
    if (pos + 4 > data.length) throw new ProtocolViolation('truncated DDM header', pos)
    const ll = data.readUInt16BE(pos)
    const codePoint = data.readUInt16BE(pos + 2)
    if (ll & 0x8000) {
      const extra = (ll & 0x7fff) - 4
      if (extra === 0) {
        // X'8004': length not given, the object runs to the end of its DSS
        // (a streamed EXTDTA whose size the client did not know).
        out.push({ codePoint, data: data.subarray(pos + 4) })
        break
      }
      if (extra < 1 || extra > 8 || pos + 4 + extra > data.length) {
        throw new ProtocolViolation(`bad DDM extended length ${extra}`, pos)
      }
      let length = 0
      for (let i = 0; i < extra; i++) length = length * 256 + data[pos + 4 + i]!
      const start = pos + 4 + extra
      if (start + length > data.length) throw new ProtocolViolation('truncated DDM object', pos)
      out.push({ codePoint, data: data.subarray(start, start + length) })
      pos = start + length
    } else {
      if (ll < 4 || pos + ll > data.length) throw new ProtocolViolation(`bad DDM length ${ll}`, pos)
      out.push({ codePoint, data: data.subarray(pos + 4, pos + ll) })
      pos += ll
    }
  }
  return out
}

/** Parameters of a command or reply, by code point (the last one wins). */
export function paramMap(data: Buffer): Map<number, Buffer> {
  const map = new Map<number, Buffer>()
  for (const p of readObjects(data)) map.set(p.codePoint, p.data)
  return map
}

/** Encode one DDM object, with the extended length form (X'8008', 4-byte length) above 32763 bytes. */
export function ddm(codePoint: number, ...parts: (Buffer | Uint8Array)[]): Buffer {
  const body = Buffer.concat(parts)
  if (body.length + 4 <= 0x7fff) {
    const head = Buffer.alloc(4)
    head.writeUInt16BE(body.length + 4, 0)
    head.writeUInt16BE(codePoint, 2)
    return Buffer.concat([head, body])
  }
  const head = Buffer.alloc(8)
  head.writeUInt16BE(0x8008, 0)
  head.writeUInt16BE(codePoint, 2)
  head.writeUInt32BE(body.length, 4)
  return Buffer.concat([head, body])
}

export const u8 = (cp: number, v: number) => ddm(cp, Buffer.of(v))

export function u16(cp: number, v: number): Buffer {
  const b = Buffer.alloc(2)
  b.writeUInt16BE(v)
  return ddm(cp, b)
}

export function u32(cp: number, v: number): Buffer {
  const b = Buffer.alloc(4)
  b.writeUInt32BE(v)
  return ddm(cp, b)
}

export function u64(cp: number, v: bigint): Buffer {
  const b = Buffer.alloc(8)
  b.writeBigUInt64BE(v)
  return ddm(cp, b)
}

/** Read an unsigned big-endian number of 1 to 8 bytes. */
export function readUnsigned(b: Buffer | undefined): number | undefined {
  if (!b || b.length === 0) return undefined
  let v = 0
  for (const byte of b) v = v * 256 + byte
  return v
}
