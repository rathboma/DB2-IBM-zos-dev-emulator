import type { StatementSync } from 'node:sqlite'
import { identifier, isWord } from './lexer'
import type { Token } from './lexer'
import type { Catalog, TableDef } from './catalog'
import { matching, splitTopLevel } from './ddl'
import { parseType } from './type-parser'
import { SqlType, typeOfValue } from './types'
import type { Db2Type } from './types'

/** A described result column. */
export interface ResultColumn {
  name: string
  type: Db2Type
  /** Base table and column, when the column comes straight from one. */
  schema?: string
  table?: string
  baseColumn?: string
  /** True when Db2 would generate the name (an expression without AS). */
  unnamed: boolean
}

/** Untyped parameter markers are described as VARCHAR. */
export const UNTYPED: Db2Type = {
  name: 'VARCHAR',
  sqlType: SqlType.VARCHAR,
  length: 32704,
  precision: 0,
  scale: 0,
  nullable: true,
  charKind: 'mixed',
  scheme: 'UNICODE',
}

/**
 * Describe a query's columns. Columns that come from a table get the table's
 * Db2 types. Expressions get a type from a top-level CAST, a decimal literal,
 * or the values of a trial run (when the query has no parameters).
 */
export function describeColumns(
  stmt: StatementSync,
  tokens: Token[],
  catalog: Catalog,
  params: number,
): ResultColumn[] {
  const selectList = selectItems(tokens)
  const columns = stmt.columns()
  let sample: unknown[][] | undefined
  return columns.map((c, i) => {
    const def = c.table ? catalog.bySqliteTable(c.table) : undefined
    const base = def && c.column ? def.columns.find((d) => d.name === c.column) : undefined
    const item = selectList?.[i]
    const unnamed = item
      ? !hasAlias(item) && !(item.length === 1 && identifier(item[0])) && !isColumnRef(item)
      : false
    const name = unnamed ? String(i + 1) : c.name
    if (base && def) {
      return {
        name,
        type: { ...base.type },
        schema: def.schema,
        table: def.name,
        baseColumn: base.name,
        unnamed,
      }
    }
    const fromSql = item ? expressionType(item) : undefined
    if (fromSql) return { name, type: fromSql, unnamed }
    if (params === 0) {
      sample ??= stmt.all().map((r) => Object.values(r as object))
      return { name, type: sampleType(sample, i), unnamed }
    }
    return { name, type: { ...UNTYPED, length: 255 }, unnamed }
  })
}

function sampleType(rows: unknown[][], i: number): Db2Type {
  const values = rows.map((r) => r[i]).filter((v) => v !== null && v !== undefined)
  const longest = values.reduce<number>(
    (n, v) => Math.max(n, typeof v === 'string' || v instanceof Uint8Array ? v.length : 0),
    1,
  )
  return typeOfValue(values[0] ?? '', longest)
}

/** The items of the outermost SELECT list, or undefined. */
function selectItems(tokens: Token[]): Token[][] | undefined {
  const start = tokens.findIndex((t) => isWord(t, 'SELECT'))
  if (start < 0) return undefined
  let depth = 0
  let end = tokens.length
  for (let i = start + 1; i < tokens.length; i++) {
    const t = tokens[i]!
    if (t.text === '(' && t.kind === 'punct') depth++
    if (t.text === ')' && t.kind === 'punct') depth--
    if (depth === 0 && isWord(t, 'FROM', 'LIMIT')) {
      end = i
      break
    }
  }
  const first = isWord(tokens[start + 1], 'DISTINCT', 'ALL') ? start + 2 : start + 1
  const items = splitTopLevel(tokens, first, end)
  // `*` and `T.*` stand for several columns, so items no longer line up with columns.
  return items.some((i) => i.at(-1)?.text === '*') ? undefined : items
}

const hasAlias = (item: Token[]) =>
  item.length >= 2 &&
  (isWord(item.at(-2), 'AS') ||
    (item.length === 2 && identifier(item[1]) !== undefined && item[0]!.kind !== 'punct'))
const isColumnRef = (item: Token[]) =>
  item.length === 3 && item[1]!.text === '.' && identifier(item[2]) !== undefined

