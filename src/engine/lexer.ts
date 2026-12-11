/** One SQL token. Unquoted identifiers and keywords are upper-cased. */
export interface Token {
  kind: 'word' | 'quoted' | 'string' | 'hex' | 'number' | 'param' | 'punct'
  text: string
}

const PUNCT2 = new Set(['<=', '>=', '<>', '!=', '||', '¬='])

/** Split SQL into tokens, dropping whitespace and comments. */
export function tokenize(sql: string): Token[] {
  const out: Token[] = []
  let i = 0
  while (i < sql.length) {
    const c = sql[i]!
    if (/\s/.test(c)) {
      i++
    } else if (sql.startsWith('--', i)) {
      while (i < sql.length && sql[i] !== '\n') i++
    } else if (sql.startsWith('/*', i)) {
      const end = sql.indexOf('*/', i + 2)
      i = end < 0 ? sql.length : end + 2
    } else if ((c === 'X' || c === 'x') && sql[i + 1] === "'") {
      const { text, next } = quoted(sql, i + 1, "'")
      out.push({ kind: 'hex', text })
      i = next
    } else if (c === "'") {
      const { text, next } = quoted(sql, i, "'")
      out.push({ kind: 'string', text })
      i = next
    } else if (c === '"') {
      const { text, next } = quoted(sql, i, '"')
      out.push({ kind: 'quoted', text })
      i = next
    } else if (/[A-Za-z_$#@]/.test(c)) {
      let j = i + 1
      while (j < sql.length && /[A-Za-z0-9_$#@]/.test(sql[j]!)) j++
      out.push({ kind: 'word', text: sql.slice(i, j).toUpperCase() })
      i = j
    } else if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(sql[i + 1] ?? ''))) {
      const m = /^(\d*\.?\d*(?:[eE][+-]?\d+)?)/.exec(sql.slice(i))!
      out.push({ kind: 'number', text: m[1]! })
      i += m[1]!.length
    } else if (c === '?') {
      out.push({ kind: 'param', text: '?' })
      i++
    } else {
      const two = sql.slice(i, i + 2)
      const text = PUNCT2.has(two) ? two : c
      out.push({ kind: 'punct', text })
      i += text.length
    }
  }
  return out
}

function quoted(sql: string, start: number, q: string): { text: string; next: number } {
  let text = ''
  let i = start + 1
  for (;;) {
    if (i >= sql.length) throw new SyntaxError(`unterminated ${q} literal`)
    if (sql[i] === q) {
      if (sql[i + 1] === q) {
        text += q
        i += 2
        continue
      }
      return { text, next: i + 1 }
    }
    text += sql[i]
    i++
  }
}

/** Write tokens back out as SQL (for SQLite). */
export function untokenize(tokens: readonly Token[]): string {
  return tokens.map(render).join(' ')
}

function render(t: Token): string {
  switch (t.kind) {
    case 'string':
      return `'${t.text.replace(/'/g, "''")}'`
    case 'quoted':
      return `"${t.text.replace(/"/g, '""')}"`
    case 'hex':
      return `X'${t.text}'`
    default:
      return t.text
  }
}

/** Is token `t` the keyword `word`? */
export const isWord = (t: Token | undefined, ...words: string[]) =>
  t !== undefined && t.kind === 'word' && words.includes(t.text)

/** Identifier text of a word or quoted token. */
export const identifier = (t: Token | undefined): string | undefined =>
  t && (t.kind === 'word' || t.kind === 'quoted') ? t.text : undefined
