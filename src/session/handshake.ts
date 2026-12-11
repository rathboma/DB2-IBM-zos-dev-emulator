import { getCodec } from '../codec/ccsid'
import { EngineSession } from '../engine/special'
import { protocolError, rdbReply, svrcod, Svrcod } from '../reply/messages'
import { CP } from '../wire/codepoints.generated'
import { ddm, readUnsigned, u16, u8 } from '../wire/ddm'
import { reply } from './command'
import type { Command, Handler } from './command'
import type { Connection } from './connection'
import { clientFormat } from './parameters'

/** Highest manager levels granted (min with what the client asks). */
function managerMaxima(conn: Connection): Map<number, number> {
  return new Map([
    [CP.AGENT, 10],
    [CP.SQLAM, conn.config.sqlam],
    [CP.RDB, 8],
    [CP.SECMGR, 9],
    [CP.CMNTCPIP, 8],
    [CP.SYNCPTMGR, 7],
    [CP.RSYNCMGR, 5],
    [CP.XAMGR, 7],
  ])
}

/** EXCSAT: exchange server attributes and manager levels. */
function excsat(conn: Connection, cmd: Command) {
  const requested = cmd.params.get(CP.MGRLVLLS) ?? Buffer.alloc(0)
  const maxima = managerMaxima(conn)
  const levels: Buffer[] = []
  let unicode = false
  for (let i = 0; i + 4 <= requested.length; i += 4) {
    const manager = requested.readUInt16BE(i)
    const level = requested.readUInt16BE(i + 2)
    let granted = Math.min(level, maxima.get(manager) ?? 0)
    if (manager === CP.UNICODEMGR) {
      granted = conn.config.unicodeManager && level === 1208 ? 1208 : 0
      unicode = granted === 1208
    }
    if (manager === CP.CCSIDMGR) granted = 0
    if (manager === CP.SQLAM) conn.sqlam = Math.max(granted, 7)
    const pair = Buffer.alloc(4)
    pair.writeUInt16BE(manager)
    pair.writeUInt16BE(granted, 2)
    levels.push(pair)
  }
  const c = conn.ddm
  const out = ddm(
    CP.EXCSATRD,
    ddm(CP.EXTNAM, c.encode(conn.config.externalName)),
    ddm(CP.MGRLVLLS, ...levels),
    ddm(CP.SRVCLSNM, c.encode(conn.config.serverClass)),
    ddm(CP.SRVNAM, c.encode(conn.config.serverName)),
    ddm(CP.SRVRLSLV, c.encode(conn.config.productId)),
  )
  conn.exchanged = true
  // Later DDM strings follow the agreed CCSID; the EXCSATRD itself is still EBCDIC.
  if (unicode) conn.ddm = getCodec(1208)
  return [reply(out)]
}

/** ACCSEC: agree on a security mechanism. */
function accsec(conn: Connection, cmd: Command) {
  const wanted = readUnsigned(cmd.params.get(CP.SECMEC)) ?? 0
  const accepted = conn.config.securityMechanisms
  if (accepted.includes(wanted)) {
    conn.secmec = wanted
    return [reply(ddm(CP.ACCSECRD, u16(CP.SECMEC, wanted)))]
  }
  // Not supported: list what is, with SECCHKCD X'01' (mechanism not supported).
  const list = Buffer.alloc(accepted.length * 2)
  accepted.forEach((m, i) => list.writeUInt16BE(m, i * 2))
  return [reply(ddm(CP.ACCSECRD, ddm(CP.SECMEC, list), u8(CP.SECCHKCD, 0x01)))]
}

