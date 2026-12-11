import { connect } from 'node:net'
import type { Socket } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getCodec } from '../src/codec/ccsid'
import { startEmulator } from '../src/server'
import type { Emulator } from '../src/server'
import { CP } from '../src/wire/codepoints.generated'
import { ddm, paramMap, readObjects, u16 } from '../src/wire/ddm'
import { DssReader, writeDssChain } from '../src/wire/dss'

const ebcdic = getCodec(500)

/** Send one request chain and collect the reply DSSs. */
function roundTrip(socket: Socket, commands: Buffer[]): Promise<Buffer[]> {
  const reader = new DssReader()
  return new Promise((resolve) => {
    const objects: Buffer[] = []
    const onData = (chunk: Buffer) => {
      for (const dss of reader.push(chunk)) {
        objects.push(dss.payload)
        if (!dss.chained) {
          socket.off('data', onData)
          resolve(objects)
        }
      }
    }
    socket.on('data', onData)
    socket.write(
      writeDssChain(commands.map((payload, i) => ({ type: 1, correlator: i + 1, payload }))),
    )
  })
}

describe('DRDA handshake', () => {
  let emulator: Emulator
  let socket: Socket
  beforeAll(async () => {
    emulator = await startEmulator()
    socket = connect(emulator.port, emulator.host)
    await new Promise((r) => socket.once('connect', r))
  })
  afterAll(async () => {
    socket.destroy()
    await emulator.close()
  })

  it('answers EXCSAT as Db2 for z/OS, in EBCDIC, without UNICODEMGR', async () => {
    // SQLAM 11, UNICODEMGR 1208
    const pairs = Buffer.from([0x24, 0x07, 0x00, 0x0b, 0x1c, 0x08, 0x04, 0xb8])
    const [payload] = await roundTrip(socket, [ddm(CP.EXCSAT, ddm(CP.MGRLVLLS, pairs))])
    const [reply] = readObjects(payload!)
    expect(reply!.codePoint).toBe(CP.EXCSATRD)
    const params = paramMap(reply!.data)
    expect(ebcdic.decode(params.get(CP.SRVCLSNM)!)).toBe('QDB2')
    expect(ebcdic.decode(params.get(CP.SRVRLSLV)!)).toBe('DSN13015')
    expect(params.get(CP.MGRLVLLS)!.toString('hex')).toBe('2407000a1c080000')
  })

  it('refuses a security mechanism it does not have and lists USRIDPWD', async () => {
    const [payload] = await roundTrip(socket, [ddm(CP.ACCSEC, u16(CP.SECMEC, 9))])
    const params = paramMap(readObjects(payload!)[0]!.data)
    expect(params.get(CP.SECMEC)!.readUInt16BE()).toBe(3)
    expect(params.get(CP.SECCHKCD)![0]).toBe(1)
  })
})

describe('DDM extended lengths', () => {
  it('writes and reads X8008 objects with a 4-byte length', async () => {
    const { ddm: build, readObjects: read } = await import('../src/wire/ddm')
    const big = build(CP.QRYDTA, Buffer.alloc(40000, 7))
    expect(big.readUInt16BE(0)).toBe(0x8008)
    expect(big.readUInt32BE(4)).toBe(40000)
    expect(read(big)[0]!.data.length).toBe(40000)
  })
})
