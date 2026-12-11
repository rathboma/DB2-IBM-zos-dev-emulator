import { timestampLength, timestampTzLength } from '../codec/datetime'
import { isWord } from './lexer'
import type { Token } from './lexer'
import { SqlError } from './sql-error'
import { SqlType } from './types'
import type { CharKind, Db2Type, EncodingScheme } from './types'

/** Reads a data type at `pos` (CREATE TABLE column, CAST target). */
export function parseType(
  tokens: Token[],
  pos: number,
  scheme: EncodingScheme,
): { type: Db2Type; next: number } {
  const p = new TypeReader(tokens, pos)
  const word = p.word()
  const t = (
    name: string,
    sqlType: number,
    length: number,
    extra: Partial<Db2Type> = {},
  ): Db2Type => ({
    name,
    sqlType,
    length,
    precision: 0,
    scale: 0,
    nullable: true,
    scheme,
    ...extra,
  })
  let type: Db2Type
  switch (word) {
    case 'SMALLINT':
      type = t('SMALLINT', SqlType.SMALLINT, 2)
      break
    case 'INT':
    case 'INTEGER':
      type = t('INTEGER', SqlType.INTEGER, 4)
      break
    case 'BIGINT':
      type = t('BIGINT', SqlType.BIGINT, 8)
      break
    case 'DEC':
    case 'DECIMAL':
    case 'NUMERIC': {
      const [precision = 5, scale = 0] = p.args()
      if (precision < 1 || precision > 31 || scale > precision) throw invalid(word)
      // NUMERIC is packed on z/OS and zoned on IBM i: the wire layer decides.
      type = t(word === 'NUMERIC' ? 'NUMERIC' : 'DECIMAL', SqlType.DECIMAL, precision, {
        precision,
        scale,
      })
      break
    }
    case 'REAL':
      type = t('REAL', SqlType.FLOAT, 4)
      break
    case 'DOUBLE':
      p.optional('PRECISION')
      type = t('DOUBLE', SqlType.FLOAT, 8)
      break
    case 'FLOAT': {
      const [n = 53] = p.args()
      type = n <= 21 ? t('REAL', SqlType.FLOAT, 4) : t('DOUBLE', SqlType.FLOAT, 8)
      break
    }
    case 'CHAR':
    case 'CHARACTER':
    case 'VARCHAR':
    case 'GRAPHIC':
    case 'VARGRAPHIC':
    case 'BINARY':
    case 'VARBINARY':
      type = isWord(tokens[p.pos], 'LARGE')
        ? otherType(word, p, t, scheme)
        : stringType(word, p, t, scheme)
      break
    case 'DATE':
      type = t('DATE', SqlType.DATE, 10)
      break
    case 'TIME':
      type = t('TIME', SqlType.TIME, 8)
      break
    case 'TIMESTAMP':
      type = timestampType(p, t)
      break
    case 'DECFLOAT': {
      const [digits = 34] = p.args()
      if (digits !== 16 && digits !== 34) throw invalid(word)
      type = t('DECFLOAT', SqlType.DECFLOAT, digits === 16 ? 8 : 16, { precision: digits })
      break
    }
    case 'ROWID':
      type = t('ROWID', SqlType.ROWID, 40)
      break
    case 'BLOB':
    case 'CLOB':
    case 'DBCLOB':
      type = lobType(word, p, t, scheme)
      break
    default:
      type = otherType(word, p, t, scheme)
  }
  return { type, next: p.pos }
}

type Make = (name: string, sqlType: number, length: number, extra?: Partial<Db2Type>) => Db2Type

