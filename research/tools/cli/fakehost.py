"""Minimal scripted DRDA server that answers like Db2 for z/OS (or IBM i).

Black-box research tool: it records what IBM's CLI driver sends to a host
server. Nothing IBM-derived is in here; reply layouts follow the DRDA spec and
db2-node's own LUW captures.

usage: python3 fakehost.py PORT LOGFILE [key=value ...]
  profile=zos|ibmi   float=hex|ieee   sqlam=N   unicodemgr=0|1208
  sbc=37 mbc=... dbc=...   sqlca_on_accrdb=0|1   secmec=3
"""
import socket, struct, sys, threading, os, time, datetime
sys.path.insert(0, os.path.dirname(__file__))
from ddm import decode_ddm, name

PORT, LOGF = int(sys.argv[1]), sys.argv[2]
CFG = dict(profile='zos', float='hex', sqlam='10', unicodemgr='0', sbc='37', mbc='1208', dbc='0',
           sqlca_on_accrdb='1', secmec='3', rdbnam='DSNLOC1', srvrlslv='', unknown='empty')
for a in sys.argv[3:]:
    k, v = a.split('=', 1)
    CFG[k] = v
ZOS = CFG['profile'] == 'zos'
PRDID = CFG.get('prdid') or ('DSN12015' if ZOS else 'QSQ07050')
TYPDEF = CFG.get('typdef') or ('QTDSQL370' if ZOS else 'QTDSQL400')
SRVCLS = CFG.get('srvclsnm') or ('DB2' if ZOS else 'QAS')
SBC, MBC, DBC = int(CFG['sbc']), int(CFG['mbc']), int(CFG['dbc'])

log = open(LOGF, 'a')
lock = threading.Lock()


def w(s):
    with lock:
        log.write(s + '\n'); log.flush()


def E(s, n=None):  # EBCDIC DDM string
    b = s.encode('cp037')
    if n: b = b.ljust(n, b'\x40')
    return b


def ddm(cp, *parts):
    d = b''.join(parts)
    return struct.pack('>HH', len(d) + 4, cp) + d


def u16(n): return struct.pack('>H', n)
def i16(n): return struct.pack('>h', n)
def i32(n): return struct.pack('>i', n)
def i64(n): return struct.pack('>q', n)


def sbc_enc(s):
    return s.encode('cp037') if SBC in (37, 500, 1047) else s.encode('utf-8')


def sqlca(code=None, state='00000', errd3=0, tokens=(), proc=None):
    """SQLCAGRP, big-endian, SQLAM 7+ layout; None = null group."""
    if code is None:
        return b'\xff'
    proc = proc or ('DSNXOTL ' if ZOS else 'QSQRUN3 ')
    errd = [0, 0, errd3, 0, 0, 0]
    tok = sbc_enc('\xff'.join(tokens)) if tokens else b''
    if tokens and SBC in (37, 500, 1047):
        tok = b'\xff'.join(t.encode('cp037') for t in tokens)
    rdb = sbc_enc(CFG['rdbnam'])
    return (b'\x00' + i32(code) + sbc_enc(state) + sbc_enc(proc[:8].ljust(8)) +
            b'\x00' + b''.join(i32(x) for x in errd) + sbc_enc(' ' * 11) +
            (u16(len(rdb)) + rdb + u16(len(tok)) + tok + u16(0) if CFG.get('tokslot', 's') == 'm' else
             u16(len(rdb)) + rdb + u16(0) + u16(len(tok)) + tok) + b'\xff')


def rm(cp, svrcod, *params):
    return ddm(cp, ddm(0x1149, u16(svrcod)), *params)


# ---------------------------------------------------------------- data model
TODAY = datetime.datetime(2026, 12, 11, 16, 30, 45, 123456)


def hfp8(x):
    """IEEE double -> System/370 long hex float bytes."""
    if x == 0: return b'\x00' * 8
    sign = 0x80 if x < 0 else 0
    x = abs(x)
    e = 0
    while x >= 1: x /= 16; e += 1
    while x < 1 / 16: x *= 16; e -= 1
    frac = int(round(x * (1 << 56)))
    if frac >> 56: frac >>= 4; e += 1
    return bytes([sign | (e + 64)]) + frac.to_bytes(7, 'big')


