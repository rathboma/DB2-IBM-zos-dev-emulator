"""Minimal DSS/DDM decoder for annotating traces (black-box observation only)."""
import json, os, struct

_CP = {int(k, 16): v for k, v in json.load(open(os.path.join(os.path.dirname(__file__), 'cp.json'))).items()}
# a few extras not in db2-node's table (names from the DDM reference / Derby)
_CP.setdefault(0x2135, 'MGRLVLOVR')

# DDM collection code points whose data is itself a list of DDM params
COLLECTIONS = {
    0x1041, 0x1443, 0x106d, 0x14ac, 0x106e, 0x1219, 0x2001, 0x2201, 0x200c, 0x2205, 0x200a,
    0x200d, 0x2006, 0x2005, 0x200b, 0x201a, 0x2014, 0x2010, 0x2008, 0x200e, 0x200f, 0x2012, 0x2002, 0x2004,
    0x2007, 0x2009, 0x2011, 0x2013, 0x2016, 0x1055, 0x1069, 0x106f, 0x1232, 0x1233,
    0x1245, 0x124c, 0x1253, 0x1254, 0x125f, 0x2202, 0x2204, 0x2206, 0x2207, 0x2208, 0x2209,
    0x220a, 0x220b, 0x220c, 0x220d, 0x220e, 0x220f, 0x2210, 0x2211, 0x2212, 0x2213, 0x2218, 0x0035,
    0x2219, 0x221a, 0x221d, 0x221e, 0x2225, 0x1218, 0x1254, 0x124c, 0x1240, 0x1210,
    0x1245, 0x1253, 0x119c, 0x1458, 0x1240, 0x1403,
}
EBCDIC_TEXT = {0x115e, 0x116d, 0x1147, 0x115a, 0x2110, 0x112e, 0x2103, 0x210f, 0x2104, 0x2125,
               0x2120, 0x2138, 0x211f, 0x2102, 0x2105, 0x2112, 0x2101, 0x0010, 0x2137,
               0x1153, 0x2121}


def name(cp):
    return _CP.get(cp, '?%04X' % cp)


def text(b):
    """Best-effort printable rendering: EBCDIC 500 and latin-1/UTF-8."""
    try:
        e = b.decode('cp500')
    except Exception:
        e = ''
    a = b.decode('latin-1')
    pe = sum(c.isprintable() and c not in '\x7f' for c in e)
    pa = sum(32 <= ord(c) < 127 for c in a)
    if pe > pa:
        return 'ebcdic:' + repr(e)
    return 'ascii:' + repr(a)


def decode_ddm(buf, depth=0, out=None):
    out = out if out is not None else []
    pos = 0
    while pos + 4 <= len(buf):
        ln, cp = struct.unpack('>HH', buf[pos:pos + 4])
        if ln == 0x8004 or ln < 4:  # extended length / bad
            out.append('  ' * depth + 'raw %s' % buf[pos:].hex())
            return out
        data = buf[pos + 4:pos + ln]
        ind = '  ' * depth
        if cp == 0x1404:
            prs = ['%s=%d' % (name(int.from_bytes(data[i:i+2], 'big')), int.from_bytes(data[i+2:i+4], 'big')) for i in range(0, len(data) - 3, 4)]
            out.append('%sMGRLVLLS(1404) %s' % (ind, ' '.join(prs)))
        elif cp == 0x2113 and len(data) >= 64:
            enc = 'cp037' if data[0] >= 0x40 and data[0] != 0x44 or data[0] in (0xc4, 0xd5) else 'latin-1'
            if len(data) in (64, 68):
                parts = [data[0:18], data[18:36], data[36:54]]
                tok, sec = data[54:62], data[62:64]
            else:
                parts = [data]
                tok, sec = b'', data[-2:]
            def dec(b):
                e = b.decode('cp037')
                return e if e.strip().isprintable() and any(c.isalpha() for c in e) else b.decode('latin-1')
            out.append('%sPKGNAMCSN(2113) rdb=%r coll=%r pkg=%r token=%s section=%d' % (ind, dec(parts[0]).strip(), dec(parts[1]).strip() if len(parts) > 1 else '', dec(parts[2]).strip() if len(parts) > 2 else '', tok.hex(), int.from_bytes(sec, 'big')))
        elif cp in COLLECTIONS and depth < 3 and len(data) >= 4:
            out.append('%s%s(%04X) len=%d' % (ind, name(cp), cp, ln))
            decode_ddm(data, depth + 1, out)
        else:
            s = data.hex()
            extra = ''
            if 0 < len(data) <= 300:
                extra = '  ' + text(data)
            out.append('%s%s(%04X) len=%d %s%s' % (ind, name(cp), cp, ln, s if len(s) <= 1200 else s[:1200] + '...', extra))
        pos += ln
    if pos < len(buf):
        out.append('  ' * depth + 'trailing %s' % buf[pos:].hex())
    return out


class DssStream:
    """Accumulate bytes for one direction and yield decoded DSS lines."""

    def __init__(self):
        self.buf = b''

    def feed(self, data):
        self.buf += data
        lines = []
        while len(self.buf) >= 6:
            ln = struct.unpack('>H', self.buf[:2])[0]
            if self.buf[2] != 0xD0:
                lines.append('NON-DSS %d bytes: %s' % (len(self.buf), self.buf[:200].hex()))
                self.buf = b''
                break
            cont = bool(ln & 0x8000)
            ln &= 0x7FFF
            if len(self.buf) < ln:
                break
            frame, self.buf = self.buf[:ln], self.buf[ln:]
            fmt, corr = frame[3], struct.unpack('>H', frame[4:6])[0]
            typ = fmt & 0x0F
            tname = {1: 'RQSDSS', 2: 'RPYDSS', 3: 'OBJDSS', 4: 'CMNDSS', 5: 'RQSDSS-noreply'}.get(typ, str(typ))
            flags = []
            if fmt & 0x40: flags.append('chained')
            if fmt & 0x20: flags.append('cont-on-err')
            if fmt & 0x10: flags.append('same-corr')
            if cont: flags.append('DSS-CONTINUED')
            lines.append('DSS %s corr=%d len=%d %s' % (tname, corr, ln, ','.join(flags)))
            lines.extend('  ' + l for l in decode_ddm(frame[6:], 0))
        return lines