/** SECCHK: check the user id and password. */
function secchk(conn: Connection, cmd: Command) {
  const user = conn.ddm
    .decode(cmd.params.get(CP.USRID) ?? Buffer.alloc(0))
    .trim()
    .toUpperCase()
  const passwordBytes = cmd.params.get(CP.PASSWORD)
  const password = passwordBytes ? conn.ddm.decode(passwordBytes) : undefined
  const fail = (code: number) => {
    conn.secchkFailed = true
    return [reply(ddm(CP.SECCHKRM, svrcod(Svrcod.ERROR), u8(CP.SECCHKCD, code)))]
  }
  if (conn.secmec === undefined) return fail(0x0a)
  if (!user) return fail(0x12) // user id missing
  if (conn.secmec === 3 && password === undefined) return fail(0x10) // password missing
  const users = conn.config.users
  if (users) {
    const entry = Object.entries(users).find(([u]) => u.toUpperCase() === user)
    if (!entry) return fail(0x13) // user id invalid
    if (conn.secmec === 3 && entry[1] !== password) return fail(0x0f) // password invalid
  }
  conn.user = user
  conn.authenticated = true
  conn.secchkFailed = false
  return [reply(ddm(CP.SECCHKRM, svrcod(Svrcod.INFO), u8(CP.SECCHKCD, 0x00)))]
}

/** ACCRDB: open the location. Replies ACCRDBRM without a connect SQLCARD. */
function accrdb(conn: Connection, cmd: Command) {
  const cfg = conn.config
  if (!conn.authenticated || !conn.user) {
    // After a failed SECCHK the chained ACCRDB gets no reply; without any
    // SECCHK it is out of order.
    if (conn.secchkFailed) return []
    return [reply(protocolError(0x03))]
  }
  const name = conn.ddm.decode(cmd.params.get(CP.RDBNAM) ?? Buffer.alloc(0)).trim()
  if (name.toUpperCase() !== cfg.location)
    return [reply(rdbReply(CP.RDBNFNRM, Svrcod.ERROR, name, conn.ddm))]
  const typdefnam = conn.ddm.decode(cmd.params.get(CP.TYPDEFNAM) ?? Buffer.alloc(0)).trim()
  const ovr = new Map<number, number>()
  const typdefovr = cmd.params.get(CP.TYPDEFOVR)
  if (typdefovr) {
    for (const [cp, v] of paramMapSafe(typdefovr)) ovr.set(cp, readUnsigned(v) ?? 0)
  }
  conn.client = clientFormat(typdefnam, {
    sbcs: ovr.get(CP.CCSIDSBC),
    mixed: ovr.get(CP.CCSIDMBC),
    graphic: ovr.get(CP.CCSIDDBC),
  })
  conn.engine = new EngineSession(conn.id, conn.user, cfg.location)
  const ccsids = [u16(CP.CCSIDSBC, cfg.ebcdic.sbcs)]
  if (!(cfg.omitNoCcsid && cfg.ebcdic.graphic === 65534))
    ccsids.push(u16(CP.CCSIDDBC, cfg.ebcdic.graphic))
  if (!(cfg.omitNoCcsid && cfg.ebcdic.mixed === 65534))
    ccsids.push(u16(CP.CCSIDMBC, cfg.ebcdic.mixed))
  const parts = [
    svrcod(Svrcod.INFO),
    ddm(CP.PRDID, conn.ddm.encode(cfg.productId)),
    ddm(CP.TYPDEFNAM, conn.ddm.encode(cfg.typdefnam)),
    ddm(CP.TYPDEFOVR, ...ccsids),
  ]
  const crrtkn = cmd.params.get(CP.CRRTKN)
  parts.push(ddm(CP.CRRTKN, crrtkn ?? conn.ddm.encode(`EMU.${String(conn.id).padStart(8, '0')}`)))
  return [reply(ddm(CP.ACCRDBRM, ...parts))]
}

function paramMapSafe(data: Buffer): [number, Buffer][] {
  const out: [number, Buffer][] = []
  for (let i = 0; i + 4 <= data.length;) {
    const ll = data.readUInt16BE(i)
    if (ll < 4) break
    out.push([data.readUInt16BE(i + 2), data.subarray(i + 4, i + ll)])
    i += ll
  }
  return out
}

export const handshakeHandlers = new Map<number, Handler>([
  [CP.EXCSAT, excsat],
  [CP.ACCSEC, accsec],
  [CP.SECCHK, secchk],
  [CP.ACCRDB, accrdb],
])
