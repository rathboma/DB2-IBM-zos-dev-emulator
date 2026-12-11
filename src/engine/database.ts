import { DatabaseSync } from 'node:sqlite'
import type { StatementSync } from 'node:sqlite'
import { Catalog } from './catalog'
import type { TableDef } from './catalog'
import { createTable, dropTable } from './ddl'
import { describeColumns, describeParams } from './describe'
import type { ResultColumn } from './describe'
import { sqliteCasts } from './casts'
import { isWord, tokenize, untokenize } from './lexer'
import type { Token } from './lexer'
import { fromSqlite, SqlError } from './sql-error'
import { runSet } from './special'
import type { EngineSession } from './special'
import { translate } from './translate'
import type { Db2Type } from './types'
import { fromStored, toStored } from './values'

/** Rows of a query, or rows changed; `noRows` is SQLCODE +100 for UPDATE and DELETE. */
export interface RunResult {
  rows?: unknown[][]
  rowCount: number
  noRows?: boolean
}

export type StatementKind =
  'query' | 'dml' | 'ddl' | 'set' | 'commit' | 'rollback' | 'call' | 'noop'

/** A prepared statement: what it is, its result columns and parameter types. */
export interface Prepared {
  kind: StatementKind
  sql: string
  columns: ResultColumn[]
  params: Db2Type[]
  forUpdate: boolean
  readOnly: boolean
  /** Run it: rows for a query, else the number of rows changed. */
  run(session: EngineSession, values: unknown[]): RunResult
}

/**
 * The SQL engine behind the emulator: an in-memory SQLite database with a
 * Db2 for z/OS catalog layered on top. One instance is shared by every
 * connection; a connection that writes holds the database's transaction
 * until it commits or rolls back, and other writers get SQLCODE -911.
 */
export class Database {
  private readonly db = new DatabaseSync(':memory:')
  readonly catalog = new Catalog(this.db)
  private txOwner: number | undefined
  private catalogAtBegin: ReturnType<Catalog['snapshot']> | undefined

  constructor() {
    // Db2's casting functions to LOB types: the value is kept as it is. An
    // empty blob would come back from a function as NULL, so it becomes ''.
    const same = (v: unknown) => (v instanceof Uint8Array && v.length === 0 ? '' : v) as never
    for (const name of ['BLOB', 'CLOB', 'DBCLOB'])
      this.db.function(name, { deterministic: true, varargs: true }, same)
  }

  prepare(sql: string, session: EngineSession): Prepared {
    let tokens: Token[]
    try {
      tokens = tokenize(sql)
    } catch {
      throw new SqlError(-104, '42601', ["'", ''])
    }
    const head = tokens[0]
    if (!head) throw new SqlError(-104, '42601', ['', ''])
    const base = { sql, columns: [], params: [], forUpdate: false, readOnly: false }
    const word = head.text
    if (word === 'SELECT' || word === 'WITH' || word === 'VALUES' || head.text === '(')
      return this.prepareQuery(sql, tokens, session)
    if (word === 'INSERT' || word === 'UPDATE' || word === 'DELETE')
      return this.prepareDml(sql, tokens, session)
    if (word === 'CREATE' || word === 'DROP') {
      return { ...base, kind: 'ddl', run: (s) => this.write(s, () => this.ddl(tokens, s)) }
    }
    if (word === 'SET')
      return { ...base, kind: 'set', run: (s) => (runSet(tokens, s), { rowCount: 0 }) }
    if (word === 'COMMIT')
      return { ...base, kind: 'commit', run: (s) => (this.commit(s.id), { rowCount: 0 }) }
    if (word === 'ROLLBACK')
      return { ...base, kind: 'rollback', run: (s) => (this.rollback(s.id), { rowCount: 0 }) }
    if (word === 'LOCK' || word === 'DECLARE' || word === 'COMMENT' || word === 'LABEL') {
      return { ...base, kind: 'noop', run: () => ({ rowCount: 0 }) }
    }
    if (word === 'CALL')
      return {
        ...base,
        kind: 'call',
        params: callParams(tokens),
        run: (s, v) => this.call(tokens, s, v),
      }
    throw new SqlError(-104, '42601', [
      head.text,
      'SELECT INSERT UPDATE DELETE CREATE DROP SET CALL',
    ])
  }

  private prepareQuery(sql: string, tokens: Token[], session: EngineSession): Prepared {
    const t = translate(tokens, this.catalog, session.schema(), session.registers())
    const stmt = this.sqlite(untokenize(sqliteCasts(t.tokens)))
    const paramCount = tokens.filter((x) => x.kind === 'param').length
    const columns = describeColumns(stmt, t.tokens, this.catalog, paramCount)
    const params = describeParams(t.tokens, this.tablesIn(t.tokens))
    return {
      kind: 'query',
      sql,
      columns,
      params,
      forUpdate: t.forUpdate,
      readOnly: t.readOnly,
      run: (s, values) => {
        this.read(s)
        const bound = values.map((v, i) => toStored(params[i], v))
        try {
          const rows = stmt.all(...bound).map((r) => Object.values(r as object))
          return {
            rows: rows.map((r) => r.map((v, i) => fromStored(columns[i]!.type, v))),
            rowCount: rows.length,
          }
        } catch (err) {
          throw fromSqlite(err)
        }
      },
    }
  }

