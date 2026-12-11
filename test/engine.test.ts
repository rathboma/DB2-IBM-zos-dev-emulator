import { afterEach, describe, expect, it } from 'vitest'
import { Database } from '../src/engine/database'
import { EngineSession } from '../src/engine/special'

describe('SQL engine', () => {
  let db: Database
  afterEach(() => db?.close())
  const session = (id = 1) => new EngineSession(id, 'IBMUSER', 'DSNLOC1')
  const run = (sql: string, values: unknown[] = [], s = session()) =>
    db.prepare(sql, s).run(s, values)

  it('creates tables with Db2 types and describes them', () => {
    db = new Database()
    run(
      'CREATE TABLE T1 (ID INTEGER NOT NULL PRIMARY KEY, D DECIMAL(7,2), C CHAR(5), U VARCHAR(10)) CCSID UNICODE',
    )
    const p = db.prepare('SELECT ID, D, C, U FROM T1 FOR READ ONLY', session())
    expect(p.columns.map((c) => [c.name, c.type.name, c.type.nullable, c.type.scheme])).toEqual([
      ['ID', 'INTEGER', false, 'UNICODE'],
      ['D', 'DECIMAL', true, 'UNICODE'],
      ['C', 'CHAR', true, 'UNICODE'],
      ['U', 'VARCHAR', true, 'UNICODE'],
    ])
    expect(p.readOnly).toBe(true)
  })

  it('stores parameters by column type and reads them back', () => {
    db = new Database()
    run('CREATE TABLE T2 (D DECIMAL(5,2), DT DATE, C CHAR(4))')
    run('INSERT INTO T2 (D, DT, C) VALUES (?, ?, ?)', ['1.5', '02/29/2024', 'ab  '])
    const { rows } = run("SELECT D, DT, C FROM IBMUSER.T2 WHERE C = 'ab' FETCH FIRST 1 ROW ONLY")
    expect(rows).toEqual([['1.50', '2024-02-29', 'ab']])
  })

  it('answers SYSIBM.SYSDUMMY1 and special registers', () => {
    db = new Database()
    const { rows } = run('SELECT IBMREQD, CURRENT SERVER, CURRENT SQLID FROM SYSIBM.SYSDUMMY1')
    expect(rows).toEqual([['Y', 'DSNLOC1', 'IBMUSER']])
  })

  it('reports Db2 SQLCODEs', () => {
    db = new Database()
    expect(() => run('SELECT * FROM NOPE')).toThrow(
      expect.objectContaining({ sqlcode: -204, tokens: ['IBMUSER.NOPE'] }),
    )
    run('CREATE TABLE T3 (ID INT NOT NULL PRIMARY KEY)')
    run('INSERT INTO T3 VALUES (1)')
    expect(() => run('INSERT INTO T3 VALUES (1)')).toThrow(
      expect.objectContaining({ sqlcode: -803 }),
    )
    expect(run('DELETE FROM T3 WHERE ID = 9').noRows).toBe(true)
  })

  it('gives SQLCODE -911 to a second writer and rolls back', () => {
    db = new Database()
    const a = session(1)
    const b = session(2)
    run('CREATE TABLE T4 (ID INT)', [], a)
    db.commit(1)
    run('INSERT INTO T4 VALUES (1)', [], a)
    expect(() => run('INSERT INTO T4 VALUES (2)', [], b)).toThrow(
      expect.objectContaining({ sqlcode: -911 }),
    )
    // Uncommitted rows are not visible: the reader times out as on z/OS.
    expect(() => run('SELECT COUNT(*) FROM T4', [], b)).toThrow(
      expect.objectContaining({ sqlcode: -911 }),
    )
    db.rollback(1)
    expect(run('SELECT COUNT(*) FROM T4', [], b).rows).toEqual([[0n]])
  })

  it('ignores a rollback after close', () => {
    db = new Database()
    run('CREATE TABLE T5 (ID INT)')
    db.close()
    expect(() => db.rollback(1)).not.toThrow()
  })

  it('applies SET CLIENT and WLM_SET_CLIENT_INFO', () => {
    db = new Database()
    const s = session()
    run("SET CLIENT APPLNAME 'app1'", [], s)
    run('CALL SYSPROC.WLM_SET_CLIENT_INFO(?, ?, ?, ?)', ['u1', null, null, 'acct'], s)
    expect(
      run(
        'SELECT CURRENT CLIENT_APPLNAME, CURRENT CLIENT_USERID, CURRENT CLIENT_ACCTNG FROM SYSIBM.SYSDUMMY1',
        [],
        s,
      ).rows,
    ).toEqual([['app1', 'u1', 'acct']])
  })
})
