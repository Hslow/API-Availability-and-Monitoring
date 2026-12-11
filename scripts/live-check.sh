#!/bin/bash
# Runs the live end-to-end test against a RUNNING backend + MySQL (see README "Live end-to-end test").
# Computes the expected numbers straight from MySQL, then runs the dashboard's live test with them.
# Needs: the mysql command-line client, python3, and a backend on LIVE_BACKEND_URL (default http://localhost:3000).
set -e
SOCK_ARG=${MYSQL_SOCKET:+--socket=$MYSQL_SOCKET}
MYSQL="mysql $SOCK_ARG -u${MYSQL_USER:-root} ${MYSQL_PASSWORD:+-p$MYSQL_PASSWORD} -N monitoring"
TZNAME=${TEST_TZ:-Asia/Kuala_Lumpur}
q() { $MYSQL -e "$1"; }
eval "$(TZNAME=$TZNAME python3 - << 'PY'
import os, datetime as dt
from zoneinfo import ZoneInfo
tz = ZoneInfo(os.environ["TZNAME"])
today = dt.datetime.now(tz).date()
d1, d2 = today - dt.timedelta(days=10), today - dt.timedelta(days=3)
f = dt.datetime.combine(d1, dt.time(0,0,0), tz).astimezone(dt.timezone.utc)
t = dt.datetime.combine(d2, dt.time(23,59,59), tz).astimezone(dt.timezone.utc)
print(f"REPORT_FROM={d1}; REPORT_TO={d2}")
print(f"FROM_UTC='{f:%Y-%m-%d %H:%M:%S}'; TO_UTC='{t:%Y-%m-%d %H:%M:%S}'")
print(f"EXPECT_FROM_UTC_MS={int(f.timestamp()*1000)}; EXPECT_TO_UTC_MS={int(t.timestamp()*1000)+999}")
PY
)"
up() { q "SELECT ROUND(100*SUM(classification='success')/COUNT(*),2) FROM checks WHERE endpoint_id=2 AND timestamp >= UTC_TIMESTAMP() - INTERVAL $1"; }
export REPORT_FROM REPORT_TO EXPECT_FROM_UTC_MS EXPECT_TO_UTC_MS
export EXPECT_EP2_UPTIME_24H=$(up "24 HOUR") EXPECT_EP2_UPTIME_7D=$(up "7 DAY") EXPECT_EP2_UPTIME_30D=$(up "30 DAY")
export EXPECT_TOTAL_30D=$(q "SELECT COUNT(*) FROM checks WHERE timestamp >= UTC_TIMESTAMP() - INTERVAL 30 DAY")
export EXPECT_CSV_ROWS=$(q "SELECT COUNT(*) FROM checks WHERE endpoint_id IN (2,3) AND timestamp BETWEEN '$FROM_UTC' AND '$TO_UTC'")
echo "ground truth from MySQL: ep2 uptime 24h/7d/30d = $EXPECT_EP2_UPTIME_24H / $EXPECT_EP2_UPTIME_7D / $EXPECT_EP2_UPTIME_30D | 30d rows = $EXPECT_TOTAL_30D | CSV rows ($REPORT_FROM..$REPORT_TO) = $EXPECT_CSV_ROWS"
cd "$(dirname "$0")/../dashboard/client"
TZ=$TZNAME LIVE_BACKEND_URL=${LIVE_BACKEND_URL:-http://localhost:3000} npx vitest run src/live.integration.test.tsx
