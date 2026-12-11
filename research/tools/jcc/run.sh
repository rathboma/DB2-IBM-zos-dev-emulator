#!/bin/bash
# run.sh NAME PORT MODE "extra-jcc-props" fakehost-args...
name=$1; port=$2; mode=$3; extra=$4; shift 4
rm -f out/$name.*; mkdir -p out
python3 /tmp/jcc-work/fakehost.py $port out/$name.wire "$@" & pid=$!
sleep 0.7
timeout 60 java -cp ${JAR:-/tmp/jcc/jcc-12.1.5.0.jar}:/tmp/jcc-work${EXTRACP} ${JOPTS} -Dmode=$mode -Dpw=fakepw -Dextra="$extra" -Dtrace=/tmp/jcc-work/out/$name.trace ${PROBE:-Probe} jdbc:db2://127.0.0.1:$port/DSNLOC1 2>&1 | grep -v Picked
kill $pid
