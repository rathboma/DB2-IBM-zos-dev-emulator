import { identifier, isWord } from './lexer'
import type { Token } from './lexer'
import type { Catalog } from './catalog'
import { SqlError } from './sql-error'

/** Values of special registers, for CURRENT ... in statements. */
export type Registers = Record<string, string>

export interface Translated {
  tokens: Token[]
  /** FOR UPDATE: the cursor is updatable. */
  forUpdate: boolean
  /** FOR READ ONLY / FOR FETCH ONLY. */
  readOnly: boolean
}

const TABLE_KEYWORDS = new Set(['FROM', 'JOIN', 'INTO', 'UPDATE', 'TABLE'])
const REGISTER_WORDS = new Set([
  'DATE',
  'TIME',
  'TIMESTAMP',
  'SERVER',
  'SQLID',
  'SCHEMA',
  'PACKAGESET',
  'CLIENT_USERID',
  'CLIENT_WRKSTNNAME',
  'CLIENT_APPLNAME',
  'CLIENT_ACCTNG',
  'DEGREE',
  'MEMBER',
])

/**
 * Rewrite Db2 for z/OS SQL into SQL that SQLite runs: table names become
 * the `"SCHEMA.NAME"` SQLite tables, special registers become literals, and
 * clauses SQLite lacks (FETCH FIRST, FOR READ ONLY, WITH UR, ...) are
 * dropped or rewritten.
 */
export function translate(
  input: Token[],
  catalog: Catalog,
  schema: string,
  registers: Registers,
): Translated {
  const out: Token[] = []
  let forUpdate = false
  let readOnly = false
  const cteNames = new Set<string>()
  for (let i = 0; i < input.length; i++) {
    const t = input[i]!
    const next = input[i + 1]
    if (isWord(t, 'WITH') && out.length === 0) {
      collectCteNames(input, cteNames)
    }
    if (isWord(t, 'FOR') && isWord(next, 'READ', 'FETCH') && isWord(input[i + 2], 'ONLY')) {
      readOnly = true
      i += 2
    } else if (isWord(t, 'FOR') && isWord(next, 'UPDATE')) {
      forUpdate = true
      i = skipUpdateOf(input, i + 2) - 1
    } else if (isWord(t, 'WITH') && isWord(next, 'UR', 'CS', 'RS', 'RR')) {
      i = skipIsolation(input, i + 2) - 1
    } else if (isWord(t, 'OPTIMIZE') && isWord(next, 'FOR')) {
      i += 3 // OPTIMIZE FOR n ROW(S)
    } else if (isWord(t, 'QUERYNO')) {
      i += 1
    } else if (isWord(t, 'SKIP') && isWord(next, 'LOCKED')) {
      i += 2
    } else if (isWord(t, 'FETCH') && isWord(next, 'FIRST', 'NEXT')) {
      const n = input[i + 2]?.kind === 'number' ? input[i + 2]!.text : '1'
      out.push({ kind: 'word', text: 'LIMIT' }, { kind: 'number', text: n })
      while (i < input.length && !isWord(input[i], 'ONLY')) i++
    } else if (isWord(t, 'CURRENT') && next?.kind === 'word' && REGISTER_WORDS.has(next.text)) {
      out.push(register(next.text, registers))
      i++
    } else if (t.kind === 'word' && /^CURRENT_(DATE|TIME|TIMESTAMP|SCHEMA)$/.test(t.text)) {
      out.push(register(t.text.slice(8), registers))
    } else if (isWord(t, 'USER', 'SESSION_USER') && !isWord(input[i - 1], 'CLIENT')) {
      out.push({ kind: 'string', text: registers.USER ?? '' })
    } else if (t.kind === 'word' && TABLE_KEYWORDS.has(t.text) && identifier(next)) {
      out.push(t)
      i = tableList(input, i + 1, out, { catalog, schema, cteNames, list: t.text === 'FROM' }) - 1
    } else if (isWord(t, 'VALUES') && out.length === 0 && next?.text !== '(') {
      out.push(t, { kind: 'punct', text: '(' }, ...input.slice(i + 1), { kind: 'punct', text: ')' })
      break
    } else {
      out.push(t)
    }
  }
  return { tokens: out, forUpdate, readOnly }
}

function register(name: string, registers: Registers): Token {
  const value = registers[name]
  if (value === undefined) throw new SqlError(-104, '42601', [name, ''])
  return { kind: 'string', text: value }
}

interface TableContext {
  catalog: Catalog
  schema: string
  cteNames: Set<string>
  list: boolean
}

/** Rewrite the table reference(s) starting at `pos`; returns the next index. */
function tableList(input: Token[], pos: number, out: Token[], ctx: TableContext): number {
  for (;;) {
    pos = tableRef(input, pos, out, ctx)
    // Skip an alias: [AS] name.
    if (isWord(input[pos], 'AS')) out.push(input[pos++]!)
    const alias = input[pos]
    if (alias?.kind === 'quoted' || (alias?.kind === 'word' && !isReserved(alias.text)))
      out.push(input[pos++]!)
    if (!ctx.list || input[pos]?.text !== ',' || !identifier(input[pos + 1])) return pos
    out.push(input[pos++]!)
  }
}

function tableRef(input: Token[], pos: number, out: Token[], ctx: TableContext): number {
  const first = identifier(input[pos])!
  let schema = ctx.schema
  let name = first
  let next = pos + 1
  if (input[pos + 1]?.text === '.' && identifier(input[pos + 2])) {
    schema = first
    name = identifier(input[pos + 2])!
    next = pos + 3
  } else if (ctx.cteNames.has(first)) {
    out.push(input[pos]!)
    return next
  }
  if (!ctx.catalog.has(schema, name)) throw new SqlError(-204, '42704', [`${schema}.${name}`])
  out.push({ kind: 'quoted', text: `${schema}.${name}` })
  return next
}

const RESERVED = new Set([
  'WHERE',
  'GROUP',
  'ORDER',
  'HAVING',
  'FETCH',
  'FOR',
  'WITH',
  'UNION',
  'EXCEPT',
  'INTERSECT',
  'JOIN',
  'INNER',
  'LEFT',
  'RIGHT',
  'FULL',
  'CROSS',
  'ON',
  'SET',
  'VALUES',
  'SELECT',
  'OPTIMIZE',
  'LIMIT',
  'OFFSET',
  'QUERYNO',
  'SKIP',
  'USING',
  'NATURAL',
  'OUTER',
])
const isReserved = (w: string) => RESERVED.has(w)

function collectCteNames(input: Token[], names: Set<string>) {
  for (let i = 1; i < input.length; i++) {
    if (identifier(input[i]) && isWord(input[i + 1], 'AS') && input[i + 2]?.text === '(')
      names.add(input[i]!.text)
  }
}

function skipUpdateOf(input: Token[], pos: number): number {
  if (!isWord(input[pos], 'OF')) return pos
  pos++
  while (identifier(input[pos])) {
    pos++
    if (input[pos]?.text !== ',') break
    pos++
  }
  return pos
}

function skipIsolation(input: Token[], pos: number): number {
  // [USE AND KEEP EXCLUSIVE|UPDATE|SHARE LOCKS]
  if (isWord(input[pos], 'USE')) pos += 4
  return pos
}
