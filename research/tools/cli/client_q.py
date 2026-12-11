import sys, ibm_db
port, db = sys.argv[1], sys.argv[2]
conn = None
try:
    conn = ibm_db.connect(f"DATABASE={db};HOSTNAME=127.0.0.1;PORT={port};PROTOCOL=TCPIP;UID=db2inst1;PWD=password;" + __import__("os").environ.get("EXTRA", ""), '', '')
except Exception as e:
    print('CONNECT FAILED', ibm_db.conn_errormsg()); sys.exit(1)
for sql in sys.argv[3:]:
    try:
        st = ibm_db.exec_immediate(conn, sql)
        n = ibm_db.num_fields(st)
        for i in range(n):
            print('  col', ibm_db.field_name(st, i), ibm_db.field_type(st, i), ibm_db.field_precision(st, i), ibm_db.field_scale(st, i))
        r = ibm_db.fetch_tuple(st)
        while r:
            print('row', repr(r)); sys.stdout.flush(); r = ibm_db.fetch_tuple(st)
        print('ok', sql[:50])
    except Exception as e:
        print('ERR', sql[:50], e, ibm_db.stmt_errormsg())
    sys.stdout.flush()
