import sys, ibm_db
port = sys.argv[1] if len(sys.argv) > 1 else '50001'
db = sys.argv[2] if len(sys.argv) > 2 else 'TESTDB'
extra = sys.argv[3] if len(sys.argv) > 3 else ''
cs = f"DATABASE={db};HOSTNAME=127.0.0.1;PORT={port};PROTOCOL=TCPIP;UID=db2inst1;PWD=password;{extra}"
try:
    conn = ibm_db.connect(cs, '', '')
except Exception as e:
    print('CONNECT FAILED', e, ibm_db.conn_errormsg(), ibm_db.conn_error()); sys.exit(1)
print('server', ibm_db.server_info(conn).DBMS_NAME, ibm_db.server_info(conn).DBMS_VER)
def run(sql, params=None):
    try:
        if params is None:
            st = ibm_db.exec_immediate(conn, sql)
        else:
            st = ibm_db.prepare(conn, sql); ibm_db.execute(st, params)
        try:
            r = ibm_db.fetch_tuple(st)
            while r:
                print('row', r); r = ibm_db.fetch_tuple(st)
        except Exception:
            pass
        print('ok', sql[:60])
    except Exception as e:
        print('ERR', sql[:60], ibm_db.stmt_errormsg())
ibm_db.autocommit(conn, ibm_db.SQL_AUTOCOMMIT_OFF)
run("SELECT CAST(1 AS SMALLINT), 2, CAST(3 AS BIGINT), CAST(1.5 AS REAL), CAST(2.25 AS DOUBLE), CAST(12.34 AS DECIMAL(9,2)), 'abc', CAST('xy' AS VARCHAR(10)), CURRENT DATE, CURRENT TIME, CURRENT TIMESTAMP, CAST(NULL AS INTEGER) FROM SYSIBM.SYSDUMMY1")
run("CREATE TABLE CLIRES_T1 (A INT, B VARCHAR(20), C DOUBLE)")
run("INSERT INTO CLIRES_T1 VALUES (?, ?, ?)", (7, 'seven', 7.5))
ibm_db.commit(conn)
run("SELECT * FROM CLIRES_T1")
run("SELECT * FROM NO_SUCH_TABLE")
run("DROP TABLE CLIRES_T1"); ibm_db.commit(conn)
ibm_db.close(conn)
