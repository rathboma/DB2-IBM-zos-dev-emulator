#!/bin/bash
# usage: run_q.sh NAME PORT "fakehost args" sql...
N=$1; P=$2; A=$3; shift 3
cd /tmp/cli-work; rm -f logs/$N.txt
python3 -I tools/fakehost.py $P logs/$N.txt $A > logs/$N.err 2>&1 &
FP=$!; sleep 0.7
DB2CLIINIPATH=/tmp/cli-work/cfg timeout 60 ./venv/bin/python -I tools/client_q.py $P DSNLOC1 "$@" > logs/$N.out 2>&1
echo "exit $?" >> logs/$N.out; sleep 0.3; kill $FP
