/** Db2 date and time string formats (the DATE/TIME install options of DSNHDECP). */
export type DateTimeFormat = 'ISO' | 'USA' | 'EUR' | 'JIS'

const pad = (n: number | string, width = 2) => String(n).padStart(width, '0')

/**
 * Canonical stored forms: DATE `yyyy-mm-dd`, TIME `hh.mm.ss`, TIMESTAMP
 * `yyyy-mm-dd-hh.mm.ss.ffffff` (fraction 0 to 12 digits). Input in any Db2
 * string format (ISO, USA, EUR, JIS) or the ISO 8601 forms clients send.
 */
export function normalizeDate(text: string): string {
  const t = text.trim()
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(t)
  if (m) return `${m[1]}-${pad(m[2]!)}-${pad(m[3]!)}`
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(t)
  if (m) return `${m[3]}-${pad(m[1]!)}-${pad(m[2]!)}`
  m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(t)
  if (m) return `${m[3]}-${pad(m[2]!)}-${pad(m[1]!)}`
  throw new RangeError(`invalid date string: ${text}`)
}

export function normalizeTime(text: string): string {
  const t = text.trim()
  let m = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(t)
  if (m) {
    let hour = Number(m[1]) % 12
    if (m[3]!.toUpperCase() === 'PM') hour += 12
    return `${pad(hour)}.${m[2]}.00`
  }
  m = /^(\d{1,2})[.:](\d{2})(?:[.:](\d{2}))?$/.exec(t)
  if (m) return `${pad(m[1]!)}.${m[2]}.${m[3] ?? '00'}`
  throw new RangeError(`invalid time string: ${text}`)
}

export function normalizeTimestamp(text: string, scale = 6): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})[-T ](\d{2})[.:](\d{2})[.:](\d{2})(?:[.,](\d{1,12}))?/.exec(
    text.trim(),
  )
  if (!m) throw new RangeError(`invalid timestamp string: ${text}`)
  const fraction = (m[7] ?? '').padEnd(scale, '0').slice(0, scale)
  const base = `${m[1]}-${m[2]}-${m[3]}-${m[4]}.${m[5]}.${m[6]}`
  return scale > 0 ? `${base}.${fraction}` : base
}

/** A stored DATE in the server's format. */
export function formatDate(stored: string, format: DateTimeFormat): string {
  const [y, mo, d] = normalizeDate(stored).split('-')
  if (format === 'USA') return `${mo}/${d}/${y}`
  if (format === 'EUR') return `${d}.${mo}.${y}`
  return `${y}-${mo}-${d}`
}

/** A stored TIME in the server's format (8 characters in every format). */
export function formatTime(stored: string, format: DateTimeFormat): string {
  const [h, mi, s] = normalizeTime(stored).split('.')
  if (format === 'USA') {
    const hour = Number(h)
    const ampm = hour >= 12 ? 'PM' : 'AM'
    return `${pad(hour % 12 === 0 ? 12 : hour % 12)}:${mi} ${ampm}`
  }
  if (format === 'JIS') return `${h}:${mi}:${s}`
  return `${h}.${mi}.${s}`
}

/** Bytes of a TIMESTAMP(scale) string: 19, or 20 + scale. */
export const timestampLength = (scale: number) => (scale === 0 ? 19 : 20 + scale)

/** Bytes of a TIMESTAMP(scale) WITH TIME ZONE string: the timestamp and `+hh:mm`. */
export const timestampTzLength = (scale: number) => timestampLength(scale) + 6

const TIMESTAMP_TZ_TEXT =
  /^(\d{4}-\d{2}-\d{2}[-T ]\d{2}[.:]\d{2}[.:]\d{2}(?:[.,]\d{1,12})?)\s*(?:(Z)|([-+])(\d{1,2})(?::?(\d{2}))?)?$/i

/**
 * Canonical TIMESTAMP WITH TIME ZONE: `yyyy-mm-dd-hh.mm.ss.ffffff+hh:mm`.
 * Accepts `Z`, `+hh:mm`, `+hhmm` or `+hh` after the timestamp, with or
 * without a space; with no zone, the implicit time zone (UTC here, as
 * the emulator's IMPLICIT_TIMEZONE is +00:00).
 */
export function normalizeTimestampTz(text: string, scale = 6): string {
  const m = TIMESTAMP_TZ_TEXT.exec(text.trim())
  if (!m) throw new RangeError(`invalid timestamp with time zone: ${text}`)
  let zone = '+00:00'
  if (m[3]) {
    const hours = Number(m[4])
    const minutes = Number(m[5] ?? 0)
    if (hours > 14 || minutes > 59 || (hours === 14 && minutes > 0))
      throw new RangeError(`invalid time zone: ${text}`)
    zone = `${m[3]}${pad(hours)}:${pad(minutes)}`
  }
  return normalizeTimestamp(m[1]!, scale) + zone
}

/**
 * Move a canonical TIMESTAMP WITH TIME ZONE's timestamp part to another
 * offset (in minutes), keeping the fraction: storage keeps it in UTC so
 * text order is time order, and reads move it back to its own zone.
 */
export function shiftTimestamp(canonical: string, minutes: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})-(\d{2})\.(\d{2})\.(\d{2})(\.\d+)?$/.exec(canonical)
  if (!m) throw new RangeError(`invalid timestamp: ${canonical}`)
  const d = new Date(0)
  d.setUTCFullYear(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  d.setUTCHours(Number(m[4]), Number(m[5]) + minutes, Number(m[6]))
  const iso = d.toISOString()
  const year = String(d.getUTCFullYear()).padStart(4, '0')
  return `${year}${iso.slice(iso.indexOf('-', 1), 10)}-${iso.slice(11, 19).replace(/:/g, '.')}${m[7] ?? ''}`
}

/** Zone of a canonical TIMESTAMP WITH TIME ZONE, in minutes east of UTC. */
export function zoneMinutes(canonical: string): number {
  const zone = canonical.slice(-6)
  const minutes = Number(zone.slice(1, 3)) * 60 + Number(zone.slice(4, 6))
  return zone[0] === '-' ? -minutes : minutes
}

/** Fraction digits of a TIMESTAMP from its described length. */
export const timestampScale = (length: number) => (length <= 19 ? 0 : length - 20)
