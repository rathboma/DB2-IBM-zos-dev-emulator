import { isWord } from './lexer'
import type { Token } from './lexer'
import { matching } from './ddl'
import { parseType } from './type-parser'
import { storageClass } from './types'

/**
 * Replace the target type of each `CAST(x AS type)` with the SQLite storage
 * class the emulator keeps that type in. SQLite would otherwise give Db2
 * names such as DECFLOAT or TIMESTAMP numeric affinity and turn
 * `CAST('2024-02-29-...' AS TIMESTAMP)` into 2024. Only the SQL handed to
 * SQLite changes; describe still sees the Db2 type.
 */
export function sqliteCasts(tokens: Token[]): Token[] {
  const out = [...tokens]
  for (let i = out.length - 1; i >= 0; i--) {
    if (!isWord(out[i], 'CAST') || out[i + 1]?.text !== '(') continue
    const close = matching(out, i + 1)
    let as = -1
    let depth = 0
    for (let k = i + 2; k < close; k++) {
      const t = out[k]!
      if (t.kind === 'punct' && t.text === '(') depth++
      else if (t.kind === 'punct' && t.text === ')') depth--
      else if (depth === 0 && isWord(t, 'AS')) as = k
    }
    if (as < 0) continue
    try {
      const { type, next } = parseType(out, as + 1, 'EBCDIC')
      if (next !== close) continue
      out.splice(as + 1, next - as - 1, { kind: 'word', text: storageClass(type) })
    } catch {
      // Not a type the emulator knows: leave it for SQLite to judge.
    }
  }
  return out
}
