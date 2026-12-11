import { parseArgs } from 'node:util'
import type { DateTimeFormat } from './codec/datetime'
import type { EmulatorOptions } from './config'

/**
 * Command-line flags. Each one can also be set with an environment variable,
 * DB2EMU_ and the flag name in upper case with `_` for `-` (for example
 * DB2EMU_DATE_FORMAT=USA), which is how the Docker image is configured. A
 * flag wins over its variable; `--no-verbose` and the like turn a boolean off.
 */
const FLAGS = {
  host: { type: 'string', help: 'interface to listen on (default 127.0.0.1)' },
  port: { type: 'string', help: 'TCP port (default 50446)' },
  profile: { type: 'string', help: 'zos or ibmi (default zos)' },
  location: { type: 'string', help: 'location name (default DSNLOC1, ibmi: EMULATOR)' },
  'product-id': { type: 'string', help: 'PRDID, e.g. DSN12015 (default DSN13015, ibmi: QSQ07050)' },
  sqlam: { type: 'string', help: 'highest SQLAM level granted, 7-10 (default 10)' },
  'date-format': { type: 'string', help: 'ISO, USA, EUR or JIS (default ISO)' },
  'time-format': { type: 'string', help: 'ISO, USA, EUR or JIS (default ISO)' },
  users: { type: 'string', help: 'USER:password,... (default: any user and password)' },
  packages: { type: 'string', help: 'bound packages, COLL.PKG globs, comma separated' },
  'unicode-manager': { type: 'boolean', help: 'grant UNICODEMGR 1208' },
  'current-data': { type: 'boolean', help: 'CURRENTDATA(YES)' },
  'keep-dynamic': { type: 'boolean', help: 'KEEPDYNAMIC(YES)' },
  verbose: { type: 'boolean', help: 'log every request and reply' },
  help: { type: 'boolean', help: 'show this help' },
} as const

type Flag = keyof typeof FLAGS

export interface CliOptions {
  options: EmulatorOptions
  verbose: boolean
  help: boolean
}

const FORMATS = ['ISO', 'USA', 'EUR', 'JIS']

export function envName(flag: string): string {
  return `DB2EMU_${flag.toUpperCase().replace(/-/g, '_')}`
}

export function cliHelp(): string {
  const rows = Object.entries(FLAGS).map(
    ([name, f]) => `  --${name.padEnd(16)} ${f.help}\n  ${''.padEnd(18)} env ${envName(name)}`,
  )
  return `Usage: db2-zos-emulator [options]\n\n${rows.join('\n')}\n`
}

/** Read the flags in `argv`, falling back to DB2EMU_* variables in `env`. */
export function parseCliOptions(argv: string[], env: NodeJS.ProcessEnv): CliOptions {
  const { values } = parseArgs({
    args: argv,
    options: Object.fromEntries(Object.entries(FLAGS).map(([k, f]) => [k, { type: f.type }])),
    strict: true,
    allowNegative: true,
  })
  const str = (flag: Flag): string | undefined => {
    const v = values[flag] ?? env[envName(flag)]
    return typeof v === 'string' && v !== '' ? v : undefined
  }
  const bool = (flag: Flag): boolean => {
    const v = values[flag] ?? env[envName(flag)]
    return v === true || (typeof v === 'string' && /^(1|true|yes|on)$/i.test(v))
  }
  const options: EmulatorOptions = {
    host: str('host') ?? '127.0.0.1',
    port: int('port', str('port') ?? '50446', 0, 65535),
    profile: oneOf('profile', str('profile') ?? 'zos', ['zos', 'ibmi']) as 'zos' | 'ibmi',
    location: str('location'),
    productId: str('product-id'),
    sqlam: optional(str('sqlam'), (v) => int('sqlam', v, 7, 10)),
    dateFormat: optional(str('date-format'), (v) => format('date-format', v)),
    timeFormat: optional(str('time-format'), (v) => format('time-format', v)),
    users: optional(str('users'), parseUsers),
    packages: optional(str('packages'), list),
    unicodeManager: bool('unicode-manager'),
    currentData: bool('current-data'),
    keepDynamic: bool('keep-dynamic'),
  }
  // --help is a flag only: a stray DB2EMU_HELP must not stop a container starting.
  return { options, verbose: bool('verbose'), help: values.help === true }
}

function optional<T>(v: string | undefined, f: (v: string) => T): T | undefined {
  return v === undefined ? undefined : f(v)
}

function int(flag: string, v: string, min: number, max: number): number {
  const n = Number(v)
  if (!/^\d+$/.test(v) || n < min || n > max)
    throw new RangeError(`--${flag} must be a whole number from ${min} to ${max}, not ${v}`)
  return n
}

function oneOf(flag: string, v: string, allowed: string[]): string {
  const lower = v.toLowerCase()
  if (!allowed.includes(lower))
    throw new RangeError(`--${flag} must be one of ${allowed.join(', ')}, not ${v}`)
  return lower
}

function format(flag: string, v: string): DateTimeFormat {
  return oneOf(
    flag,
    v.toUpperCase(),
    FORMATS.map((f) => f.toLowerCase()),
  ).toUpperCase() as DateTimeFormat
}

function list(v: string): string[] {
  return v
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
}

/** `USER:password,OTHER:secret` → { USER: 'password', OTHER: 'secret' }. */
export function parseUsers(v: string): Record<string, string> {
  const users: Record<string, string> = {}
  for (const entry of list(v)) {
    const colon = entry.indexOf(':')
    if (colon <= 0) throw new RangeError(`--users entries look like USER:password, not ${entry}`)
    users[entry.slice(0, colon).toUpperCase()] = entry.slice(colon + 1)
  }
  return users
}
