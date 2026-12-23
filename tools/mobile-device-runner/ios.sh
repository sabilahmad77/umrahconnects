#!/bin/sh
# ios.sh start|quit | step step ... : iPhone steps through the runner. UDID env picks the device.
R="$(cd "$(dirname "$0")" && pwd)"; D=$R/iosdrv; U=${UDID:-FE6E2DDD-596B-4E47-ABB0-B0ECF082FFD5}
if [ "$1" = start ]; then
  rm -f $D/ready $D/cmd.txt $D/out.txt
  nohup xcodebuild test-without-building -project $D/Drv.xcodeproj -scheme Drv -destination "id=$U" -derivedDataPath $D/dd > $R/logs/iosdrv.log 2>&1 &
  i=0; while [ ! -f $D/ready ] && [ $i -lt 90 ]; do sleep 2; i=$((i+1)); done; [ -f $D/ready ] && echo ready || tail -5 $R/logs/iosdrv.log; exit
fi
rm -f $D/out.txt
for s in "$@"; do [ "$s" = pw ] && s="fill:Password=$(sed -n 's/^DEMO_PASSWORD=//p' $R/../platform/api/.env)"; printf '%s\n' "$s"; done > $D/cmd.tmp; mv $D/cmd.tmp $D/cmd.txt
i=0; while [ ! -f $D/out.txt ] && [ $i -lt 700 ]; do sleep 0.3; i=$((i+1)); done; cat $D/out.txt 2>/dev/null || echo "no answer"
