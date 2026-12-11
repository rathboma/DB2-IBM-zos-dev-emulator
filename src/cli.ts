#!/usr/bin/env node
import { cliHelp, parseCliOptions } from './cli-options'
import { startEmulator } from './server'

let parsed
try {
  parsed = parseCliOptions(process.argv.slice(2), process.env)
} catch (e) {
  console.error(`${(e as Error).message}\n\n${cliHelp()}`)
  process.exit(2)
}
if (parsed.help) {
  console.log(cliHelp())
  process.exit(0)
}

let emulator
try {
  emulator = await startEmulator({
    ...parsed.options,
    log: parsed.verbose ? (line) => console.log(line) : undefined,
  })
} catch (e) {
  console.error(`Cannot start the emulator: ${(e as Error).message}`)
  process.exit(1)
}
const product = emulator.config.profile === 'ibmi' ? 'Db2 for IBM i' : 'Db2 for z/OS'
console.log(
  `${product} emulator (${emulator.config.productId}) listening on ${emulator.host}:${emulator.port}`,
)
// A wildcard address is not one a client can connect to; show loopback instead.
const example = emulator
  .connectionString()
  .replace(/^HOSTNAME=(0\.0\.0\.0|::);/, 'HOSTNAME=127.0.0.1;')
console.log(`Location ${emulator.config.location}. Example: ${example}`)

// Docker sends SIGTERM to stop a container; Node ignores it as PID 1 unless handled.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void emulator.close().then(() => process.exit(0))
  })
}
