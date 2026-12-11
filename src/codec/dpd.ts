// Densely packed decimal (IEEE 754-2008, clause 3.5.2): three decimal digits
// Copied from rathboma/db2-node src/types/dpd.ts (same licence).
// in a 10-bit declet. Tables are built once from the encoding rules.

/** Declet (0-1023) to its value 0-999. Non-canonical declets decode too. */
export const DECLET_TO_NUMBER = new Uint16Array(1024)
/** Value 0-999 to its canonical declet. */
export const NUMBER_TO_DECLET = new Uint16Array(1000)

const bit = (v: number, n: number) => (v >> n) & 1

function decodeDeclet(d: number): number {
  // Bits p q r s t u v w x y, p the most significant.
  const [p, q, r, s, t, u, v, w, x, y] = [9, 8, 7, 6, 5, 4, 3, 2, 1, 0].map((n) => bit(d, n)) as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ]
  const pqr = (p << 2) | (q << 1) | r
  const stu = (s << 2) | (t << 1) | u
  const wxy = (w << 2) | (x << 1) | y
  let d2: number, d1: number, d0: number
  if (v === 0) [d2, d1, d0] = [pqr, stu, wxy]
  else if (w === 0 && x === 0) [d2, d1, d0] = [pqr, stu, 8 + y]
  else if (w === 0) [d2, d1, d0] = [pqr, 8 + u, (s << 2) | (t << 1) | y]
  else if (x === 0) [d2, d1, d0] = [8 + r, stu, (p << 2) | (q << 1) | y]
  else if (s === 0 && t === 0) [d2, d1, d0] = [8 + r, 8 + u, (p << 2) | (q << 1) | y]
  else if (s === 0) [d2, d1, d0] = [8 + r, (p << 2) | (q << 1) | u, 8 + y]
  else if (t === 0) [d2, d1, d0] = [pqr, 8 + u, 8 + y]
  else [d2, d1, d0] = [8 + r, 8 + u, 8 + y]
  // Every digit is at most 9 (8 + one bit), so non-canonical declets (spare
  // bits set) decode to a valid number, as IEEE 754 requires.
  return d2 * 100 + d1 * 10 + d0
}

function encodeDeclet(n: number): number {
  const d2 = Math.floor(n / 100)
  const d1 = Math.floor(n / 10) % 10
  const d0 = n % 10
  const big = (d: number) => (d >= 8 ? 1 : 0)
  const key = (big(d2) << 2) | (big(d1) << 1) | big(d0)
  const b = (d: number, n: number) => bit(d, n)
  // [pqr, stu, v, wxy] for each combination of large digits (a e i).
  const [pqr, stu, v, wxy] = (() => {
    switch (key) {
      case 0b000:
        return [d2, d1, 0, d0]
      case 0b001:
        return [d2, d1, 1, b(d0, 0)]
      case 0b010:
        return [d2, (b(d0, 2) << 2) | (b(d0, 1) << 1) | b(d1, 0), 1, 0b010 | b(d0, 0)]
      case 0b011:
        return [d2, 0b100 | b(d1, 0), 1, 0b110 | b(d0, 0)]
      case 0b100:
        return [(b(d0, 2) << 2) | (b(d0, 1) << 1) | b(d2, 0), d1, 1, 0b100 | b(d0, 0)]
      case 0b101:
        return [(b(d1, 2) << 2) | (b(d1, 1) << 1) | b(d2, 0), 0b010 | b(d1, 0), 1, 0b110 | b(d0, 0)]
      case 0b110:
        return [(b(d0, 2) << 2) | (b(d0, 1) << 1) | b(d2, 0), b(d1, 0), 1, 0b110 | b(d0, 0)]
      default:
        return [b(d2, 0), 0b110 | b(d1, 0), 1, 0b110 | b(d0, 0)]
    }
  })()
  return (pqr << 7) | (stu << 4) | (v << 3) | wxy
}

for (let d = 0; d < 1024; d++) DECLET_TO_NUMBER[d] = decodeDeclet(d)
for (let n = 0; n < 1000; n++) NUMBER_TO_DECLET[n] = encodeDeclet(n)
