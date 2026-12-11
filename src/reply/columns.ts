import type { CcsidSet } from '../config'
import { SqlType } from '../engine/types'
import type { Db2Type } from '../engine/types'

/**
 * DRDA type for TIMESTAMP WITH TIME ZONE. No public DRDA document names one
 * (the Open Group's DRDA V4 predates the type), so this is a guess, carried
 * as a fixed-length SBCS string `yyyy-mm-dd-hh.mm.ss.ffffff+hh:mm`.
 * See research/official-docs.md.
 */
export const DRDA_TIMESTAMP_TZ = 0xb2

/** How a column travels in QRYDSC/QRYDTA, and what SQLDARD says about it. */
export interface WireField {
  /** DRDA type code (FD:OCA), nullable variant included. */
  drdaType: number
  /** Field length in the descriptor: bytes, characters, or precision << 8 | scale. */
  length: number
  /** CCSID for SQLDARD; 0 for numbers and binary types. */
  ccsid: number
  /** The CCSID differs from the session default for its kind: needs MDD + SDA. */
  override: boolean
  type: Db2Type
  /** SQLTYPE for SQLDARD when it is not the column type's (zoned NUMERIC on IBM i). */
  sqlType?: number
}

export interface FieldOptions {
  /** Bytes of a LOB's placeholder in the row: 8 (its length), or 9 with DYNDTAFMT (a status first). */
  lobPlaceholder?: 8 | 9
  /** NUMERIC columns are zoned decimal, as on Db2 for IBM i. */
  zonedNumeric?: boolean
}

/** SQLTYPE of zoned decimal (NUMERIC on IBM i). */
export const SQLTYPE_ZONED = 488

/** The session's default CCSIDs (ACCRDBRM TYPDEFOVR). */
export type SessionCcsids = CcsidSet

/**
 * Map a Db2 type to its DRDA field. EBCDIC table columns use the subsystem
 * CCSIDs; Unicode table columns (and the catalog) use 367/1208/1200 and so
 * need an MDD/SDA override in QRYDSC, since the session's CCSIDs are EBCDIC.
 */
export function wireField(
  t: Db2Type,
  ebcdic: CcsidSet,
  unicode: CcsidSet,
  session: SessionCcsids,
  options: FieldOptions = {},
): WireField {
  const lobPlaceholder = options.lobPlaceholder ?? 8
  const n = t.nullable ? 1 : 0
  const field = (drda: number, length: number, ccsid = 0, override = false): WireField => ({
    drdaType: drda + n,
    length,
    ccsid,
    override,
    type: t,
  })
  const set = t.scheme === 'UNICODE' ? unicode : ebcdic
  switch (t.sqlType) {
    case SqlType.SMALLINT:
      return field(0x04, 2)
    case SqlType.INTEGER:
      return field(0x02, 4)
    case SqlType.BIGINT:
      return field(0x16, 8)
    case SqlType.FLOAT:
      return t.length === 4 ? field(0x0c, 4) : field(0x0a, 8)
    case SqlType.DECIMAL:
      if (options.zonedNumeric && t.name === 'NUMERIC')
        return { ...field(0x10, (t.precision << 8) | t.scale), sqlType: SQLTYPE_ZONED }
      return field(0x0e, (t.precision << 8) | t.scale)
    case SqlType.BOOLEAN:
      return field(0xbe, 1)
    case SqlType.XML:
      // XMLSEE: XML in UTF-8, the only form Db2 for z/OS sends (dsnudk10).
      return field(0xc6, 0x8000 | lobPlaceholder, 1208, session.mixed !== 1208)
    case SqlType.DATE:
      return field(0x20, 10, session.sbcs)
    case SqlType.TIME:
      return field(0x22, 8, session.sbcs)
    case SqlType.TIMESTAMP:
      return field(0x24, t.length, session.sbcs)
    case SqlType.TIMESTAMP_TZ:
      return field(DRDA_TIMESTAMP_TZ, t.length, session.sbcs)
    case SqlType.DECFLOAT:
      return field(0xba, t.length)
    case SqlType.BINARY:
      return field(0xc0, t.length)
    case SqlType.VARBINARY:
      return field(0xc2, t.length)
    case SqlType.ROWID:
      return field(0x1e, t.length)
    case SqlType.BLOB:
      return field(0xc8, 0x8000 | lobPlaceholder)
    case SqlType.DBCLOB:
      return field(0xcc, 0x8000 | lobPlaceholder, set.graphic, set.graphic !== session.graphic)
    case SqlType.CLOB:
      return t.charKind === 'mixed'
        ? field(0xce, 0x8000 | lobPlaceholder, set.mixed, set.mixed !== session.mixed)
        : field(0xca, 0x8000 | lobPlaceholder, set.sbcs, set.sbcs !== session.sbcs)
    case SqlType.GRAPHIC:
    case SqlType.VARGRAPHIC: {
      const ccsid = set.graphic
      return field(
        t.sqlType === SqlType.GRAPHIC ? 0x36 : 0x38,
        t.length,
        ccsid,
        ccsid !== session.graphic,
      )
    }
    default:
      return charField(t, set, session, field)
  }
}

type Make = (drda: number, length: number, ccsid?: number, override?: boolean) => WireField

function charField(t: Db2Type, set: CcsidSet, session: SessionCcsids, field: Make): WireField {
  const fixed = t.sqlType === SqlType.CHAR
  if (t.charKind === 'bit') return field(fixed ? 0x26 : 0x28, t.length, 65535)
  if (t.charKind === 'mixed') {
    return field(fixed ? 0x3c : 0x3e, t.length, set.mixed, set.mixed !== session.mixed)
  }
  return field(fixed ? 0x30 : 0x32, t.length, set.sbcs, set.sbcs !== session.sbcs)
}
