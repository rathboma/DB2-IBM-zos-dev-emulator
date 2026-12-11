import type { WireField } from '../reply/columns'
import { isLob } from '../reply/lobs'
import type { LobFormat, LobSink } from '../reply/lobs'
import { encodeRow } from '../reply/query-data'
import type { RowContext } from '../reply/query-data'
import { CP } from '../wire/codepoints.generated'

/** A LOB value kept on the server for GETNXTCHK. */
export interface LobReference {
  data: Buffer
  nullable: boolean
  /** Bytes already sent. */
  pos: number
  /** Index of the row that holds the reference. */
  row: number
}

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
  /** EXTDTA bodies to send once the row they belong to has been sent. */
  extdta: Buffer[]
  fixedRow: boolean
  hold: boolean
  blockSize: number
  /** Extra blocks allowed per request; -1 for no limit (capped at 100 as on z/OS). */
  maxExtra: number
  lobFormat: LobFormat
  /** Progressive references from the last OPNQRY or CNTQRY reply, by hex id. */
  references: Map<string, LobReference>
  nextReference: bigint
}

/** One object of a query reply: QRYDTA or EXTDTA, with its body. */
export interface QueryObject {
  codePoint: number
  data: Buffer
}

const MAX_EXTRA = 100
const MIN_BLOCK = 512

export function blockSizeOf(requested: number | undefined): number {
  return Math.max(requested ?? 32767, MIN_BLOCK)
}

export const hasLobs = (q: OpenQuery) => q.fields.some(isLob)

function sinkFor(q: OpenQuery, externals: Buffer[]): LobSink {
  return {
    format: q.lobFormat,
    external: (body) => externals.push(body),
    reference: (data, nullable) => {
      const id = Buffer.alloc(8)
      id.writeBigUInt64BE(q.nextReference++)
      // encodeRow runs after q.next++, so the row being encoded is q.next - 1.
      q.references.set(id.toString('hex'), { data, nullable, pos: 0, row: q.next - 1 })
      return id
    },
  }
}

/**
 * Rows for one OPNQRY or CNTQRY reply, as QRYDTA bodies with the EXTDTA
 * objects of their LOB values after them. Limited block protocol fills
 * each block to the block size, splitting a row across blocks when it does
 * not fit (the client joins them), and sends up to 1 + MAXBLKEXT blocks. A
 * row with EXTDTA values ends its block, and the EXTDTAs follow it. Fixed
 * row protocol sends `rowset` rows (default 1).
 */
export function nextBlocks(q: OpenQuery, ctx: RowContext, rowset?: number): QueryObject[] {
  const out: QueryObject[] = []
  const extdta = (bodies: Buffer[]) =>
    bodies.forEach((data) => out.push({ codePoint: CP.EXTDTA, data }))
  if (q.fixedRow) {
    const count = Math.max(rowset ?? 1, 1)
    const rows: Buffer[] = []
    const externals: Buffer[] = []
    const rowCtx = { ...ctx, lobs: sinkFor(q, externals) }
    while (rows.length < count && q.next < q.rows.length)
      rows.push(encodeRow(q.rows[q.next++]!, q.fields, rowCtx))
    if (rows.length) out.push({ codePoint: CP.QRYDTA, data: Buffer.concat(rows) })
    extdta(externals)
    return out
  }
  const limit = 1 + (q.maxExtra < 0 ? MAX_EXTRA : Math.min(q.maxExtra, MAX_EXTRA))
  // A query block is the whole OBJDSS: DSS header, DDM header, then data.
  const room = q.blockSize - (q.blockSize > 0x7fff ? 14 : 10)
  let blocks = 0
  while (blocks < limit && !finished(q)) {
    let block = q.carry
    if (q.extdta.length === 0) {
      const rowCtx = { ...ctx, lobs: sinkFor(q, q.extdta) }
      while (block.length < room && q.next < q.rows.length && q.extdta.length === 0) {
        block = Buffer.concat([block, encodeRow(q.rows[q.next++]!, q.fields, rowCtx)])
      }
    }
    q.carry = block.subarray(room)
    out.push({ codePoint: CP.QRYDTA, data: block.subarray(0, room) })
    blocks++
    if (q.carry.length === 0 && q.extdta.length > 0) extdta(q.extdta.splice(0))
  }
  return out
}

/**
 * Drop the references of rows the client had whole before this request: a
 * reference lives until the next CNTQRY. A row whose end is still waiting
 * (split across blocks) keeps its references.
 */
export function expireReferences(q: OpenQuery) {
  const firstUnsent = q.carry.length > 0 || q.extdta.length > 0 ? q.next - 1 : q.next
  for (const [id, ref] of q.references) if (ref.row < firstUnsent) q.references.delete(id)
}

export const finished = (q: OpenQuery) =>
  q.next >= q.rows.length && q.carry.length === 0 && q.extdta.length === 0
