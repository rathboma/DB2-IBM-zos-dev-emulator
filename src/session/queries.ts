import type { WireField } from '../reply/columns'
import { encodeRow } from '../reply/query-data'
import type { RowContext } from '../reply/query-data'

/** An open cursor. */
export interface OpenQuery {
  instance: bigint
  section: string
  fields: WireField[]
  rows: unknown[][]
  /** Next row to encode. */
  next: number
  /** Encoded bytes not sent yet (the rest of a row split across blocks). */
  carry: Buffer
  fixedRow: boolean
  hold: boolean
  blockSize: number
  /** Extra blocks allowed per request; -1 for no limit (capped at 100 as on z/OS). */
  maxExtra: number
}

const MAX_EXTRA = 100
const MIN_BLOCK = 512

export function blockSizeOf(requested: number | undefined): number {
  return Math.max(requested ?? 32767, MIN_BLOCK)
}

/**
 * Rows for one OPNQRY or CNTQRY reply, as QRYDTA bodies. Limited block
 * protocol fills each block to the block size, splitting a row across
 * blocks when it does not fit (the client joins them), and sends up to
 * 1 + MAXBLKEXT blocks. Fixed row protocol sends `rowset` rows (default 1).
 */
export function nextBlocks(q: OpenQuery, ctx: RowContext, rowset?: number): Buffer[] {
  if (q.fixedRow) {
    const count = Math.max(rowset ?? 1, 1)
    const rows: Buffer[] = []
    while (rows.length < count && q.next < q.rows.length)
      rows.push(encodeRow(q.rows[q.next++]!, q.fields, ctx))
    return rows.length ? [Buffer.concat(rows)] : []
  }
  const limit = 1 + (q.maxExtra < 0 ? MAX_EXTRA : Math.min(q.maxExtra, MAX_EXTRA))
  // A query block is the whole OBJDSS: DSS header, DDM header, then data.
  const room = q.blockSize - (q.blockSize > 0x7fff ? 14 : 10)
  const blocks: Buffer[] = []
  while (blocks.length < limit && !finished(q)) {
    let block = q.carry
    while (block.length < room && q.next < q.rows.length) {
      block = Buffer.concat([block, encodeRow(q.rows[q.next++]!, q.fields, ctx)])
    }
    q.carry = block.subarray(room)
    blocks.push(block.subarray(0, room))
  }
  return blocks
}

export const finished = (q: OpenQuery) => q.next >= q.rows.length && q.carry.length === 0
