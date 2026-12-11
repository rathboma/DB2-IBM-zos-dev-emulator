import type { DateTimeFormat } from './codec/datetime'

/** Character CCSIDs of one encoding scheme: single-byte, mixed and graphic. */
export interface CcsidSet {
  sbcs: number
  mixed: number
  graphic: number
}

export interface EmulatorOptions {
  /** Interface to listen on. Default 127.0.0.1. */
  host?: string
  /** TCP port; 0 (the default) picks a free one. Real subsystems use 446. */
  port?: number
  /** Preset for the server identity and data formats. Default `zos`. */
  profile?: 'zos' | 'ibmi'
  /** Location (RDB) name, 1-16 characters. Clients must name it in ACCRDB. */
  location?: string
  /** PRDID / SRVRLSLV, `pppvvrrm`: `DSN13015` is Db2 13 for z/OS. */
  productId?: string
  /** SRVCLSNM in EXCSATRD. */
  serverClass?: string
  /** Highest SQLAM level granted; it also picks the SQLDARD layout. */
  sqlam?: number
  /** Grant UNICODEMGR 1208 (DDM strings in UTF-8). Off by default, as on z/OS. */
  unicodeManager?: boolean
  /** The server's TYPDEFNAM: QTDSQL370 means big-endian and HFP floats. */
  typdefnam?: 'QTDSQL370' | 'QTDSQL400' | 'QTDSQLASC'
  /** Subsystem CCSIDs for EBCDIC tables (ACCRDBRM TYPDEFOVR). */
  ebcdic?: Partial<CcsidSet>
  /** Leave CCSIDMBC/CCSIDDBC out of ACCRDBRM when they are 65534. */
  omitNoCcsid?: boolean
  /** Format of DATE values sent to clients. Default ISO. */
  dateFormat?: DateTimeFormat
  /** Format of TIME values sent to clients. Default ISO. */
  timeFormat?: DateTimeFormat
  /** Security mechanisms accepted, in order of preference. Default [3] (USRIDPWD). */
  securityMechanisms?: number[]
  /** User ids and passwords. Without it any user id and password are accepted. */
  users?: Record<string, string>
  /**
   * Packages that exist, as `COLLECTION.PACKAGE` with `*` wildcards. Others
   * fail with SQLCODE -805. Default: the CLI and JCC packages in NULLID.
   */
  packages?: string[]
  /** CURRENTDATA(YES): cursors without FOR READ ONLY get one row per fetch. */
  currentData?: boolean
  /**
   * KEEPDYNAMIC(YES): prepared statements survive COMMIT. Off by default, as
   * the NULLID packages are bound: COMMIT and ROLLBACK drop every prepared
   * statement except one with an open held cursor.
   */
  keepDynamic?: boolean
  /** Called with one line per request and reply, for debugging. */
  log?: (line: string) => void
}

export interface ServerConfig {
  host: string
  port: number
  profile: 'zos' | 'ibmi'
  location: string
  productId: string
  serverClass: string
  serverName: string
  externalName: string
  sqlam: number
  unicodeManager: boolean
  typdefnam: string
  ebcdic: CcsidSet
  unicode: CcsidSet
  omitNoCcsid: boolean
  dateFormat: DateTimeFormat
  timeFormat: DateTimeFormat
  securityMechanisms: number[]
  users: Record<string, string> | undefined
  packages: string[]
  currentData: boolean
  keepDynamic: boolean
  log: ((line: string) => void) | undefined
  /** REAL and DOUBLE go out as System/370 hexadecimal floating point. */
  hexFloat: boolean
}

const DEFAULT_PACKAGES = [
  'NULLID.SYSSH*',
  'NULLID.SYSSN*',
  'NULLID.SYSLH*',
  'NULLID.SYSLN*',
  'NULLID.SYSSTAT',
]

const PROFILES = {
  zos: {
    location: 'DSNLOC1',
    productId: 'DSN13015',
    serverClass: 'QDB2',
    serverName: 'DSN1',
    externalName: 'DSN1DIST',
    typdefnam: 'QTDSQL370',
    ebcdic: { sbcs: 37, mixed: 65534, graphic: 65534 },
  },
  ibmi: {
    location: 'EMULATOR',
    productId: 'QSQ07050',
    serverClass: 'QAS',
    serverName: 'EMULATOR',
    externalName: 'QRWTSRVR',
    typdefnam: 'QTDSQL400',
    ebcdic: { sbcs: 37, mixed: 65535, graphic: 65535 },
  },
} as const

export function resolveConfig(o: EmulatorOptions = {}): ServerConfig {
  const profile = o.profile ?? 'zos'
  const p = PROFILES[profile]
  const location = (o.location ?? p.location).toUpperCase()
  if (!/^[A-Z][A-Z0-9_]{0,15}$/.test(location))
    throw new RangeError(`bad location name ${location}`)
  const typdefnam = o.typdefnam ?? p.typdefnam
  return {
    host: o.host ?? '127.0.0.1',
    port: o.port ?? 0,
    profile,
    location,
    productId: o.productId ?? p.productId,
    serverClass: o.serverClass ?? p.serverClass,
    serverName: p.serverName,
    externalName: p.externalName,
    sqlam: o.sqlam ?? 10,
    unicodeManager: o.unicodeManager ?? false,
    typdefnam,
    ebcdic: { ...p.ebcdic, ...o.ebcdic },
    unicode: { sbcs: 367, mixed: 1208, graphic: 1200 },
    omitNoCcsid: o.omitNoCcsid ?? false,
    dateFormat: o.dateFormat ?? 'ISO',
    timeFormat: o.timeFormat ?? 'ISO',
    securityMechanisms: o.securityMechanisms ?? [3],
    users: o.users,
    packages: o.packages ?? DEFAULT_PACKAGES,
    currentData: o.currentData ?? false,
    keepDynamic: o.keepDynamic ?? false,
    log: o.log,
    hexFloat: typdefnam === 'QTDSQL370',
  }
}
