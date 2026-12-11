/** Encoding scheme of a table (CREATE TABLE ... CCSID EBCDIC|UNICODE). */
export type EncodingScheme = 'EBCDIC' | 'UNICODE'

/** What kind of character data a column holds, which picks its CCSID. */
export type CharKind = 'sbcs' | 'mixed' | 'graphic' | 'bit'

/** A Db2 column or result type. */
export interface Db2Type {
  /** Type name as Db2 for z/OS spells it, e.g. `VARCHAR`, `DECIMAL`. */
  name: string
  /** SQLTYPE without the nullable bit. */
  sqlType: number
  /** Bytes; characters for graphic types; digits for DECIMAL. */
  length: number
  precision: number
  scale: number
  nullable: boolean
  /** Character data only. */
  charKind?: CharKind
  /** Encoding scheme of the column's table (or of a literal: EBCDIC). */
  scheme: EncodingScheme
}

export const SqlType = {
  DATE: 384,
  TIME: 388,
  TIMESTAMP: 392,
  BLOB: 404,
  CLOB: 408,
  DBCLOB: 412,
  VARCHAR: 448,
  CHAR: 452,
  LONGVARCHAR: 456,
  VARGRAPHIC: 464,
  GRAPHIC: 468,
  FLOAT: 480,
  DECIMAL: 484,
  BIGINT: 492,
  INTEGER: 496,
  SMALLINT: 500,
  ROWID: 904,
  VARBINARY: 908,
  BINARY: 912,
  XML: 988,
  DECFLOAT: 996,
  BOOLEAN: 2436,
  TIMESTAMP_TZ: 2448,
} as const

/** SYSIBM.SYSCOLUMNS.COLTYPE as Db2 for z/OS spells it. */
export function coltype(t: Db2Type): string {
  const names: Record<string, string> = {
    TIMESTAMP: 'TIMESTMP',
    'TIMESTAMP WITH TIME ZONE': 'TIMESTZ',
    VARGRAPHIC: 'VARG',
    VARBINARY: 'VARBIN',
    DOUBLE: 'FLOAT',
    NUMERIC: 'DECIMAL',
    REAL: 'FLOAT',
  }
  return names[t.name] ?? t.name.slice(0, 8)
}

/** SQLite storage class for a Db2 type. */
export function storageClass(t: Db2Type): 'INTEGER' | 'REAL' | 'TEXT' | 'BLOB' {
  switch (t.sqlType) {
    case SqlType.SMALLINT:
    case SqlType.INTEGER:
    case SqlType.BIGINT:
    case SqlType.BOOLEAN:
      return 'INTEGER'
    case SqlType.FLOAT:
      return 'REAL'
    case SqlType.BINARY:
    case SqlType.VARBINARY:
    case SqlType.ROWID:
    case SqlType.BLOB:
      return 'BLOB'
    default:
      return t.charKind === 'bit' ? 'BLOB' : 'TEXT'
  }
}

const base = (name: string, sqlType: number, length: number, scheme: EncodingScheme): Db2Type => ({
  name,
  sqlType,
  length,
  precision: 0,
  scale: 0,
  nullable: true,
  scheme,
})

/** The type of a computed result value, from the JS value SQLite returned. */
export function typeOfValue(v: unknown, length: number): Db2Type {
  if (typeof v === 'bigint') {
    return v >= -2147483648n && v <= 2147483647n
      ? base('INTEGER', SqlType.INTEGER, 4, 'EBCDIC')
      : base('BIGINT', SqlType.BIGINT, 8, 'EBCDIC')
  }
  if (typeof v === 'number') {
    return Number.isInteger(v) && Math.abs(v) < 2 ** 31
      ? base('INTEGER', SqlType.INTEGER, 4, 'EBCDIC')
      : base('DOUBLE', SqlType.FLOAT, 8, 'EBCDIC')
  }
  if (v instanceof Uint8Array)
    return base('VARBINARY', SqlType.VARBINARY, Math.max(length, 1), 'EBCDIC')
  return { ...base('VARCHAR', SqlType.VARCHAR, Math.max(length, 1), 'EBCDIC'), charKind: 'sbcs' }
}