def hfp4(x):
    return hfp8(x)[:4]


def flt(x, size):
    if CFG['float'] == 'hex':
        return hfp4(x) if size == 4 else hfp8(x)
    return struct.pack('>f' if size == 4 else '>d', x)


# column: (name, sqltype, length, prec, scale, ccsid, fdoca_type, fdoca_len, value_bytes or None)
def col(name, sqltype, length, value, prec=0, scale=0, ccsid=0, ftype=None, flen=None):
    return dict(name=name, sqltype=sqltype, length=length, prec=prec, scale=scale, ccsid=ccsid,
                ftype=ftype, flen=flen if flen is not None else length, value=value)


def dec_packed(digits, scale, s):
    neg = s.startswith('-')
    s = s.lstrip('-').replace('.', '')
    s = s.rjust(digits if digits % 2 else digits + 1, '0')
    nib = s + ('D' if neg else 'C')
    return bytes.fromhex(nib)


def types_row():
    d = TODAY
    ch = lambda s: sbc_enc(s)
    return [
        col('C1', 500, 2, i16(1), ftype=0x04),
        col('C2', 496, 4, i32(2), ftype=0x02),
        col('C3', 492, 8, i64(3), ftype=0x16),
        col('C4', 480, 4, flt(1.5, 4), ftype=0x0C),
        col('C5', 480, 8, flt(2.25, 8), ftype=0x0A),
        col('C6', 484, (9 << 8) | 2, dec_packed(9, 2, '12.34'), prec=9, scale=2, ftype=0x0E, flen=(9 << 8) | 2),
        col('C7', 448, 3, u16(3) + ch('abc'), ccsid=SBC, ftype=0x32),
        col('C8', 448, 10, u16(2) + ch('xy'), ccsid=SBC, ftype=0x32),
        col('C9', 384, 10, ch(d.strftime({'usa': '%m/%d/%Y', 'eur': '%d.%m.%Y'}.get(CFG.get('datefmt'), '%Y-%m-%d'))), ccsid=SBC, ftype=0x20),
        col('C10', 388, 8, ch(d.strftime({'usa': '%I:%M %p', 'eur': '%H.%M.%S'}.get(CFG.get('datefmt'), '%H.%M.%S')).ljust(8)), ccsid=SBC, ftype=0x22),
        col('C11', 392, 26, ch(d.strftime('%Y-%m-%d-%H.%M.%S.%f')), ccsid=SBC, ftype=0x24),
        col('C12', 497, 4, None, ftype=0x03),
        col('C13', 480, 8, flt(-118.625, 8), ftype=0x0A),
        col('C14', 480, 8, flt(0.1, 8), ftype=0x0A),
    ]


def one_col(name, value_bytes, sqltype=496, length=4, ftype=0x02, ccsid=0):
    return [col(name, sqltype, length, value_bytes, ftype=ftype, ccsid=ccsid)]


def sqldard(cols):
    out = (sqlca(None) if CFG.get('dard_sqlca') == 'null' else sqlca(0, '00000')) + b'\xff' + i16(len(cols))
    for c in cols:
        nm = sbc_enc(c['name'])
        out += i16(c['prec']) + i16(c['scale']) + i64(c['length'] if c['sqltype'] not in (484, 485) else (c['prec'] << 8 | c['scale'])) \
            + i16(c['sqltype']) + u16(c['ccsid'])
        if int(CFG['sqlam']) >= 10:
            out += b'\x00' * 8
        out += b'\x00' + i16(0) + u16(0) + u16(len(nm)) + nm + b'\x00' * 10 + b'\xff\xff\xff'
    return out


def qrydsc(cols):
    trip = b''
    for c in cols:
        t = c['ftype'] | (1 if c['sqltype'] & 1 else 0)
        trip += bytes([t]) + u16(c['flen'])
    gda = bytes([3 + len(trip), 0x76, 0xD0]) + trip
    return gda + bytes.fromhex('0971e0540001d00001') + bytes.fromhex('0671f0e00000')


def qrydta(cols):
    row = b'\xff\x00'
    for c in cols:
        if c['sqltype'] & 1:
            if c['value'] is None:
                row += b'\xff'; continue
            row += b'\x00'
        row += c['value']
    return row


