#!/usr/bin/env python3
"""Scripted fake DRDA server that answers like Db2 for z/OS (or IBM i), to
observe what a DRDA client (IBM JCC, db2-node) sends to such a server.

Black-box test tool. Written from the DRDA spec and our own LUW captures.

usage: fakehost.py PORT LOGFILE [key=value ...]
  profile=zos|ibmi       server identity (default zos)
  sqlam=10               SQLAM level returned in EXCSATRD
  unicodemgr=0|1208      UNICODEMGR level returned (0 = omit)
  sbc=37 dbc=65535 mbc=65535   TYPDEFOVR CCSIDs in ACCRDBRM (0 = omit)
  typdef=QTDSQL370       TYPDEFNAM in ACCRDBRM
  float=hex|ieee         encoding of REAL/DOUBLE in canned rows
  connsqlca=0|1          send an SQLCARD after ACCRDBRM
  srvclsnm=...  prdid=...  srvrlslv=...
"""
import socket, struct, sys, threading, datetime

CP = {}
for line in open('/tmp/jcc-work/codepoints.txt'):
    n, v = line.split()
    CP.setdefault(int(v, 16), n)
N = {v: k for k, v in CP.items()}

port, logpath = int(sys.argv[1]), sys.argv[2]
cfg = dict(a.split('=', 1) for a in sys.argv[3:])
profile = cfg.get('profile', 'zos')
DEF = {
    'zos': dict(srvclsnm='DB2', prdid='DSN12015', srvrlslv='DSN12015', typdef='QTDSQL370', sbc='37', dbc='65535', mbc='65535',
                srvnam='DSN1', extnam='DSN1DIST', errproc='DSNXRRC ', rdb='DSNLOC1'),
    'ibmi': dict(srvclsnm='QAS', prdid='QSQ07050', srvrlslv='QSQ07050', typdef='QTDSQL400', sbc='37', dbc='65535', mbc='65535',
                 srvnam='PUB400', extnam='QRWTSRVR', errproc='QSQOPEN ', rdb='PUB400'),
}[profile]
for k, v in DEF.items():
    cfg.setdefault(k, v)
SQLAM = int(cfg.get('sqlam', '10'))
UNIMGR = int(cfg.get('unicodemgr', '0'))
BE = cfg['typdef'] in ('QTDSQL370', 'QTDSQL400', 'QTDSQLJVM', 'QTDSQLASC')
SBC = 'cp037' if int(cfg['sbc']) in (37, 0) else ('cp500' if int(cfg['sbc']) == 500 else 'latin1')
if int(cfg['sbc']) in (1208, 819, 367): SBC = 'utf-8' if int(cfg['sbc']) == 1208 else 'latin1'
FLOAT = cfg.get('float', 'hex')

log = open(logpath, 'a')
lock = threading.Lock()
def L(s):
    with lock:
        log.write(s + '\n'); log.flush()

def hexdump(b, ind='    '):
    out = []
    for i in range(0, len(b), 16):
        ch = b[i:i+16]
        asc = ''.join(chr(x) if 32 <= x < 127 else '.' for x in ch)
        try: eb = ''.join(c if c.isprintable() else '.' for c in ch.decode('cp037'))
        except Exception: eb = ''
        out.append('%s%04x  %-48s |%-16s| %s' % (ind, i, ' '.join('%02x' % x for x in ch), asc, eb))
    return '\n'.join(out)

# ---------- encoding helpers
def i16(n): return struct.pack('>h' if BE else '<h', n)
def i32(n): return struct.pack('>i' if BE else '<i', n)
def i64(n): return struct.pack('>q' if BE else '<q', n)
def u16be(n): return struct.pack('>H', n)
DDMENC = 'cp500'
def ds(s): return s.encode(DDMENC)            # DDM character parameter
def sb(s): return s.encode(SBC)                # SQL single-byte text
def vcs(s): b = sb(s); return u16be(len(b)) + b
def ddm(cp, *parts):
    d = b''.join(parts)
    return struct.pack('>HH', len(d) + 4, cp) + d
