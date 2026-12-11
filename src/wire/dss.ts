import { ProtocolViolation } from './errors'

/** DSS types (low nibble of the format byte). */
export const DssType = { REQUEST: 1, REPLY: 2, OBJECT: 3 } as const

const MAGIC = 0xd0
const CHAINED = 0x40
const SAME_CORRELATOR = 0x10
const MAX_SEGMENT = 0x7fff

/** One data stream structure: a header and the DDM bytes it carries. */
export interface Dss {
  type: number
  correlator: number
  chained: boolean
  payload: Buffer
}

/**
 * Splits a TCP byte stream into DSSs. A DSS longer than 32767 bytes comes as
 * a first segment with the length's high bit set, then continuation segments
 * that each start with a 2-byte length (high bit set while more follow).
 */
/** Most bytes a connection may buffer before a DSS or chain completes. */
export const MAX_BUFFERED = 64 * 1024 * 1024

export class DssReader {
  private buffer: Buffer = Buffer.alloc(0)

  push(chunk: Buffer): Dss[] {
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk
    if (this.buffer.length > MAX_BUFFERED)
      throw new ProtocolViolation(`more than ${MAX_BUFFERED} bytes without a complete DSS`)
    const out: Dss[] = []
    for (;;) {
      const dss = this.next()
      if (!dss) return out
      out.push(dss)
    }
  }

  private next(): Dss | undefined {
    const b = this.buffer
    if (b.length < 6) return undefined
    const ll = b.readUInt16BE(0)
    if (b[2] !== MAGIC) throw new ProtocolViolation(`DSS magic byte is X'${b[2]!.toString(16)}'`)
    const format = b[3]!
    const correlator = b.readUInt16BE(4)
    let length = ll & 0x7fff
    if (length < 6) throw new ProtocolViolation(`DSS length ${length}`)
    if (b.length < length) return undefined
    const parts = [b.subarray(6, length)]
    let pos = length
    let more = (ll & 0x8000) !== 0
    while (more) {
      if (b.length < pos + 2) return undefined
      const seg = b.readUInt16BE(pos)
      length = seg & 0x7fff
      if (length < 2) throw new ProtocolViolation('bad DSS continuation length')
      if (b.length < pos + length) return undefined
      parts.push(b.subarray(pos + 2, pos + length))
      pos += length
      more = (seg & 0x8000) !== 0
    }
    this.buffer = b.subarray(pos)
    return {
      type: format & 0x0f,
      correlator,
      chained: (format & CHAINED) !== 0,
      payload: Buffer.concat(parts),
    }
  }
}

/** A reply DSS to send. */
export interface OutDss {
  type: number
  correlator: number
  payload: Buffer
}

/** Frame a reply chain: every DSS but the last is chained to the next. */
export function writeDssChain(list: readonly OutDss[]): Buffer {
  const out: Buffer[] = []
  list.forEach((d, i) => {
    const next = list[i + 1]
    let format = d.type
    if (next) format |= CHAINED
    if (next && next.correlator === d.correlator) format |= SAME_CORRELATOR
    out.push(frame(format, d.correlator, d.payload))
  })
  return Buffer.concat(out)
}

function frame(format: number, correlator: number, payload: Buffer): Buffer {
  const head = Buffer.alloc(6)
  head[2] = MAGIC
  head[3] = format
  head.writeUInt16BE(correlator, 4)
  if (payload.length + 6 <= MAX_SEGMENT) {
    head.writeUInt16BE(payload.length + 6, 0)
    return Buffer.concat([head, payload])
  }
  // First segment fills 32767 bytes; continuations carry 32765 bytes each.
  head.writeUInt16BE(0xffff, 0)
  const parts = [head, payload.subarray(0, MAX_SEGMENT - 6)]
  let pos = MAX_SEGMENT - 6
  while (pos < payload.length) {
    const take = Math.min(MAX_SEGMENT - 2, payload.length - pos)
    const seg = Buffer.alloc(2)
    const last = pos + take >= payload.length
    seg.writeUInt16BE((take + 2) | (last ? 0 : 0x8000))
    parts.push(seg, payload.subarray(pos, pos + take))
    pos += take
  }
  return Buffer.concat(parts)
}