  private prepareDml(sql: string, tokens: Token[], session: EngineSession): Prepared {
    const t = translate(tokens, this.catalog, session.schema(), session.registers())
    const tables = this.tablesIn(t.tokens)
    if (tables.some((d) => d.system)) throw new SqlError(-151, '42808', [tables[0]!.name])
    const stmt = this.sqlite(untokenize(sqliteCasts(insertColumns(t.tokens, tables[0]))))
    const params = describeParams(t.tokens, tables)
    return {
      kind: 'dml',
      sql,
      columns: [],
      params,
      forUpdate: false,
      readOnly: false,
      run: (s, values) =>
        this.write(s, () => {
          const result = stmt.run(...values.map((v, i) => toStored(params[i], v)))
          if (Number(result.changes) === 0 && !isWord(tokens[0], 'INSERT')) {
            return { rowCount: 0, noRows: true }
          }
          return { rowCount: Number(result.changes) }
        }),
    }
  }

  private sqlite(sql: string): StatementSync {
    try {
      const stmt = this.db.prepare(sql)
      stmt.setReadBigInts(true)
      return stmt
    } catch (err) {
      throw fromSqlite(err)
    }
  }

  private tablesIn(tokens: Token[]): TableDef[] {
    return tokens.flatMap((t) =>
      t.kind === 'quoted' ? [this.catalog.bySqliteTable(t.text)].filter((d) => !!d) : [],
    )
  }

  private ddl(tokens: Token[], s: EngineSession): { rowCount: number } {
    if (isWord(tokens[0], 'CREATE') && isWord(tokens[1], 'TABLE')) {
      createTable(tokens, this.catalog, s.schema(), 'EBCDIC')
    } else if (isWord(tokens[0], 'DROP') && isWord(tokens[1], 'TABLE')) {
      dropTable(tokens, this.catalog, s.schema())
    } else {
      throw new SqlError(-104, '42601', [tokens[1]?.text ?? '', 'TABLE'])
    }
    return { rowCount: 0 }
  }

  private call(tokens: Token[], s: EngineSession, values: unknown[]) {
    const name = tokens
      .slice(1, 4)
      .map((t) => t.text)
      .join('')
    if (name === 'SYSPROC.WLM_SET_CLIENT_INFO') {
      s.setClientInfo(values.map((v) => (v === null || v === undefined ? undefined : String(v))))
      return { rowCount: 0 }
    }
    throw new SqlError(-440, '42884', [name, 'PROCEDURE'])
  }

  /**
   * Reads share the one SQLite handle, so while another connection has
   * uncommitted changes a read would see them. z/OS under CS without
   * currently committed data waits on the lock instead; answer as its
   * timeout does.
   */
  private read(s: EngineSession) {
    if (this.txOwner !== undefined && this.txOwner !== s.id)
      throw new SqlError(-911, '40001', ['00C9008E', '00000302'])
  }

  /** Run a change under the session's unit of work. */
  private write<T>(s: EngineSession, fn: () => T): T {
    if (this.txOwner !== undefined && this.txOwner !== s.id)
      throw new SqlError(-911, '40001', ['00C9008E', '00000302'])
    if (this.txOwner === undefined) {
      this.db.exec('BEGIN')
      this.txOwner = s.id
      this.catalogAtBegin = this.catalog.snapshot()
    }
    try {
      return fn()
    } catch (err) {
      throw fromSqlite(err)
    }
  }

  commit(id: number) {
    if (this.txOwner !== id || !this.db.isOpen) return
    this.db.exec('COMMIT')
    this.txOwner = undefined
  }

  rollback(id: number) {
    if (this.txOwner !== id || !this.db.isOpen) return
    this.db.exec('ROLLBACK')
    this.txOwner = undefined
    if (this.catalogAtBegin) this.catalog.restore(this.catalogAtBegin)
  }

  close() {
    if (this.db.isOpen) this.db.close()
  }
}

/** Add the column list SQLite needs when an INSERT leaves out generated columns. */
function insertColumns(tokens: Token[], table: TableDef | undefined): Token[] {
  if (!isWord(tokens[0], 'INSERT') || !table || tokens[3]?.text === '(') return tokens
  if (!table.columns.some((c) => c.generated)) return tokens
  const list: Token[] = [{ kind: 'punct', text: '(' }]
  table.columns
    .filter((c) => !c.generated)
    .forEach((c, i) =>
      list.push(...(i ? [{ kind: 'punct' as const, text: ',' }] : []), {
        kind: 'quoted',
        text: c.name,
      }),
    )
  list.push({ kind: 'punct', text: ')' })
  return [...tokens.slice(0, 3), ...list, ...tokens.slice(3)]
}

function callParams(tokens: Token[]): Db2Type[] {
  return tokens
    .filter((t) => t.kind === 'param')
    .map(() => ({
      name: 'VARCHAR',
      sqlType: 448,
      length: 255,
      precision: 0,
      scale: 0,
      nullable: true,
      charKind: 'mixed',
      scheme: 'UNICODE',
    }))
}