def svrcod(n): return ddm(0x1149, u16be(n))
def rdbnam(): return ddm(0x2110, ds(cfg['rdb'].ljust(18)))

def hfp64(x):
    """IEEE double -> System/370 long hexadecimal float."""
    if x == 0: return b'\0' * 8
    sign = 0x80 if x < 0 else 0
    x = abs(x)
    e = 0
    while x >= 1: x /= 16; e += 1
    while x < 1/16: x *= 16; e -= 1
    frac = int(round(x * (1 << 56)))
    if frac >= (1 << 56): frac >>= 4; e += 1
    return bytes([sign | (e + 64)]) + frac.to_bytes(7, 'big')
def hfp32(x): return hfp64(x)[:4]
def flt8(x): return hfp64(x) if FLOAT == 'hex' else struct.pack('>d' if BE else '<d', x)
def flt4(x): return hfp32(x) if FLOAT == 'hex' else struct.pack('>f' if BE else '<f', x)
def packed(digits_str, prec):
    neg = digits_str.startswith('-')
    d = digits_str.lstrip('-').replace('.', '')
    nd = prec if prec % 2 == 1 else prec + 1
    d = d.rjust(nd, '0')
    nib = [int(c) for c in d] + [0xD if neg else 0xC]
    return bytes((nib[i] << 4) | nib[i+1] for i in range(0, len(nib), 2))

# ---------- SQL replies
def sqlca(code=0, state='00000', errd3=0, tokens=(), warn=' ' * 11):
    if code == 0 and errd3 == 0 and not tokens: return b'\xff'
    mc = sb('\xff'.join(tokens)) if SBC != 'cp037' else b'\xff'.join(sb(t) for t in tokens)
    errd = [0, 0, errd3, 0, 0, 0]
    return (b'\x00' + i32(code) + sb(state) + sb(cfg['errproc']) + b'\x00' + b''.join(i32(e) for e in errd)
            + sb(warn) + vcs(cfg['rdb'].ljust(18)) + ((u16be(len(mc)) + mc + u16be(0)) if cfg.get('errmc', 'm') == 'm' else (u16be(0) + u16be(len(mc)) + mc)) + b'\xff')
def sqlcard(*a, **k): return ddm(0x2408, sqlca(*a, **k))

# canned result table: (name, sqltype, length, prec, scale, ccsid, drda_type, value)
CANNED = [
    ('I',  496, 4, 0, 0, 0, 0x02, 42),
    ('R',  480, 4, 0, 0, 0, 0x0C, 1.5),
    ('F',  480, 8, 0, 0, 0, 0x0A, -2.25),
    ('D',  484, 0, 9, 2, 0, 0x0E, '1234.56'),
    ('V',  448, 20, 0, 0, int(cfg['sbc']), 0x32, 'hello'),
    ('DT', 384, 10, 0, 0, int(cfg['sbc']), 0x20, cfg.get('dateval', '2024-02-29')),
    ('TM', 388, 8, 0, 0, int(cfg['sbc']), 0x22, cfg.get('timeval', '13.14.15')),
    ('TS', 392, 26, 0, 0, int(cfg['sbc']), 0x24, '2024-02-29-13.14.15.123456'),
]
def sqldagrp(name, sqltype, length, prec, scale, ccsid):
    g = i16(prec) + i16(scale) + i64(length if sqltype != 484 else (prec << 8 | scale)) + i16(sqltype) + u16be(ccsid)
    if SQLAM >= 10: g += b'\0' * 8
    # SQLDOPTGRP
    g += b'\x00' + i16(0) + u16be(0) + vcs(name) + u16be(0) + u16be(0) + u16be(0) + u16be(0)
    g += b'\xff'  # SQLUDTGRP
    g += b'\xff'  # SQLDXGRP
    return g
def sqldard(cols, code=0):
    d = sqlca(code)
    d += b'\x00' + i16(0) + i16(0) + i16(0) + i16(0) + i16(0) + i16(0) + u16be(0) + u16be(0) + u16be(0)
    if SQLAM >= 10: d += u16be(0) * 3
    d += i16(len(cols))
    for c in cols: d += sqldagrp(*c[:6])
    return ddm(0x2411, d)
