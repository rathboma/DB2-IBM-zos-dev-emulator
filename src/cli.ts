#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { startEmulator } from './server'

const { values } = parseArgs({
  options: {
    port: { type: 'string', default: '50446' },
    host: { type: 'string', default: '127.0.0.1' },
    profile: { type: 'string', default: 'zos' },
    location: { type: 'string' },
    sqlam: { type: 'string' },
    'date-format': { type: 'string' },
    'time-format': { type: 'string' },
    verbose: { type: 'boolean', default: false },
  },
})

const emulator = await startEmulator({
  port: Number(values.port),
  host: values.host,
  profile: values.profile === 'ibmi' ? 'ibmi' : 'zos',
  location: values.location,
  sqlam: values.sqlam ? Number(values.sqlam) : undefined,
  dateFormat: values['date-format'] as 'ISO' | 'USA' | 'EUR' | 'JIS' | undefined,
  timeFormat: values['time-format'] as 'ISO' | 'USA' | 'EUR' | 'JIS' | undefined,
  log: values.verbose ? (line) => console.log(line) : undefined,
})
console.log(
  `Db2 for z/OS emulator (${emulator.config.productId}) listening on ${emulator.host}:${emulator.port}`,
)
console.log(`Location ${emulator.config.location}. Example: ${emulator.connectionString()}`)