/** Type of `CAST(x AS type)` or a decimal literal; undefined otherwise. */
function expressionType(item: Token[]): Db2Type | undefined {
  const expr = isWord(item.at(-2), 'AS') ? item.slice(0, -2) : item
  if (isWord(expr[0], 'CAST') && expr[1]?.text === '(' && matching(expr, 1) === expr.length - 1) {
    const as = expr.findLastIndex((t) => isWord(t, 'AS'))
    try {
      return parseType(expr, as + 1, 'EBCDIC').type
    } catch {
      return undefined
    }
  }
  if (expr.length === 1 && expr[0]!.kind === 'number' && /^\d*\.\d*$/.test(expr[0]!.text)) {
    const [whole = '', fraction = ''] = expr[0]!.text.split('.')
    const scale = fraction.length
    const precision = Math.max(whole.replace(/^0+/, '').length + scale, 1)
    return {
      name: 'DECIMAL',
      sqlType: SqlType.DECIMAL,
      length: precision,
      precision,
      scale,
      nullable: false,
      scheme: 'EBCDIC',
    }
  }
  if (expr.length === 1 && expr[0]!.kind === 'string') {
    const n = Math.max(expr[0]!.text.length, 1)
    return {
      name: 'CHAR',
      sqlType: SqlType.CHAR,
      length: n,
      precision: 0,
      scale: 0,
      nullable: false,
      charKind: 'sbcs',
      scheme: 'EBCDIC',
    }
  }
  return undefined
}

/** Types of the parameter markers, where the statement makes them clear. */
export function describeParams(tokens: Token[], tables: TableDef[]): Db2Type[] {
  const types: Db2Type[] = []
  const insertTypes = insertParamTypes(tokens, tables[0])
  let index = 0
  tokens.forEach((t, k) => {
    if (t.kind !== 'param') return
    const type = insertTypes?.get(k) ?? comparedColumn(tokens, k, tables)
    types[index++] = type ? { ...type, nullable: true } : UNTYPED
  })
  return types
}

/** INSERT INTO t [(cols)] VALUES (...): marker index -> column type. */
function insertParamTypes(
  tokens: Token[],
  table: TableDef | undefined,
): Map<number, Db2Type> | undefined {
  if (!isWord(tokens[0], 'INSERT') || !table) return undefined
  let pos = 3
  let names = table.columns.filter((c) => !c.generated).map((c) => c.name)
  if (tokens[pos]?.text === '(') {
    const close = matching(tokens, pos)
    names = tokens
      .slice(pos + 1, close)
      .filter((t) => t.text !== ',')
      .map((t) => t.text)
    pos = close + 1
  }
  const map = new Map<number, Db2Type>()
  for (let i = pos; i < tokens.length; i++) {
    if (tokens[i]!.text !== '(') continue
    const close = matching(tokens, i)
    let column = 0
    let depth = 0
    for (let k = i + 1; k < close; k++) {
      const t = tokens[k]!
      if (t.text === '(' && t.kind === 'punct') depth++
      if (t.text === ')' && t.kind === 'punct') depth--
      if (depth === 0 && t.text === ',') column++
      const type = table.columns.find((c) => c.name === names[column])?.type
      if (t.kind === 'param' && type) map.set(k, type)
    }
    i = close
  }
  return map
}

const COMPARE = new Set(['=', '<', '>', '<=', '>=', '<>', '!=', '¬='])

function comparedColumn(tokens: Token[], k: number, tables: TableDef[]): Db2Type | undefined {
  const find = (name: string | undefined) =>
    name ? tables.flatMap((t) => t.columns).find((c) => c.name === name)?.type : undefined
  const before = tokens[k - 1]
  if (before && COMPARE.has(before.text)) return find(identifier(tokens[k - 2]))
  if (isWord(before, 'LIKE')) return find(identifier(tokens[k - 2]))
  const after = tokens[k + 1]
  if (after && COMPARE.has(after.text))
    return find(
      identifier(tokens[k + 2]) && tokens[k + 3]?.text === '.'
        ? identifier(tokens[k + 4])
        : identifier(tokens[k + 2]),
    )
  return undefined
}
