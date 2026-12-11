import type { Prepared } from '../engine/database'
import type { SqlError } from '../engine/sql-error'
import type { Connection } from './connection'

/** A command from the client, with the objects (SQLSTT, SQLDTA, ...) that follow it. */
export interface Command {
  codePoint: number
  params: Map<number, Buffer>
  objects: { codePoint: number; data: Buffer }[]
}

/** One item of the reply: a reply message (RPYDSS) or a reply object (OBJDSS). */
export interface ReplyItem {
  object: boolean
  data: Buffer
}

export type Handler = (conn: Connection, cmd: Command) => ReplyItem[]

/** A prepared statement in a package section, or the error its PREPARE got. */
export interface SectionState {
  prepared?: Prepared
  error?: SqlError
}

export const reply = (data: Buffer): ReplyItem => ({ object: false, data })
export const object = (data: Buffer): ReplyItem => ({ object: true, data })

/** The data of the first object with code point `cp`. */
export const findObject = (cmd: Command, cp: number) =>
  cmd.objects.find((o) => o.codePoint === cp)?.data
