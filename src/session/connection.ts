import type { Socket } from 'node:net'
import type { Codec } from '../codec/ccsid'
import { DDM_DEFAULT_CCSID, getCodec } from '../codec/ccsid'
import type { ServerConfig } from '../config'
import type { Database } from '../engine/database'
import type { EngineSession } from '../engine/special'
import { commandNotSupported, protocolError, syntaxError } from '../reply/messages'
import { cpName } from '../wire/codepoints.generated'
import { paramMap, readObjects } from '../wire/ddm'
import { DssReader, DssType, writeDssChain } from '../wire/dss'
import type { Dss, OutDss } from '../wire/dss'
import { ProtocolViolation } from '../wire/errors'
import { reply } from './command'
import type { Command, Handler, ReplyItem, SectionState } from './command'
import { handshakeHandlers } from './handshake'
import type { ClientFormat } from './parameters'
import type { OpenQuery } from './queries'
import { sqlHandlers } from './sql-commands'

const handlers = new Map<number, Handler>([...handshakeHandlers, ...sqlHandlers])

/** Most DSSs one request chain may hold. */
const MAX_CHAIN = 10_000
/** One client connection: DSS framing, the DRDA state machine and per-connection SQL state. */
export class Connection {
  private readonly reader = new DssReader()
  private pending: Dss[] = []
  /** EXCSAT done, security mechanism agreed, user checked, RDB accessed. */
  exchanged = false
  /** SQLAM level agreed in EXCSAT; picks the SQLDARD layout. */
  sqlam = 7
  secmec: number | undefined
  user: string | undefined
  authenticated = false
  /** The last SECCHK failed: its chained ACCRDB gets no reply of its own. */
  secchkFailed = false
  engine: EngineSession | undefined
  client: ClientFormat | undefined
  /** CCSID of DDM character parameters: 500 until UNICODEMGR 1208 is agreed. */
  ddm: Codec = getCodec(DDM_DEFAULT_CCSID)
  readonly sections = new Map<string, SectionState>()
  readonly queries = new Map<bigint, OpenQuery>()
  nextQueryId = 1n
  /** RDBUPDRM was sent in this unit of work. */
  updated = false

  constructor(
    private readonly socket: Socket,
    readonly config: ServerConfig,
    readonly db: Database,
    readonly id: number,
  ) {
    socket.on('data', (chunk) => this.onData(chunk))
    socket.on('close', () => this.closed())
    socket.on('error', () => socket.destroy())
  }

  private onData(chunk: Buffer) {
    try {
      for (const dss of this.reader.push(chunk)) {
        this.pending.push(dss)
        if (this.pending.length > MAX_CHAIN) throw new ProtocolViolation('request chain too long')
        if (!dss.chained) {
          const chain = this.pending
          this.pending = []
          this.socket.write(this.processChain(chain))
        }
      }
    } catch (err) {
      this.log(`protocol violation: ${(err as Error).message}`)
      this.socket.destroy()
    }
  }

  /** Run every command of a request chain and frame the replies. */
  private processChain(chain: Dss[]): Buffer {
    const out: OutDss[] = []
    for (const { request, objects } of groupCommands(chain)) {
      const items = this.runCommand(request, objects)
      for (const item of items) {
        out.push({
          type: item.object ? DssType.OBJECT : DssType.REPLY,
          correlator: request.correlator,
          payload: item.data,
        })
      }
    }
    return writeDssChain(out)
  }

  private runCommand(request: Dss, objects: Dss[]): ReplyItem[] {
    const [cmd] = readObjects(request.payload)
    if (!cmd) throw new ProtocolViolation('empty request DSS')
    const command: Command = {
      codePoint: cmd.codePoint,
      params: paramMap(cmd.data),
      objects: objects.flatMap((o) => readObjects(o.payload)),
    }
    this.log(
      `> ${cpName(cmd.codePoint)} ${command.objects.map((o) => cpName(o.codePoint)).join(' ')}`,
    )
    const handler = handlers.get(cmd.codePoint)
    if (!handler) return [reply(commandNotSupported(cmd.codePoint))]
    const sqlCommand = !handshakeHandlers.has(cmd.codePoint)
    if (sqlCommand && !this.engine) return [reply(protocolError(0x03))] // RDB not accessed
    try {
      const items = handler(this, command)
      this.log(`< ${items.map((i) => cpName(i.data.readUInt16BE(2))).join(' ')}`)
      return items
    } catch (err) {
      if (err instanceof ProtocolViolation) return [reply(syntaxError(0x0e, cmd.codePoint))]
      throw err
    }
  }

  log(line: string) {
    this.config.log?.(`[${this.id}] ${line}`)
  }

  private closed() {
    this.db.rollback(this.id)
  }
}

/** Split a chain into commands: a request DSS and the object DSSs after it. */
function groupCommands(chain: Dss[]): { request: Dss; objects: Dss[] }[] {
  const out: { request: Dss; objects: Dss[] }[] = []
  for (const dss of chain) {
    if (dss.type === DssType.REQUEST) out.push({ request: dss, objects: [] })
    else if (dss.type === DssType.OBJECT && out.length > 0) out.at(-1)!.objects.push(dss)
    else throw new ProtocolViolation(`unexpected DSS type ${dss.type}`)
  }
  return out
}
