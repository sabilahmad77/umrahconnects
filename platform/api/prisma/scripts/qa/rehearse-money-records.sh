#!/usr/bin/env bash
# Rehearses check-money-records.sql and correct-money-records.sql on a throwaway local database seeded with
# the old faults. It creates <database>_money_rehearsal next to TEST_DATABASE_URL and drops it again.
#   TEST_DATABASE_URL=postgresql://umrah@localhost:5432/umrah_connects_test prisma/scripts/qa/rehearse-money-records.sh
# TEST_APP_DATABASE_URL (the API's restricted login), when set, is used to prove that both scripts refuse it.
set -euo pipefail
export PGOPTIONS="-c client_min_messages=warning"
# The scripts go in through standard input, as the runbook runs them on the server.
cd "$(dirname "$0")/../../.."
: "${TEST_DATABASE_URL:?set TEST_DATABASE_URL to a local database owner}"
base="${TEST_DATABASE_URL%%\?*}"
[[ "$base" =~ ^postgres(ql)?://([^@/]*@)?(localhost|127\.0\.0\.1)(:[0-9]+)?/[a-z0-9_]+_test$ ]] || { echo "Refusing: TEST_DATABASE_URL must be a local *_test database." >&2; exit 1; }
name="${base##*/}_money_rehearsal"
db="${base%/*}/$name"
app="${TEST_APP_DATABASE_URL:+${TEST_APP_DATABASE_URL%/*}/$name}"
out="$(mktemp -d)"
admin() { psql -X -q -v ON_ERROR_STOP=1 "$base" -c "$1"; }
sql() { psql -X -q -At -v ON_ERROR_STOP=1 "$db" "$@"; }
trap 'admin "DROP DATABASE IF EXISTS $name" || true; rm -rf "$out"' EXIT
failed=0
ok() { echo "ok    $1"; }
no() { echo "FAIL  $1"; failed=1; }
is() { local got; got="$(sql -c "$2")"; if [ "$got" = "$3" ]; then ok "$1"; else no "$1: expected '$3', got '$got'"; fi; }

admin "DROP DATABASE IF EXISTS $name"
admin "CREATE DATABASE $name"
DATABASE_URL="$db" npx prisma migrate deploy > "$out/migrate.log" 2>&1 || { cat "$out/migrate.log"; exit 1; }

# Data as older releases left it: the safeguard index was skipped because duplicates existed.
sql <<'SQL' >/dev/null
DROP INDEX plugin_finance.invoices_one_live_customer_per_booking;
INSERT INTO core.tenants (id, slug, name, type, email, country, updated_at)
  SELECT '00000000-0000-4000-8000-000000000001', 'rehearsal', 'Rehearsal', (enum_range(NULL::core."TenantType"))[1], 'rehearsal@example.test', 'SA', now();
CREATE FUNCTION tid() RETURNS uuid LANGUAGE sql AS $$ SELECT '00000000-0000-4000-8000-000000000001'::uuid $$;
CREATE FUNCTION b(ref text, total bigint, paid bigint, st text DEFAULT 'PARTIALLY_PAID', cur text DEFAULT 'SAR', grp uuid DEFAULT NULL) RETURNS void LANGUAGE sql AS $$
  INSERT INTO plugin_booking.bookings (tenant_id, booking_ref, status, total_amount_cents, paid_amount_cents, currency, group_id, updated_at)
  VALUES (tid(), ref, st::plugin_booking."BookingStatus", total, paid, cur, grp, now()) $$;
CREATE FUNCTION i(ref text, booking text, total bigint, paid bigint, st text DEFAULT 'ISSUED', typ text DEFAULT 'CUSTOMER', cur text DEFAULT 'SAR', lines jsonb DEFAULT '[]') RETURNS void LANGUAGE sql AS $$
  INSERT INTO plugin_finance.invoices (tenant_id, invoice_ref, status, type, booking_id, issued_to_name, subtotal_cents, total_cents, paid_cents, currency, line_items, updated_at)
  VALUES (tid(), ref, st::plugin_finance."InvoiceStatus", typ, (SELECT id FROM plugin_booking.bookings WHERE booking_ref = booking), 'Rehearsal', total, total, paid, cur, lines, now()) $$;
CREATE FUNCTION p(k text, booking text, invoice text, amount bigint, gw text DEFAULT 'cash', cur text DEFAULT 'SAR', mins int DEFAULT 0, st text DEFAULT 'COMPLETED', gs text DEFAULT NULL) RETURNS void LANGUAGE sql AS $$
  INSERT INTO plugin_finance.payments (tenant_id, idempotency_key, booking_id, invoice_id, amount_cents, currency, gateway, status, gateway_status, paid_at, created_at, updated_at)
  VALUES (tid(), k, (SELECT id FROM plugin_booking.bookings WHERE booking_ref = booking), (SELECT id FROM plugin_finance.invoices WHERE invoice_ref = invoice),
          amount, cur, gw, st::plugin_finance."PaymentStatus", gs, now(), now() + make_interval(mins => mins), now()) $$;

-- Nothing wrong: must never be listed or touched.
SELECT b('OK-1', 1000, 500), i('OK-1', 'OK-1', 1000, 500, 'PARTIALLY_PAID'), p('ok-1', 'OK-1', 'OK-1', 500);
SELECT b('OK-2', 1000, 300);
SELECT b('OK-3', 1000, 400), i('OK-3', 'OK-3', 1000, 400, 'PARTIALLY_PAID'), p('ok-3', 'OK-3', 'OK-3', 400, 'stripe', 'SAR', 0, 'DISPUTED', 'DISPUTE_OPEN');
SELECT b('OK-4', 1000, 0, 'CONFIRMED'), i('OK-4', 'OK-4', 1000, 0, 'CANCELLED'), i('OK-4B', 'OK-4', 1000, 0);
-- A lower-case payment was not recognised, so the whole deposit was written again.
SELECT b('DEP-1', 1000, 500, 'PARTIALLY_PAID', 'sar'), p('dep-1', 'DEP-1', NULL, 500, 'cash', 'sar', -10), i('DEP-1', 'DEP-1', 1000, 500, 'PARTIALLY_PAID'), p('dep-1d', 'DEP-1', 'DEP-1', 500, 'booking_deposit');
-- The same, with 200 of real deposit in it.
SELECT b('DEP-2', 1000, 700), p('dep-2', 'DEP-2', NULL, 500, 'cash', 'sar', -10), i('DEP-2', 'DEP-2', 1000, 700, 'PARTIALLY_PAID'), p('dep-2d', 'DEP-2', 'DEP-2', 700, 'booking_deposit');
-- Money the invoice does not know about: never attached, and left on a cancelled invoice.
SELECT b('MOVE-1', 1000, 600), i('MOVE-1X', 'MOVE-1', 1000, 200, 'CANCELLED'), i('MOVE-1', 'MOVE-1', 1000, 0), p('move-1a', 'MOVE-1', NULL, 400), p('move-1b', 'MOVE-1', 'MOVE-1X', 200);
-- It does not fit the invoice: a person decides.
SELECT b('FULL-1', 1000, 1400, 'FULLY_PAID'), i('FULL-1', 'FULL-1', 1000, 1000, 'PAID'), p('full-1a', 'FULL-1', 'FULL-1', 1000), p('full-1b', 'FULL-1', NULL, 400);
-- Paying a supplier, or an invoice in another currency, raised the customer's paid total.
SELECT b('SUP-1', 1000, 700), i('SUP-1', 'SUP-1', 500, 500, 'PAID', 'VENDOR'), p('sup-1', 'SUP-1', 'SUP-1', 500);
SELECT b('CUR-1', 1000, 1000, 'FULLY_PAID'), i('CUR-1', 'CUR-1', 1000, 1000, 'PAID', 'CUSTOMER', 'USD'), p('cur-1', 'CUR-1', 'CUR-1', 1000, 'cash', 'USD');
-- The same, but the booking's total no longer contains it: a person decides.
SELECT b('SUP-2', 1000, 400), i('SUP-2', 'SUP-2', 500, 500, 'PAID', 'VENDOR'), p('sup-2', 'SUP-2', 'SUP-2', 500);
-- Invoice totals behind and ahead of their payments.
SELECT b('INV-1', 1000, 1000, 'FULLY_PAID'), i('INV-1', 'INV-1', 1000, 400, 'PARTIALLY_PAID'), p('inv-1', 'INV-1', 'INV-1', 1000);
SELECT b('INV-2', 1000, 1000, 'FULLY_PAID'), i('INV-2', 'INV-2', 1000, 900, 'PARTIALLY_PAID'), p('inv-2', 'INV-2', 'INV-2', 300);
-- A booking showing less than it was paid.
SELECT b('LESS-1', 1000, 100), p('less-1', 'LESS-1', NULL, 300);
-- Lines without a total.
SELECT i('ZERO-1', NULL, 0, 0, 'DRAFT', 'CUSTOMER', 'SAR', '[{"qty": 2, "unitPriceCents": 150}, {"quantity": 1, "unitPrice": 2.5}, {"total": 1}]');
SELECT i('ZERO-2', NULL, 0, 0, 'ISSUED', 'CUSTOMER', 'SAR', '[{"qty": 2, "unitPriceCents": 150}]');
-- Two live invoices.
SELECT b('TWO-1', 1000, 0, 'CONFIRMED'), i('TWO-1A', 'TWO-1', 1000, 0), i('TWO-1B', 'TWO-1', 1000, 0, 'DRAFT');
SELECT b('TWO-2', 1000, 0, 'CONFIRMED'), i('TWO-2A', 'TWO-2', 1000, 0), i('TWO-2B', 'TWO-2', 1000, 0, 'SENT');
SELECT b('GONE-1', 1000, 0, 'CANCELLED'), i('GONE-1', 'GONE-1', 1000, 0);
-- Held money, and a dispute that took more than was disputed.
SELECT p('held-1', NULL, NULL, 500, 'stripe', 'SAR', 0, 'DISPUTED', 'AMOUNT_MISMATCH');
SELECT p('lost-1', NULL, NULL, 500, 'stripe', 'SAR', 0, 'DISPUTED', 'DISPUTE_LOST');
UPDATE plugin_finance.payments SET chargeback_cents = 500 WHERE idempotency_key = 'lost-1';
INSERT INTO plugin_finance.payment_transactions (tenant_id, payment_id, type, provider, amount_cents)
  SELECT tid(), id, 'DISPUTE_OPENED', 'stripe', 200 FROM plugin_finance.payments WHERE idempotency_key = 'lost-1';
-- A group that lost count: two bookings hold a place, one was cancelled, one member joined.
INSERT INTO plugin_group_ops.trip_groups (id, tenant_id, name, capacity, enrolled_count, updated_at) VALUES ('00000000-0000-4000-8000-0000000000a1', tid(), 'Group', 40, 7, now());
INSERT INTO plugin_group_ops.group_members (group_id, user_id, role) VALUES
  ('00000000-0000-4000-8000-0000000000a1', gen_random_uuid(), 'OWNER'), ('00000000-0000-4000-8000-0000000000a1', gen_random_uuid(), 'MEMBER');
SELECT b('GRP-1', 1000, 0, 'CONFIRMED', 'SAR', '00000000-0000-4000-8000-0000000000a1'), b('GRP-2', 1000, 0, 'COMPLETED', 'SAR', '00000000-0000-4000-8000-0000000000a1'),
       b('GRP-3', 1000, 0, 'CANCELLED', 'SAR', '00000000-0000-4000-8000-0000000000a1');
SQL

check() { psql -X -q -At -F'|' "$db" < prisma/scripts/check-money-records.sql; }
correct() { psql -X -q -At -F'|' "$db" "$@" < prisma/scripts/correct-money-records.sql; }
state() { sql -c "SELECT md5(string_agg(t, '' ORDER BY t)) FROM (
  SELECT b::text t FROM plugin_booking.bookings b UNION ALL SELECT i::text FROM plugin_finance.invoices i UNION ALL SELECT p::text FROM plugin_finance.payments p
  UNION ALL SELECT x::text FROM plugin_finance.payment_transactions x UNION ALL SELECT a::text FROM audit.audit_logs a UNION ALL SELECT g::text FROM plugin_group_ops.trip_groups g) s"; }
tally() { cut -d'|' -f1,6 "$1" | grep -v '^= TOTAL' | sort | uniq -c | sed 's/^ *//'; }

before="$(state)"
check > "$out/before"
expected='1 booking shows less paid than its payments|by hand
1 booking shows more paid than its total|by hand
3 currency not in capitals|script
2 deposit counted twice|script
1 group places do not match|script
1 invoice total does not match its payments|by hand
1 invoice total does not match its payments|script
1 invoice total is zero but its lines are not|by hand
1 invoice total is zero but its lines are not|script
1 lost dispute may have been partial|by hand
1 money held until it is refunded|by hand
1 more than one live invoice|by hand
1 more than one live invoice|script
1 open invoice on a cancelled booking|by hand
1 payment missing from the invoice|by hand
4 payment missing from the invoice|script
1 payment on another invoice counted on the booking|by hand
2 payment on another invoice counted on the booking|script
1 safeguard missing|by hand'
if diff <(printf '%s\n' "$expected") <(tally "$out/before"); then ok "the check lists every seeded fault once"; else no "the check does not list the seeded faults"; fi
if grep -q 'OK-' "$out/before"; then no "the check lists records with nothing wrong"; else ok "the check leaves correct records out"; fi

correct > "$out/preview"
if grep -q 'NOTHING WAS SAVED' "$out/preview"; then ok "the correction shows its changes first"; else no "no preview"; fi
if [ "$(state)" = "$before" ]; then ok "neither the check nor the preview changed anything"; else no "the check or the preview changed records"; fi
if correct -v apply=wrongcode > "$out/wrong" 2>&1; then no "a wrong code was accepted"; else ok "a wrong code is refused"; fi
if [ "$(state)" = "$before" ]; then ok "a refused run changed nothing"; else no "a refused run changed records"; fi
if [ -n "$app" ]; then
  for f in check correct; do
    if psql -X -q "$app" -f "prisma/scripts/$f-money-records.sql" > "$out/app" 2>&1; then no "$f ran as the restricted login"; else ok "$f refuses the restricted login"; fi
  done
fi
code="$(sed -n 's/.*apply=//p' "$out/preview")"

# Something changed since the preview: the same code must not go through.
sql -c "SELECT i('LATE-1', NULL, 0, 0, 'DRAFT', 'CUSTOMER', 'SAR', '[{\"total\": 9}]')" >/dev/null
if correct -v apply="$code" > "$out/late" 2>&1; then no "saved changes nobody was shown"; else ok "refuses when the changes are no longer the ones shown"; fi
sql -c "DELETE FROM plugin_finance.invoices WHERE invoice_ref = 'LATE-1'"
if [ "$(state)" = "$before" ]; then ok "still nothing changed"; else no "records changed"; fi

correct -v apply="$code" > "$out/applied"
if grep -q '^SAVED' "$out/applied"; then ok "the shown changes are saved with their code"; else no "not saved: $(tail -1 "$out/applied")"; fi

money="SELECT string_agg(v, ' ' ORDER BY v) FROM (SELECT b.booking_ref || ':' || b.paid_amount_cents || ':' || b.status v FROM plugin_booking.bookings b WHERE b.booking_ref = ANY(ARRAY"
bills="SELECT string_agg(v, ' ' ORDER BY v) FROM (SELECT i.invoice_ref || ':' || i.paid_cents || '/' || i.total_cents || ':' || i.status v FROM plugin_finance.invoices i WHERE i.invoice_ref = ANY(ARRAY"
is "bookings hold the right paid amount" "$money['OK-1','OK-2','OK-3','DEP-1','DEP-2','MOVE-1','SUP-1','CUR-1'])) s" \
  "CUR-1:0:CONFIRMED DEP-1:500:PARTIALLY_PAID DEP-2:700:PARTIALLY_PAID MOVE-1:600:PARTIALLY_PAID OK-1:500:PARTIALLY_PAID OK-2:300:PARTIALLY_PAID OK-3:400:PARTIALLY_PAID SUP-1:200:PARTIALLY_PAID"
is "invoices hold the right totals" "$bills['OK-1','OK-3','DEP-1','DEP-2','MOVE-1','MOVE-1X','SUP-1','CUR-1','INV-1','ZERO-1','TWO-1A','TWO-1B'])) s" \
  "CUR-1:1000/1000:PAID DEP-1:500/1000:PARTIALLY_PAID DEP-2:700/1000:PARTIALLY_PAID INV-1:1000/1000:PAID MOVE-1:600/1000:PARTIALLY_PAID MOVE-1X:0/1000:CANCELLED OK-1:500/1000:PARTIALLY_PAID OK-3:400/1000:PARTIALLY_PAID SUP-1:500/500:PAID TWO-1A:0/1000:ISSUED TWO-1B:0/1000:CANCELLED ZERO-1:0/650:DRAFT"
is "what a person must decide is untouched" "$bills['FULL-1','INV-2','SUP-2','ZERO-2','TWO-2A','TWO-2B','GONE-1'])) s" \
  "FULL-1:1000/1000:PAID GONE-1:0/1000:ISSUED INV-2:900/1000:PARTIALLY_PAID SUP-2:500/500:PAID TWO-2A:0/1000:ISSUED TWO-2B:0/1000:SENT ZERO-2:0/0:ISSUED"
is "the group has three places taken" "SELECT enrolled_count FROM plugin_group_ops.trip_groups" 3
is "every change is in the audit log" "SELECT count(*) = $(sed -n 's/^SAVED \([0-9]*\).*/\1/p' "$out/applied") FROM audit.audit_logs WHERE metadata->>'source' = 'correct-money-records.sql'" t
is "no record without a fault was changed" "SELECT count(*) FROM audit.audit_logs a WHERE a.resource_id IN (
  SELECT id::text FROM plugin_booking.bookings WHERE booking_ref LIKE 'OK-%' UNION SELECT id::text FROM plugin_finance.invoices WHERE invoice_ref LIKE 'OK-%'
  UNION SELECT id::text FROM plugin_finance.payments WHERE idempotency_key LIKE 'ok-%')" 0

check > "$out/after"
if diff <(grep '|by hand$' "$out/before") <(grep '|by hand$' "$out/after") >/dev/null; then ok "the rows for a person are the same as before"; else no "the rows for a person changed"; diff "$out/before" "$out/after" || true; fi
if grep -q '|script$' "$out/after"; then no "faults are left: $(grep '|script$' "$out/after")"; else ok "nothing is left for the script"; fi
if correct | grep -q 'nothing to correct'; then ok "running it again changes nothing"; else no "a second run finds changes"; fi

[ "$failed" = 0 ] && echo "All passed." || { echo "Something failed."; exit 1; }