/** CHAR, VARCHAR, GRAPHIC, VARGRAPHIC, BINARY and VARBINARY. */
function stringType(word: string, p: TypeReader, t: Make, scheme: EncodingScheme): Db2Type {
  let type: Db2Type
  switch (word) {
    case 'CHAR':
    case 'CHARACTER':
    case 'VARCHAR': {
      const varying = word === 'VARCHAR' || p.optional('VARYING')
      const [n = varying ? -1 : 1] = p.args()
      if (n < 1 || n > (varying ? 32704 : 255)) throw invalid(word)
      const kind = p.subtype(scheme)
      type = varying
        ? t('VARCHAR', SqlType.VARCHAR, n, { charKind: kind })
        : t('CHAR', SqlType.CHAR, n, { charKind: kind })
      return type
    }
    case 'GRAPHIC':
    case 'VARGRAPHIC': {
      const [n = word === 'GRAPHIC' ? 1 : -1] = p.args()
      if (n < 1 || n > 16352) throw invalid(word)
      type = t(word, word === 'GRAPHIC' ? SqlType.GRAPHIC : SqlType.VARGRAPHIC, n, {
        charKind: 'graphic',
      })
      p.ccsidClause()
      return type
    }
    case 'BINARY':
    case 'VARBINARY': {
      const varying = word === 'VARBINARY' || p.optional('VARYING')
      const [n = varying ? -1 : 1] = p.args()
      if (n < 1 || n > (varying ? 32704 : 255)) throw invalid(word)
      type = varying ? t('VARBINARY', SqlType.VARBINARY, n) : t('BINARY', SqlType.BINARY, n)
      return type
    }
    default:
      throw unsupported(word)
  }
}

/** TIMESTAMP(p) [WITH TIME ZONE | WITHOUT TIME ZONE]. */
function timestampType(p: TypeReader, t: Make): Db2Type {
  const [scale = 6] = p.args()
  if (scale > 12) throw invalid('TIMESTAMP')
  if (p.optional('WITH')) {
    if (!p.optional('TIME') || !p.optional('ZONE')) throw invalid('WITH')
    return t('TIMESTAMP WITH TIME ZONE', SqlType.TIMESTAMP_TZ, timestampTzLength(scale), { scale })
  }
  if (p.optional('WITHOUT') && !(p.optional('TIME') && p.optional('ZONE'))) throw invalid('WITHOUT')
  return t('TIMESTAMP', SqlType.TIMESTAMP, timestampLength(scale), { scale })
}

/**
 * Less common spellings and types: the SQL standard's long names, the
 * IBM i national character types (Unicode GRAPHIC), LONG VARCHAR (which
 * Db2 for z/OS turns into VARCHAR), XML and BOOLEAN (IBM i 7.5).
 */
function otherType(word: string | undefined, p: TypeReader, t: Make, scheme: EncodingScheme) {
  const largeObject = () => p.optionalPair('LARGE', 'OBJECT')
  switch (word) {
    case 'CHARACTER':
    case 'CHAR':
      if (largeObject()) return lobType('CLOB', p, t, scheme)
      break
    case 'BINARY':
      if (largeObject()) return lobType('BLOB', p, t, scheme)
      break
    case 'NCHAR':
    case 'NVARCHAR':
    case 'NATIONAL': {
      let varying = word === 'NVARCHAR'
      if (word === 'NATIONAL' && !p.optional('CHARACTER') && !p.optional('CHAR')) break
      varying ||= p.optional('VARYING')
      const unicode = { scheme: 'UNICODE' as const }
      if (largeObject()) return { ...lobType('DBCLOB', p, t, scheme), ...unicode }
      const type = stringType(varying ? 'VARGRAPHIC' : 'GRAPHIC', p, t, scheme)
      return { ...type, ...unicode }
    }
    case 'NCLOB':
      return { ...lobType('DBCLOB', p, t, scheme), scheme: 'UNICODE' as const }
    case 'LONG':
      if (p.optional('VARCHAR')) {
        const kind = p.subtype(scheme)
        return t('VARCHAR', SqlType.VARCHAR, 32704, { charKind: kind })
      }
      if (p.optional('VARGRAPHIC')) {
        p.ccsidClause()
        return t('VARGRAPHIC', SqlType.VARGRAPHIC, 16352, { charKind: 'graphic' })
      }
      break
    case 'XML':
      // Always UTF-8 on the wire (XMLSEE with CCSIDXML 1208, dsnudk10).
      return { ...t('XML', SqlType.XML, 0, { charKind: 'mixed' }), scheme: 'UNICODE' as const }
    case 'BOOLEAN':
      return t('BOOLEAN', SqlType.BOOLEAN, 1)
  }
  throw unsupported(word ?? 'end of statement')
}