def qrydsc(cols):
    t = b''
    for c in cols:
        ty = c[6] | 1
        if c[6] == 0x0E: t += bytes([ty, c[3], c[4]])
        else: t += bytes([ty]) + u16be(c[2])
    trip = bytes([len(t) + 3, 0x76, 0xD0]) + t
    rlo1 = bytes([9, 0x71, 0xE0, 0x54, 0, 1, 0xD0, 0, 1])
    rlo2 = bytes([6, 0x71, 0xF0, 0xE0, 0, 0])
    return ddm(0x241A, trip + rlo1 + rlo2)
def cell(c):
    v, t = c[7], c[6]
    if t == 0x02: return i32(v)
    if t == 0x0C: return flt4(v)
    if t == 0x0A: return flt8(v)
    if t == 0x0E: return packed(v, c[3])
    if t == 0x32: b = sb(v); return u16be(len(b)) + b
    return sb(v)
def qrydta(cols):
    row = b'\xff' + b'\x00' + b''.join(b'\x00' + cell(c) for c in cols)
    return ddm(0x241B, row)
def opnqryrm():
    return ddm(0x2205, svrcod(0), ddm(0x2102, u16be(0x2417)), ddm(0x211F, b'\xf1'),
               ddm(0x215B, b'\0' * 8))
def endqryrm(): return ddm(0x220B, svrcod(4), rdbnam())

# ---------- request parsing
COLLECTIONS = {0x1041, 0x106D, 0x106E, 0x2001, 0x200A, 0x200B, 0x200C, 0x200D, 0x2008, 0x2014, 0x200E, 0x200F,
               0x2006, 0x2005, 0x0035, 0x1404, 0x2113, 0x1055, 0x2004, 0x2002, 0x2009, 0x2007, 0x2003, 0x200F}
def parse(b, depth=0):
    out = []
    i = 0
    while i + 4 <= len(b):
        ln, cp = struct.unpack('>HH', b[i:i+4])
        if ln < 4: break
        body = b[i+4:i+ln]
        out.append((cp, body))
        i += ln
    return out
def show(b, depth=1):
    lines = []
    for cp, body in parse(b):
        name = CP.get(cp, '?')
        if cp in COLLECTIONS and cp not in (0x1404, 0x2113):
            lines.append('  ' * depth + '%04X %s len=%d' % (cp, name, len(body) + 4))
            lines.extend(show(body, depth + 1))
        else:
            txt = ''
            if cp in (0x115E, 0x1147, 0x116D, 0x115A, 0x2110, 0x11A0, 0x112E, 0x002F, 0x2104, 0x2135, 0x2113):
                clean = lambda t: ''.join(ch if ch.isprintable() else '.' for ch in t)
                txt = '  "' + clean(body.decode('cp500', 'replace')) + '"' + ('  utf8="' + clean(body.decode('utf-8', 'replace')) + '"' if UNIMGR else '')
            if cp == 0x11A1: body = b'<masked>'
            lines.append('  ' * depth + '%04X %s len=%d %s%s' % (cp, name, len(body) + 4, body[:64].hex(' '), txt))
    return lines

def read_chain(s):
    frames = []
    while True:
        h = b''
        while len(h) < 6:
            d = s.recv(6 - len(h))
            if not d: return None
            h += d
        ln = struct.unpack('>H', h[:2])[0]
        body = b''
        while len(body) < ln - 6:
            d = s.recv(ln - 6 - len(body))
            if not d: return None
            body += d
        frames.append((h, body))
        if not (h[3] & 0x40): return frames

STATE = {}
def sql_text(objs):
    for cp, body in objs:
        if cp == 0x2414:
            # SQLSTT: nullable VCM then VCS
            p = 0
            res = []
            for kind in ('m', 's'):
                if body[p] == 0xFF: p += 1; continue
                p += 1
                n = struct.unpack('>I', body[p:p+4])[0] if True else 0
                # length is 4 bytes in SQLSTT (LDOBJ)
                txt = body[p+4:p+4+n]; p += 4 + n
                res.append((kind, txt))
            return res
    return []

