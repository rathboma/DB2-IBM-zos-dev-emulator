import { identifier, isWord } from './lexer'
import type { Token } from './lexer'

/** Client information registers, as SET CLIENT and WLM_SET_CLIENT_INFO set them. */
export const CLIENT_REGISTERS = [
  'CLIENT_USERID',
  'CLIENT_WRKSTNNAME',
  'CLIENT_APPLNAME',
  'CLIENT_ACCTNG',
] as const

/** The per-connection state the SQL engine reads and changes. */
export class EngineSession {
  readonly special: Record<string, string>

  constructor(
    readonly id: number,
    readonly user: string,
    readonly location: string,
  ) {
    this.special = {
      SQLID: user,
      SCHEMA: user,
      PACKAGESET: '',
      DEGREE: '1',
      MEMBER: '',
      CLIENT_USERID: '',
      CLIENT_WRKSTNNAME: '',
      CLIENT_APPLNAME: '',
      CLIENT_ACCTNG: '',
    }
  }

  schema(): string {
    return this.special.SCHEMA!
  }

  /** Register values for CURRENT ..., computed now. */
  registers(): Record<string, string> {
    const now = new Date()
    const iso = now.toISOString()
    const micros = String(now.getUTCMilliseconds() * 1000).padStart(6, '0')
    return {
      ...this.special,
      USER: this.user,
      SERVER: this.location,
      DATE: iso.slice(0, 10),
      TIME: iso.slice(11, 19).replace(/:/g, '.'),
      TIMESTAMP: `${iso.slice(0, 10)}-${iso.slice(11, 19).replace(/:/g, '.')}.${micros}`,
    }
  }

  /** SYSPROC.WLM_SET_CLIENT_INFO: undefined leaves a value as it is. */
  setClientInfo(values: (string | undefined)[]) {
    CLIENT_REGISTERS.forEach((name, i) => {
      const v = values[i]
      if (v !== undefined) this.special[name] = v
    })
  }
}

/**
 * SET statements: SET CLIENT USERID|WRKSTNNAME|APPLNAME|ACCTNG 'x' (what IBM
 * drivers send to z/OS in EXCSQLSET), SET CURRENT SQLID|SCHEMA|PACKAGESET,
 * SET SCHEMA. Other SET statements (isolation, degree, ...) are accepted and
 * ignored.
 */
export function runSet(tokens: Token[], s: EngineSession) {
  let i = 1
  if (isWord(tokens[i], 'CLIENT')) {
    const which = tokens[i + 1]?.text
    const value = literal(tokens.slice(i + 2))
    if (
      which === 'USERID' ||
      which === 'WRKSTNNAME' ||
      which === 'APPLNAME' ||
      which === 'ACCTNG'
    ) {
      s.special[`CLIENT_${which}`] = value
    }
    return
  }
  if (isWord(tokens[i], 'CURRENT')) i++
  const register = tokens[i]?.text
  const value = literal(
    tokens.slice(isWord(tokens[i + 1], '=') || tokens[i + 1]?.text === '=' ? i + 2 : i + 1),
  )
  if (register === 'SQLID') s.special.SQLID = value
  else if (register === 'SCHEMA' || register === 'SQLSCHEMA') s.special.SCHEMA = value
  else if (register === 'PACKAGESET') s.special.PACKAGESET = value
}

/** The value of a SET: a string literal (and X'..' pieces joined), or a name. */
function literal(tokens: Token[]): string {
  let out = ''
  for (const t of tokens) {
    if (t.kind === 'string') out += t.text
    else if (t.kind === 'hex') out += Buffer.from(t.text, 'hex').toString('latin1')
    else if (out === '' && identifier(t)) return t.text
  }
  return out
}
