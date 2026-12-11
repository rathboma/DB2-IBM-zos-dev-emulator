/** An SQL error, reported to the client as an SQLCA. */
export class SqlError extends Error {
  constructor(
    readonly sqlcode: number,
    readonly sqlstate: string,
    readonly tokens: string[] = [],
    message?: string,
  ) {
    super(message ?? `SQLCODE ${sqlcode} SQLSTATE ${sqlstate} ${tokens.join(', ')}`)
    this.name = 'SqlError'
  }
}

const unquote = (s: string) => s.replace(/^"|"$/g, '').replace(/^main\./, '')

/** Translate an SQLite error into the SQLCODE Db2 for z/OS gives for it. */
export function fromSqlite(err: unknown): SqlError {
  if (err instanceof SqlError) return err
  const message = err instanceof Error ? err.message : String(err)
  let m = /no such table: (.+)/.exec(message)
  if (m) return new SqlError(-204, '42704', [unquote(m[1]!)])
  m = /no such column: (.+)/.exec(message)
  if (m) return new SqlError(-206, '42703', [m[1]!.toUpperCase()])
  m = /near "([^"]*)": syntax error/.exec(message)
  if (m) return new SqlError(-104, '42601', [m[1]!, ''])
  if (/incomplete input|syntax error/.test(message)) return new SqlError(-104, '42601', ['', ''])
  if (/UNIQUE constraint failed|PRIMARY KEY/.test(message))
    return new SqlError(-803, '23505', ['', ''])
  m = /NOT NULL constraint failed: (.+)/.exec(message)
  if (m) return new SqlError(-407, '23502', [m[1]!.split('.').pop() ?? ''])
  m = /table (.+) already exists/.exec(message)
  if (m) return new SqlError(-601, '42710', [unquote(m[1]!), 'TABLE'])
  if (/RangeError|invalid (date|time|timestamp)/i.test(message))
    return new SqlError(-180, '22007', [])
  return new SqlError(-901, '58004', [message.slice(0, 60)])
}