def decode_sql(res):
    for kind, txt in res:
        for enc in ('utf-8', 'cp037'):
            try:
                t = txt.decode(enc)
                if t.isprintable() and any(ch.isalpha() for ch in t): return t, kind, enc
            except Exception: pass
    return '', '', ''

def handle(conn_id, cmd_cp, params, objs, corr):
    """return list of (dss_type, payload) replies for this command"""
    name = CP.get(cmd_cp, hex(cmd_cp))
    pmap = {cp: body for cp, body in parse(params)}
    if cmd_cp == 0x1041:  # EXCSAT
        mgr = [(0x1403, 10), (0x2407, SQLAM), (0x240F, 8), (0x1440, int(cfg.get('secmgr', '9'))), (0x1474, 8)]
        if UNIMGR: mgr.insert(2, (0x1C08, UNIMGR))
        if 'syncpt' in cfg: mgr += [(0x14C0, 7), (0x14C1, 5)]
        req = pmap.get(0x1404, b'')
        STATE['req_mgr'] = [(struct.unpack('>H', req[i:i+2])[0], struct.unpack('>H', req[i+2:i+4])[0]) for i in range(0, len(req), 4)]
        reply = ddm(0x1443, ddm(0x115E, ds(cfg['extnam'])), ddm(0x1404, b''.join(struct.pack('>HH', a, b) for a, b in mgr)),
                    ddm(0x1147, ds(cfg['srvclsnm'])), ddm(0x116D, ds(cfg['srvnam'])), ddm(0x115A, ds(cfg['srvrlslv'])))
        return [(3, reply)]
    if cmd_cp == 0x106D:  # ACCSEC
        mec = struct.unpack('>H', pmap.get(0x11A2, b'\0\3'))[0]
        sup = [int(x) for x in cfg.get('secmecs', '3').split(',')]
        if mec in sup:
            return [(3, ddm(0x14AC, ddm(0x11A2, u16be(mec))))]
        return [(3, ddm(0x14AC, b''.join(ddm(0x11A2, u16be(m)) for m in sup), ddm(0x11A4, b'\x01')))]
    if cmd_cp == 0x106E:  # SECCHK
        if cfg.get('authfail'):
            return [(2, ddm(0x1219, svrcod(8), ddm(0x11A4, b'\x0f')))]
        return [(2, ddm(0x1219, svrcod(0), ddm(0x11A4, b'\x00')))]
    if cmd_cp == 0x2001:  # ACCRDB
        ovr = b''
        for cp, key in ((0x119C, 'sbc'), (0x119D, 'dbc'), (0x119E, 'mbc')):
            if int(cfg[key]): ovr += ddm(cp, u16be(int(cfg[key])))
        parts = [svrcod(0), ddm(0x112E, ds(cfg['prdid'])), ddm(0x002F, ds(cfg['typdef'])), ddm(0x0035, ovr)]
        if 0x2135 not in pmap:
            parts.append(ddm(0x2135, ds('GA000001.A123.' + datetime.datetime.now().strftime('%y%m%d%H%M%S'))))
        if cfg.get('srvlst'):
            pass
        out = [(2, ddm(0x2201, *parts))]
        if cfg.get('connsqlca') == '1':
            out.append((3, sqlcard(0, '00000', tokens=())))
        return out
    sqltxt = ''
    if cmd_cp in (0x200A, 0x200D, 0x2014, 0x2004):
        t, kind, enc = decode_sql(sql_text(objs))
        sqltxt = t
        L('    SQL (%s via %s): %s' % (kind, enc, t))
    if cmd_cp == 0x2014:  # EXCSQLSET
        return [(3, sqlcard())]
    if cmd_cp == 0x200A:  # EXCSQLIMM
        u = sqltxt.upper()
        if 'NO_SUCH' in u or u.startswith('DROP'):
            return [(3, sqlcard(-204, '42704', tokens=('NO_SUCH_TABLE',)))]
        return [(2, ddm(0x2218, svrcod(0), rdbnam())), (3, sqlcard(0, errd3=1 if u.startswith(('INSERT', 'UPDATE', 'DELETE')) else 0))]
    if cmd_cp == 0x200D:  # PRPSQLSTT
        u = sqltxt.upper()
        STATE['last_sql'] = u
        if 'NO_SUCH' in u:
            return [(3, sqlcard(-204, '42704', tokens=('NO_SUCH_TABLE',)))]
        rtn = pmap.get(0x2116, b'\0')[:1] == b'\xf1'
        if u.startswith(('SELECT', 'VALUES', 'WITH')) and rtn:
            return [(3, sqldard(CANNED))]
        if rtn:
            return [(3, sqldard([]))]
        return [(3, sqlcard())]
    if cmd_cp == 0x2008:  # DSCSQLSTT
        u = STATE.get('last_sql', '')
        nparm = u.count('?')
        typ = pmap.get(0x2146)
        if 'INSERT' in u and nparm:
            return [(3, sqldard(CANNED[:nparm]))]
        if u.startswith('SELECT'):
            return [(3, sqldard(CANNED))]
        return [(3, sqldard([]))]
    if cmd_cp == 0x200B:  # EXCSQLSTT
        return [(2, ddm(0x2218, svrcod(0), rdbnam())), (3, sqlcard(0, errd3=1))]
    if cmd_cp == 0x200C:  # OPNQRY
        if 'NO_SUCH' in STATE.get('last_sql', ''):
            return [(2, ddm(0x2212, svrcod(8), rdbnam())), (3, sqlcard(-204, '42704', tokens=('NO_SUCH_TABLE',)))]
        return [(2, opnqryrm()), (3, qrydsc(CANNED)), (3, qrydta(CANNED)), (2, endqryrm()), (3, sqlcard(100, '02000'))]
    if cmd_cp == 0x2006:  # CNTQRY
        return [(2, endqryrm()), (3, sqlcard(100, '02000'))]
    if cmd_cp == 0x2005:  # CLSQRY
        return [(3, sqlcard())]
    if cmd_cp in (0x200E, 0x200F):  # RDBCMM / RDBRLLBCK
        return [(2, ddm(0x220C, svrcod(4), ddm(0x2115, b'\x01'))), (3, sqlcard())]
    L('    !! unhandled command %s' % name)
    return [(2, ddm(0x1250, svrcod(8), ddm(0x000C, u16be(cmd_cp))))]

