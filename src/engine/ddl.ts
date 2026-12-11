import { identifier, isWord } from './lexer'
import type { Token } from './lexer'
import type { Catalog, ColumnDef } from './catalog'
import { SqlError } from './sql-error'
import { parseType } from './type-parser'
import type { EncodingScheme } from './types'

/** Read `[schema.]name` at `pos`; the schema defaults to `schema`. */
export function qualifiedName(tokens: Token[], pos: number, schema: string) {
  const first = identifier(tokens[pos])
  if (!first) throw new SqlError(-104, '42601', [tokens[pos]?.text ?? '', ''])
  if (tokens[pos + 1]?.text === '.' && identifier(tokens[pos + 2])) {
    return { schema: first, name: identifier(tokens[pos + 2])!, next: pos + 3 }
  }
  return { schema, name: first, next: pos + 1 }
}

/** CREATE TABLE name (columns) [CCSID EBCDIC|UNICODE|ASCII] [IN ...]. */
export function createTable(
  tokens: Token[],
  catalog: Catalog,
  schema: string,
  defaultScheme: EncodingScheme,
) {
  const { schema: owner, name, next } = qualifiedName(tokens, 2, schema)
  if (catalog.has(owner, name)) throw new SqlError(-601, '42710', [`${owner}.${name}`, 'TABLE'])
  const close = matching(tokens, next)
  const scheme = tableScheme(tokens.slice(close + 1), defaultScheme)
  const columns: ColumnDef[] = []
  const constraints: string[] = []
  for (const part of splitTopLevel(tokens, next + 1, close)) {
    const head = part[0]
    if (isWord(head, 'PRIMARY', 'UNIQUE', 'CONSTRAINT', 'FOREIGN', 'CHECK')) {
      constraints.push(...constraintSql(part))
      continue
    }
    columns.push(columnDef(part, scheme, constraints))
  }
  if (columns.length === 0) throw new SqlError(-104, '42601', [')', ''])
  catalog.create({ schema: owner, name, scheme, columns, system: false }, constraints)
}

function columnDef(part: Token[], scheme: EncodingScheme, constraints: string[]): ColumnDef {
  const name = identifier(part[0])
  if (!name) throw new SqlError(-104, '42601', [part[0]?.text ?? '', ''])
  const { type, next } = parseType(part, 1, scheme)
  let generated = type.name === 'ROWID'
  for (let i = next; i < part.length; i++) {
    const t = part[i]!
    if (isWord(t, 'NOT') && isWord(part[i + 1], 'NULL')) {
      type.nullable = false
      i++
    } else if (isWord(t, 'PRIMARY')) {
      type.nullable = false
      constraints.push(`PRIMARY KEY ("${name}")`)
    } else if (isWord(t, 'UNIQUE')) {
      constraints.push(`UNIQUE ("${name}")`)
    } else if (isWord(t, 'GENERATED')) {
      generated = true
    }
  }
  return { name, type, generated }
}

function constraintSql(part: Token[]): string[] {
  let i = isWord(part[0], 'CONSTRAINT') ? 2 : 0
  const kind = part[i]?.text
  if (kind !== 'PRIMARY' && kind !== 'UNIQUE') return [] // FOREIGN KEY and CHECK are not modelled
  while (i < part.length && part[i]!.text !== '(') i++
  const names = part.slice(i + 1, matching(part, i)).filter((t) => t.text !== ',')
  const list = names.map((t) => `"${t.text}"`).join(', ')
  return [`${kind === 'PRIMARY' ? 'PRIMARY KEY' : 'UNIQUE'} (${list})`]
}

function tableScheme(options: Token[], fallback: EncodingScheme): EncodingScheme {
  const i = options.findIndex((t) => isWord(t, 'CCSID'))
  if (i < 0) return fallback
  const value = options[i + 1]?.text
  if (value === 'EBCDIC') return 'EBCDIC'
  if (value === 'UNICODE' || value === 'ASCII') return 'UNICODE'
  throw new SqlError(-104, '42601', [value ?? '', 'EBCDIC UNICODE'])
}

/** Index of the `)` that closes the `(` at `open`. */
export function matching(tokens: Token[], open: number): number {
  if (tokens[open]?.text !== '(') throw new SqlError(-104, '42601', [tokens[open]?.text ?? '', '('])
  let depth = 0
  for (let i = open; i < tokens.length; i++) {
    if (tokens[i]!.kind !== 'punct') continue
    if (tokens[i]!.text === '(') depth++
    if (tokens[i]!.text === ')' && --depth === 0) return i
  }
  throw new SqlError(-104, '42601', ['', ')'])
}

/** Split tokens[start, end) at commas outside parentheses. */
export function splitTopLevel(tokens: Token[], start: number, end: number): Token[][] {
  const parts: Token[][] = [[]]
  let depth = 0
  for (let i = start; i < end; i++) {
    const t = tokens[i]!
    if (t.kind === 'punct' && t.text === '(') depth++
    if (t.kind === 'punct' && t.text === ')') depth--
    if (depth === 0 && t.kind === 'punct' && t.text === ',') parts.push([])
    else parts.at(-1)!.push(t)
  }
  return parts.filter((p) => p.length > 0)
}

/** DROP TABLE name. */
export function dropTable(tokens: Token[], catalog: Catalog, schema: string) {
  const { schema: owner, name } = qualifiedName(tokens, 2, schema)
  const def = catalog.get(owner, name)
  if (!def) throw new SqlError(-204, '42704', [`${owner}.${name}`])
  if (def.system) throw new SqlError(-607, '42832', ['DROP'])
  catalog.drop(owner, name)
}