# ---------------------------------------------------------------- server
class Conn:
    def __init__(self, sock, n):
        self.s, self.n, self.buf = sock, n, b''
        self.unicode = False
        self.pending_sql = {}  # corr -> sql text of last PRPSQLSTT
        self.stmts = {}  # pkg section -> sql
        self.cursor_cols = {}

    def send(self, frames):
        out = b''
        for i, (typ, corr, payload) in enumerate(frames):
            last = i == len(frames) - 1
            fmt = typ
            if not last:
                fmt |= 0x40
                if frames[i + 1][1] == corr:
                    fmt |= 0x10
            out += struct.pack('>HBBH', len(payload) + 6, 0xD0, fmt, corr) + payload
        w('[%d] S->C %d bytes\n  hex %s' % (self.n, len(out), out.hex()))
        for l in decode_frames(out):
            w('    ' + l)
        self.s.sendall(out)

    def run(self):
        try:
            while True:
                d = self.s.recv(65536)
                if not d: break
                self.buf += d
                frames = []
                while len(self.buf) >= 6:
                    ln = struct.unpack('>H', self.buf[:2])[0] & 0x7FFF
                    if len(self.buf) < ln: break
                    f, self.buf = self.buf[:ln], self.buf[ln:]
                    frames.append(f)
                if not frames: continue
                raw = b''.join(frames)
                w('[%d] C->S %d bytes\n  hex %s' % (self.n, len(raw), raw.hex()))
                for l in decode_frames(raw):
                    w('    ' + l)
                if frames[-1][3] & 0x40:
                    self.held = getattr(self, 'held', []) + frames
                    continue
                frames = getattr(self, 'held', []) + frames
                self.held = []
                self.handle(frames)
        except Exception as e:
            import traceback
            w('[%d] EXC %s %s' % (self.n, e, traceback.format_exc()))
        finally:
            w('[%d] closed' % self.n)
            self.s.close()

    def handle(self, frames):
        # group RQSDSS with following OBJDSS of same corr
        reqs = []
        for f in frames:
            typ, corr = f[3] & 0x0F, struct.unpack('>H', f[4:6])[0]
            payload = f[6:]
            cp = struct.unpack('>H', payload[2:4])[0]
            if typ in (1, 5):
                reqs.append(dict(cp=cp, corr=corr, payload=payload, objs=[]))
            else:
                reqs[-1]['objs'].append((cp, payload))
        out = []
        for r in reqs:
            out += self.reply(r)
        if out:
            self.send(out)

    def params(self, payload):
        d, p, res = payload[4:], 0, {}
        while p + 4 <= len(d):
            ln, cp = struct.unpack('>HH', d[p:p + 4])
            res[cp] = d[p + 4:p + ln]; p += ln
        return res

    def sqltext(self, objs):
        for cp, pl in objs:
            if cp == 0x2414:
                d = pl[4:]
                txt = b''
                p = 0
                if d[p] == 0:
                    ln = struct.unpack('>I', d[p + 1:p + 5])[0]; txt = d[p + 5:p + 5 + ln]; p += 5 + ln
                else:
                    p += 1
                if p < len(d) and d[p] == 0:
                    ln = struct.unpack('>I', d[p + 1:p + 5])[0]; txt += d[p + 5:p + 5 + ln]
                try:
                    t = txt.decode('utf-8')
                    if not any(c.isalpha() for c in t[:6]): raise ValueError
                    return t, 'utf8'
                except Exception:
                    return txt.decode('cp037'), 'ebcdic'
        return None, None

    def reply(self, r):
        cp, corr, P = r['cp'], r['corr'], self.params(r['payload'])
        R = lambda payload, typ=2: (typ, corr, payload)
        nm = name(cp)
        if cp == 0x1041:  # EXCSAT
            mg = P.get(0x1404, b'')
            pairs = [struct.unpack('>HH', mg[i:i + 4]) for i in range(0, len(mg), 4)]
            levels = []
            for m, lv in pairs:
                if m == 0x2407: lv = min(lv, int(CFG['sqlam']))
                elif m == 0x1C08:
                    lv = int(CFG['unicodemgr'])
                    self.unicode = lv == 1208
                elif m == 0x240F: lv = min(lv, 8)
                elif m == 0x1440: lv = min(lv, 10)
                levels.append(struct.pack('>HH', m, lv))
            params = [ddm(0x1404, *levels)]
            if 0x1147 in P:
                params = [ddm(0x115E, E('DB2     DIST          0001  ' if ZOS else 'QRWTSRVR', 0)), *params,
                          ddm(0x1147, E(SRVCLS)), ddm(0x116D, E(CFG['rdbnam'])),
                          ddm(0x115A, E(CFG['srvrlslv'] or PRDID))]
            return [R(ddm(0x1443, *params), 3)]
        if cp == 0x106D:  # ACCSEC
            sm = struct.unpack('>H', P[0x11A2])[0]
            want = int(CFG['secmec'])
            if sm == want:
                return [R(ddm(0x14AC, ddm(0x11A2, u16(sm))), 3)]
            return [R(ddm(0x14AC, ddm(0x11A2, u16(want)), ddm(0x11A4, b'\x01')), 3)]
        if cp == 0x106E:  # SECCHK
            cd = int(CFG.get('secchkcd', '0'), 16)
            self.secfail = bool(cd)
            return [R(rm(0x1219, 8 if cd else 0, ddm(0x11A4, bytes([cd]))))]
        if cp == 0x2001:  # ACCRDB
            if getattr(self, 'secfail', False):
                return []
            if CFG.get('accrdb') == 'rdbnfnrm':
                return [R(rm(0x2211, 8, ddm(0x2110, E(CFG['rdbnam'], 18))))]
            if CFG.get('accrdb') == 'rdbatHrm':
                return [R(rm(0x22CB, 8, ddm(0x2110, E(CFG['rdbnam'], 18))))]
            ovr = ddm(0x119C, u16(SBC))
            if DBC: ovr += ddm(0x119D, u16(DBC))
            if MBC: ovr += ddm(0x119E, u16(MBC))
            body = [ddm(0x112E, E(PRDID)), ddm(0x002F, E(TYPDEF)), ddm(0x0035, ovr)]
            if 'usrid' in CFG: body.append(ddm(0x11A0, E(CFG['usrid'])))
            if 'pkgdftcst' in CFG: body.append(ddm(0x2125, u16(int(CFG['pkgdftcst'], 16))))
            out = [R(rm(0x2201, 0, *body))]
            if CFG['sqlca_on_accrdb'] == '1':
                if 'accrdb_sqlcode' in CFG:
                    toks = tuple(CFG.get('accrdb_tokens', '').split(',')) if CFG.get('accrdb_tokens') else ()
                    out.append(R(ddm(0x2408, sqlca(int(CFG['accrdb_sqlcode']), CFG.get('accrdb_sqlstate', '57011'), 0, toks)), 3))
                else:
                    out.append(R(ddm(0x2408, sqlca(None)), 3))
            return out
        if cp in (0x2014,):  # EXCSQLSET
            sql, enc = self.sqltext(r['objs'])
            for c2, pl in r['objs']:
                t, e = self.sqltext([(c2, pl)])
                w('[%d] EXCSQLSET stmt (%s): %s' % (self.n, e, t))
            return [R(ddm(0x2408, sqlca(None)), 3)]
        if cp == 0x2008:  # DSCSQLSTT (input describe)
            sql = getattr(self, 'last_sql', '') or ''
            w('[%d] DSCSQLSTT for: %s' % (self.n, sql))
            if 'VALUES (?' in sql.upper():
                return [R(ddm(0x2411, sqldard([col('P1', 497, 4, None, ftype=0x02), col('P2', 449, 20, None, ccsid=SBC, ftype=0x32), col('P3', 481, 8, None, ftype=0x0A)])), 3)]
            return [R(ddm(0x2411, sqldard([])), 3)]
        if cp == 0x200D:  # PRPSQLSTT
            sql, enc = self.sqltext(r['objs'])
            if sql is None: sql = self.last_sql
            self.last_sql = sql
            w('[%d] %s sql (%s): %s' % (self.n, nm, enc, sql))
            cols = self.columns_for(sql)
            if isinstance(cols, tuple):
                return [R(ddm(0x2408, sqlca(*cols)), 3)]
            if cols is None:
                return [R(ddm(0x2408, sqlca(None)), 3)]
            if 0x2116 in P and P[0x2116] in (b'\xf1', b'\x01'):
                return [R(ddm(0x2411, sqldard(cols or [])), 3)]
            return [R(ddm(0x2408, sqlca(None)), 3)]
        if cp == 0x200C:  # OPNQRY
            sql = getattr(self, 'last_sql', '') or ''
            cols = self.columns_for(sql)
            if isinstance(cols, tuple):
                return [R(rm(0x2218, 8, ddm(0x2110, E(CFG['rdbnam'], 18))), 2), R(ddm(0x2408, sqlca(*cols)), 3)]
            cols = cols or []
            return [R(rm(0x2205, 0, ddm(0x2102, u16(0x2417)), ddm(0x215B, b'\x00' * 8))),
                    R(ddm(0x241A, qrydsc(cols)), 3),
                    R(ddm(0x241B, qrydta(cols) if cols else b''), 3),
                    R(rm(0x220B, 4, ddm(0x2110, E(CFG['rdbnam'], 18)))),
                    R(ddm(0x2408, sqlca(100, '02000')), 3)]
        if cp in (0x200A, 0x200B):  # EXCSQLIMM, EXCSQLSTT
            sql, enc = self.sqltext(r['objs'])
            if sql is None: sql = getattr(self, 'last_sql', '')
            w('[%d] %s sql (%s): %s' % (self.n, nm, enc, sql))
            for c2, pl in r['objs']:
                if c2 != 0x2414:
                    w('[%d]   obj %s %s' % (self.n, name(c2), pl.hex()))
            pk = P.get(0x2113, b'')
            if b'\xc4\xc2\xf2\xd3\xc9\xc3' in pk or b'DB2LIC' in pk:
                mode = CFG.get('syslic', 'ok')
                w('[%d] LICENCE CHECK call (DB2LIC.SYSLIC), answering %s' % (self.n, mode))
                if mode == '805':
                    return [R(ddm(0x2408, sqlca(-805, '51002', 0, (CFG['rdbnam'] + '.DB2LIC.SYSLIC.4F42614456454677', 'DB2LIC'))), 3)]
                if mode == '551':
                    return [R(ddm(0x2408, sqlca(-551, '42501', 0, ('DB2INST1', 'EXECUTE', 'DB2LIC.SYSLIC'))), 3)]
                if mode == 'drop':
                    self.s.close(); return []
            res = self.columns_for(sql)
            if isinstance(res, tuple):
                return [R(ddm(0x2408, sqlca(*res)), 3)]
            return [R(rm(0x2218, 0)), R(ddm(0x2408, sqlca(0, '00000', 1)), 3)]
        if cp in (0x200E, 0x200F):  # RDBCMM, RDBRLLBCK
            return [R(rm(0x220C, 4, ddm(0x2115, b'\x01'))), R(ddm(0x2408, sqlca(None)), 3)]
        if cp == 0x2005:  # CLSQRY
            return [R(ddm(0x2408, sqlca(None)), 3)]
        if cp == 0x2006:  # CNTQRY
            return [R(rm(0x220B, 4, ddm(0x2110, E(CFG['rdbnam'], 18)))), R(ddm(0x2408, sqlca(100, '02000')), 3)]
        w('[%d] UNHANDLED %s' % (self.n, nm))
        return [R(rm(0x1250, 8, ddm(0x2110, E(CFG['rdbnam'], 18)), ddm(0x0010, u16(cp))))]

    def columns_for(self, sql):
        s = (sql or '').upper()
        if 'NO_SUCH' in s:
            return (-204, '42704', 0, ('DB2INST1.NO_SUCH_TABLE',))
        if 'CAST(1 AS SMALLINT)' in s or 'C13' in s:
            return types_row()
        if s.startswith('SELECT') or s.startswith('VALUES') or s.startswith('WITH'):
            w('[%d] GENERIC SELECT (answered with INTEGER 1): %s' % (self.n, sql))
            return one_col('X', i32(1))
        return None


def decode_frames(raw):
    from ddm import DssStream
    return DssStream().feed(raw)


s = socket.socket()
s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind(('127.0.0.1', PORT))
s.listen(16)
w('=== fakehost %s %s' % (time.strftime('%H:%M:%S'), CFG))
n = 0
while True:
    c, _ = s.accept()
    n += 1
    threading.Thread(target=Conn(c, n).run, daemon=True).start()
