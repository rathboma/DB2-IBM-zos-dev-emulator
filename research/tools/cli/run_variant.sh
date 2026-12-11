#!/bin/bash
# usage: run_variant.sh NAME PORT [fakehost args...]
N=$1; P=$2; shift 2
cd /tmp/cli-work
rm -f logs/$N.txt
python3 -I tools/fakehost.py $P logs/$N.txt "$@" > logs/$N.err 2>&1 &
FP=$!
sleep 0.7
DB2CLIINIPATH=/tmp/cli-work/cfg timeout 60 ./venv/bin/python -I tools/client_luw.py $P DSNLOC1 "$EXTRA" > logs/$N.out 2>&1
sleep 0.3
kill $FP
