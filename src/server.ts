import { createServer } from 'node:net'
import type { Server, Socket } from 'node:net'
import { resolveConfig } from './config'
import type { EmulatorOptions, ServerConfig } from './config'
import { Database } from './engine/database'
import { Connection } from './session/connection'

/** A running emulator. */
export interface Emulator {
  host: string
  port: number
  config: ServerConfig
  /** The shared SQL engine, for seeding data in tests. */
  database: Database
  /** A connection string in the CLI keyword form better-db2 accepts. */
  connectionString(user?: string, password?: string): string
  close(): Promise<void>
}

/** Start a Db2 for z/OS DRDA emulator. */
export async function startEmulator(options: EmulatorOptions = {}): Promise<Emulator> {
  const config = resolveConfig(options)
  const database = new Database()
  const sockets = new Set<Socket>()
  let nextId = 1
  const server: Server = createServer((socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    new Connection(socket, config, database, nextId++)
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(config.port, config.host, () => resolve())
  })
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : config.port
  return {
    host: config.host,
    port,
    config,
    database,
    connectionString: (user = 'IBMUSER', password = 'SYS1') =>
      `HOSTNAME=${config.host};PORT=${port};DATABASE=${config.location};UID=${user};PWD=${password}`,
    close: () =>
      new Promise((resolve) => {
        const gone = [...sockets].map((s) => new Promise((r) => s.once('close', r)))
        for (const s of sockets) s.destroy()
        server.close(() => {
          void Promise.all(gone).then(() => {
            database.close()
            resolve()
          })
        })
      }),
  }
}
