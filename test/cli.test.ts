import { describe, expect, it } from 'vitest'
import { cliHelp, envName, parseCliOptions, parseUsers } from '../src/cli-options'

describe('command-line options', () => {
  it('has defaults for host, port and profile', () => {
    const { options, verbose, help } = parseCliOptions([], {})
    expect(options).toMatchObject({ host: '127.0.0.1', port: 50446, profile: 'zos' })
    expect(options.sqlam).toBeUndefined()
    expect(options.users).toBeUndefined()
    expect(verbose).toBe(false)
    expect(help).toBe(false)
  })

  it('reads flags', () => {
    const { options, verbose } = parseCliOptions(
      [
        '--port=446',
        '--profile',
        'IBMI',
        '--sqlam',
        '9',
        '--date-format',
        'usa',
        '--users',
        'ibmuser:sys1, dev:p:w',
        '--packages',
        'NULLID.*,COLL1.PKG',
        '--keep-dynamic',
        '--verbose',
      ],
      {},
    )
    expect(options).toMatchObject({
      port: 446,
      profile: 'ibmi',
      sqlam: 9,
      dateFormat: 'USA',
      users: { IBMUSER: 'sys1', DEV: 'p:w' },
      packages: ['NULLID.*', 'COLL1.PKG'],
      keepDynamic: true,
      currentData: false,
    })
    expect(verbose).toBe(true)
  })

  it('falls back to DB2EMU_ variables, and flags win', () => {
    const env = {
      DB2EMU_HOST: '0.0.0.0',
      DB2EMU_PORT: '5000',
      DB2EMU_TIME_FORMAT: 'EUR',
      DB2EMU_UNICODE_MANAGER: 'true',
      DB2EMU_CURRENT_DATA: '0',
    }
    const { options } = parseCliOptions(['--port', '6000'], env)
    expect(options).toMatchObject({
      host: '0.0.0.0',
      port: 6000,
      timeFormat: 'EUR',
      unicodeManager: true,
      currentData: false,
    })
  })

  it('rejects bad values', () => {
    expect(() => parseCliOptions(['--profile', 'luw'], {})).toThrow(/zos, ibmi/)
    expect(() => parseCliOptions(['--port', 'x'], {})).toThrow(/whole number/)
    expect(() => parseCliOptions(['--port', '70000'], {})).toThrow(/0 to 65535/)
    expect(() => parseCliOptions(['--sqlam', '6'], {})).toThrow(/7 to 10/)
    expect(() => parseCliOptions([], { DB2EMU_DATE_FORMAT: 'LOCAL' })).toThrow(/date-format/)
    expect(() => parseCliOptions(['--nope'], {})).toThrow()
    expect(() => parseUsers('nopassword')).toThrow(/USER:password/)
  })

  it('turns a boolean variable off with --no-<flag>, and ignores DB2EMU_HELP', () => {
    const env = { DB2EMU_VERBOSE: '1', DB2EMU_KEEP_DYNAMIC: 'yes', DB2EMU_HELP: '1' }
    const { options, verbose, help } = parseCliOptions(['--no-verbose'], env)
    expect(verbose).toBe(false)
    expect(options.keepDynamic).toBe(true)
    expect(help).toBe(false)
  })

  it('lists every flag with its variable in the help', () => {
    expect(envName('date-format')).toBe('DB2EMU_DATE_FORMAT')
    expect(cliHelp()).toContain('--keep-dynamic')
    expect(cliHelp()).toContain('DB2EMU_KEEP_DYNAMIC')
  })
})
