import sys, os
sys.path.insert(0, os.path.dirname(__file__))
from ddm import DssStream
st = {}
for line in open(sys.argv[1]):
    if line.startswith('['):
        tag = 'C->S' if 'C->S' in line else 'S->C'
        print(line.rstrip())
    elif line.startswith('  hex '):
        s = st.setdefault(tag, DssStream())
        for l in s.feed(bytes.fromhex(line[6:].strip())):
            print('  ' + l)
    elif line.startswith('==='):
        st = {}; print(line.rstrip())