/** Largest LOB: 2 GB - 1 bytes (characters for DBCLOB: 1 G - 1). */
const MAX_LOB = 2147483647

/** BLOB(n), CLOB(n) and DBCLOB(n), with K, M or G after n; default 1M. */
function lobType(word: string, p: TypeReader, t: Make, scheme: EncodingScheme): Db2Type {
  const max = word === 'DBCLOB' ? MAX_LOB >> 1 : MAX_LOB
  // 2G (1G for DBCLOB) is allowed and means the largest size.
  let [n = 1024 * 1024] = p.args()
  if (n === max + 1) n = max
  if (n < 1 || n > max) throw invalid(word)
  if (word === 'BLOB') return t('BLOB', SqlType.BLOB, n)
  if (word === 'DBCLOB') {
    p.ccsidClause()
    return t('DBCLOB', SqlType.DBCLOB, n, { charKind: 'graphic' })
  }
  const kind = p.subtype(scheme)
  if (kind === 'bit') throw invalid('BIT')
  return t('CLOB', SqlType.CLOB, n, { charKind: kind })
}

const invalid = (word: string | undefined) => new SqlError(-604, '42611', [word ?? ''])
/** The emulator does not model this type yet (see README). */
const unsupported = (word: string) =>
  new SqlError(-104, '42601', [word, 'emulator: type not supported'])

class TypeReader {
  constructor(
    private readonly tokens: Token[],
    public pos: number,
  ) {}

  word(): string | undefined {
    const t = this.tokens[this.pos]
    if (t?.kind !== 'word') return undefined
    this.pos++
    return t.text
  }

  /** Two words in a row, or neither is taken. */
  optionalPair(first: string, second: string): boolean {
    if (!isWord(this.tokens[this.pos], first) || !isWord(this.tokens[this.pos + 1], second))
      return false
    this.pos += 2
    return true
  }

  optional(word: string): boolean {
    if (!isWord(this.tokens[this.pos], word)) return false
    this.pos++
    return true
  }

  /** `(n)` or `(n, m)`: the numbers, or none. */
  args(): number[] {
    if (this.tokens[this.pos]?.text !== '(') return []
    const out: number[] = []
    this.pos++
    while (this.tokens[this.pos] && this.tokens[this.pos]!.text !== ')') {
      const t = this.tokens[this.pos]!
      if (t.kind === 'number') out.push(Number(t.text))
      else if (isWord(t, 'K', 'M', 'G') && this.tokens[this.pos - 1]?.kind === 'number')
        out.push(out.pop()! * 1024 ** (t.text === 'K' ? 1 : t.text === 'M' ? 2 : 3))
      else if (t.text !== ',' && !isWord(t, 'BYTE', 'BYTES', 'CODEUNITS32', 'OCTETS'))
        throw invalid(t.text)
      this.pos++
    }
    this.pos++
    return out
  }

  /** FOR BIT|SBCS|MIXED DATA and CCSID n after a character type. */
  subtype(scheme: EncodingScheme): CharKind {
    let kind: CharKind = scheme === 'UNICODE' ? 'mixed' : 'sbcs'
    if (this.optional('FOR')) {
      const w = this.word()
      if (w === 'BIT') kind = 'bit'
      else if (w === 'SBCS') kind = 'sbcs'
      else if (w === 'MIXED') kind = 'mixed'
      else throw invalid(w)
      if (!this.optional('DATA')) throw invalid('FOR')
    }
    this.ccsidClause()
    return kind
  }

  ccsidClause() {
    if (this.optional('CCSID')) this.pos++
  }
}
