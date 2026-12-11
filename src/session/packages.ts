import type { Codec } from '../codec/ccsid'
import { SqlError } from '../engine/sql-error'
import { ProtocolViolation } from '../wire/errors'

/** A package section named by PKGNAMCSN. */
export interface PackageRef {
  location: string
  collection: string
  packageId: string
  /** Consistency token bytes as hex. */
  token: string
  section: number
}

/**
 * Parse PKGNAMCSN. The fixed form has 18-byte RDBNAM, RDBCOLID and PKGID;
 * the SQLAM 7 extended form gives each name a 2-byte length. The token is
 * 8 raw bytes; the section number 2 bytes.
 */
export function parsePkgnamcsn(data: Buffer | undefined, codec: Codec): PackageRef {
  if (!data) throw new ProtocolViolation('command without PKGNAMCSN')
  if (data.length === 64) {
    const name = (at: number) => codec.decode(data.subarray(at, at + 18)).trim()
    return {
      location: name(0),
      collection: name(18),
      packageId: name(36),
      token: data.subarray(54, 62).toString('hex').toUpperCase(),
      section: data.readUInt16BE(62),
    }
  }
  let pos = 0
  const names: string[] = []
  for (let i = 0; i < 3; i++) {
    const len = data.readUInt16BE(pos)
    names.push(codec.decode(data.subarray(pos + 2, pos + 2 + len)).trim())
    pos += 2 + len
  }
  if (pos + 10 !== data.length) throw new ProtocolViolation('bad PKGNAMCSN length')
  return {
    location: names[0]!,
    collection: names[1]!,
    packageId: names[2]!,
    token: data
      .subarray(pos, pos + 8)
      .toString('hex')
      .toUpperCase(),
    section: data.readUInt16BE(pos + 8),
  }
}

const matcher = (pattern: string) =>
  new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`, 'i')

/** SQLCODE -805 unless the package is one the emulator was told is bound. */
export function checkBound(ref: PackageRef, bound: string[]) {
  const name = `${ref.collection}.${ref.packageId}`
  if (bound.some((p) => matcher(p).test(name))) return
  throw new SqlError(-805, '51002', [
    `${ref.location}.${ref.collection}.${ref.packageId}.X'${ref.token}'`,
    'DISTSERV',
    '02',
  ])
}

export const sectionKey = (ref: PackageRef) => `${ref.collection}.${ref.packageId}.${ref.section}`
