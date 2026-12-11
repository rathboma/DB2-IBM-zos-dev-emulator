"""TCP proxy that logs raw hex and decoded DSS/DDM both ways.

usage: python3 proxy.py LISTEN_PORT TARGET_HOST TARGET_PORT LOGFILE
"""
import socket, sys, threading, time, os
sys.path.insert(0, os.path.dirname(__file__))
from ddm import DssStream

lport, thost, tport, logf = int(sys.argv[1]), sys.argv[2], int(sys.argv[3]), sys.argv[4]
lock = threading.Lock()
log = open(logf, 'a')


def w(s):
    with lock:
        log.write(s + '\n')
        log.flush()


def pump(src, dst, tag, conn_id):
    st = DssStream()
    try:
        while True:
            d = src.recv(65536)
            if not d:
                break
            w('[%d %s] %s %d bytes' % (conn_id, time.strftime('%H:%M:%S'), tag, len(d)))
            w('  hex ' + d.hex())
            for l in st.feed(d):
                w('  ' + l)
            dst.sendall(d)
    except OSError as e:
        w('[%d] %s error %s' % (conn_id, tag, e))
    finally:
        try:
            dst.shutdown(socket.SHUT_WR)
        except OSError:
            pass


s = socket.socket()
s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind(('127.0.0.1', lport))
s.listen(16)
n = 0
while True:
    c, _ = s.accept()
    n += 1
    u = socket.create_connection((thost, tport))
    w('=== connection %d' % n)
    threading.Thread(target=pump, args=(c, u, 'C->S', n), daemon=True).start()
    threading.Thread(target=pump, args=(u, c, 'S->C', n), daemon=True).start()