def serve(c, cid):
    L('=== connection %d profile=%s cfg=%s' % (cid, profile, cfg))
    while True:
        chain = read_chain(c)
        if chain is None:
            L('=== connection %d closed by client' % cid); return
        # group: each RQSDSS starts a command; following OBJDSS with same corr belong to it
        cmds = []
        for h, body in chain:
            typ = h[3] & 0x0F
            corr = struct.unpack('>H', h[4:6])[0]
            L('>> DSS type=%d flags=%02x corr=%d len=%d' % (typ, h[3], corr, len(body) + 6))
            L('\n'.join(show(body)))
            L(hexdump(h + body))
            objs = parse(body)
            if typ == 1:
                cp, params = objs[0]
                cmds.append([cp, params, [], corr])
            elif cmds:
                cmds[-1][2].extend(objs)
        replies = []
        for cp, params, objs, corr in cmds:
            for typ, payload in handle(cid, cp, params, objs, corr):
                replies.append([typ, corr, payload])
        out = b''
        for k, (typ, corr, payload) in enumerate(replies):
            flags = typ
            if k + 1 < len(replies):
                flags |= 0x40
                if replies[k + 1][1] == corr: flags |= 0x10
            frame = struct.pack('>HBBH', len(payload) + 6, 0xD0, flags, corr) + payload
            L('<< DSS type=%d flags=%02x corr=%d %s' % (typ, flags, corr, CP.get(struct.unpack('>H', payload[2:4])[0], '?')))
            L(hexdump(frame))
            out += frame
        c.sendall(out)

s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind(('127.0.0.1', port)); s.listen()
n = 0
while True:
    c, _ = s.accept(); n += 1
    threading.Thread(target=lambda c=c, n=n: (serve(c, n), c.close()), daemon=True).start()
