# Recording TCP proxy: logs each DSS (by DSS length) in hex, both directions.
import socket, sys, threading
lport, host, rport, out = int(sys.argv[1]), sys.argv[2], int(sys.argv[3]), sys.argv[4]
lock = threading.Lock()
logf = open(out, 'w')
def hexdump(b):
    lines = []
    for i in range(0, len(b), 16):
        ch = b[i:i+16]
        lines.append('  %04x  %-48s |%s|' % (i, ' '.join('%02x' % x for x in ch), ''.join(chr(x) if 32 <= x < 127 else '.' for x in ch)))
    return '\n'.join(lines)
def pump(src, dst, tag):
    buf = b''
    while True:
        try: d = src.recv(65536)
        except OSError: d = b''
        if not d: break
        dst.sendall(d)
        buf += d
        with lock:
            logf.write('%s %d bytes\n%s\n' % (tag, len(d), hexdump(d))); logf.flush()
    try: dst.shutdown(socket.SHUT_WR)
    except OSError: pass
s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); s.bind(('127.0.0.1', lport)); s.listen()
while True:
    c, _ = s.accept()
    u = socket.create_connection((host, rport))
    with lock: logf.write('=== new connection\n')
    threading.Thread(target=pump, args=(c, u, '>> C->S'), daemon=True).start()
    threading.Thread(target=pump, args=(u, c, '<< S->C'), daemon=True).start()
