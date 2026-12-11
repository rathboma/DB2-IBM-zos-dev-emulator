import { EBCDIC_TABLES } from './ebcdic-tables.generated'

/** Converts text to and from one CCSID. */
export interface Codec {
  ccsid: number
  encode(text: string): Buffer
  decode(bytes: Uint8Array): string
}

/** CCSID 65535: bytes, not characters (FOR BIT DATA). */
export const BIT_DATA = 65535
/** CCSID 65534: Db2 for z/OS's "no CCSID of this kind" (MIXED DATA = NO). */
export const NO_CCSID = 65534

/** Character substituted for one a code page cannot hold (EBCDIC SUB). */
const EBCDIC_SUB = 0x3f

function ebcdic(ccsid: number, table: string): Codec {
  const reverse = new Map<number, number>()
  for (let i = 0; i < 256; i++) reverse.set(table.charCodeAt(i), i)
  return {
    ccsid,
    encode(text) {
      const out = Buffer.alloc(text.length)
      for (let i = 0; i < text.length; i++) out[i] = reverse.get(text.charCodeAt(i)) ?? EBCDIC_SUB
      return out
    },
    decode(bytes) {
      let s = ''
      for (const b of bytes) s += table[b]
      return s
    },
  }
}

const node = (ccsid: number, encoding: BufferEncoding): Codec => ({
  ccsid,
  encode: (text) => Buffer.from(text, encoding),
  decode: (bytes) => Buffer.from(bytes).toString(encoding),
})

const utf16be: Codec = {
  ccsid: 1200,
  encode: (text) => Buffer.from(text, 'utf16le').swap16(),
  decode: (bytes) => Buffer.from(bytes).swap16().toString('utf16le'),
}

const ascii: Codec = {
  ccsid: 367,
  encode: (text) =>
    Buffer.from([...text].map((ch) => (ch.charCodeAt(0) < 0x80 ? ch.charCodeAt(0) : 0x1a))),
  decode: (bytes) => Buffer.from(bytes).toString('latin1'),
}

const codecs = new Map<number, Codec>([
  [367, ascii],
  [819, node(819, 'latin1')],
  [1208, node(1208, 'utf8')],
  [1200, utf16be],
  [13488, { ...utf16be, ccsid: 13488 }],
])
for (const [ccsid, table] of Object.entries(EBCDIC_TABLES)) {
  codecs.set(Number(ccsid), ebcdic(Number(ccsid), table))
}

/** The codec for a CCSID, or undefined when the emulator has none. */
export function findCodec(ccsid: number): Codec | undefined {
  return codecs.get(ccsid)
}

export function getCodec(ccsid: number): Codec {
  const codec = codecs.get(ccsid)
  if (!codec) throw new RangeError(`no codec for CCSID ${ccsid}`)
  return codec
}

export const supportedCcsids = (): number[] => [...codecs.keys()].sort((a, b) => a - b)

/** DDM character parameters before UNICODEMGR is agreed: EBCDIC CCSID 500. */
export const DDM_DEFAULT_CCSID = 500
