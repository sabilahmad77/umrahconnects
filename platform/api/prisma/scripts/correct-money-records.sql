-- Corrects the rows check-money-records.sql marks "script". Run it as the database owner, after a
-- backup and with nobody working in the app.
--
-- 1. See the changes. Nothing is kept:
--      psql -X -v ON_ERROR_STOP=1 -f prisma/scripts/correct-money-records.sql
-- 2. Save exactly those changes, with the code the first run printed:
--      psql -X -v ON_ERROR_STOP=1 -v apply=<code> -f prisma/scripts/correct-money-records.sql
--
-- The second run stops without saving anything if the changes are no longer the ones shown.
-- No payment is sent or refunded; only our own records change. Every saved change is written to
-- the audit log with its old and new values, and payment changes to the payment ledger as well.
-- Repeating it is harmless: corrected rows are not found again.
\set QUIET on
\set ON_ERROR_STOP on
\pset pager off
\if :{?apply}
\else
  \set apply ''
\endif
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '5min';

DO $$
BEGIN
  IF row_security_active('plugin_finance.payments') OR row_security_active('plugin_finance.invoices')
     OR row_security_active('plugin_booking.bookings') THEN
    RAISE EXCEPTION 'Run this as a superuser or a BYPASSRLS owner: % cannot see every record', current_user;
  END IF;
END $$;

-- Nobody changes these records between reading and correcting them; reading stays possible.
LOCK TABLE plugin_booking.bookings, plugin_finance.invoices, plugin_finance.payments,
  plugin_group_ops.trip_groups, plugin_group_ops.group_members IN SHARE ROW EXCLUSIVE MODE;

CREATE TEMP TABLE changes (
  seq int GENERATED ALWAYS AS IDENTITY, reason text NOT NULL, tenant_id uuid, record text NOT NULL,
  id uuid NOT NULL, reference text NOT NULL, before jsonb NOT NULL, after jsonb NOT NULL
) ON COMMIT DROP;

CREATE TEMP VIEW pay AS
  SELECT p.*, p.amount_cents - p.refunded_cents - p.chargeback_cents AS net,
         (p.status IN ('COMPLETED', 'PARTIALLY_REFUNDED')) AS settled,
         (p.status IN ('COMPLETED', 'PARTIALLY_REFUNDED')
           OR (p.status = 'DISPUTED' AND p.gateway_status = 'DISPUTE_OPEN' AND p.paid_at IS NOT NULL)) AS counts,
         i.type AS inv_type, i.status AS inv_status, i.currency AS inv_currency,
         b.currency AS b_currency,
         (b.id IS NOT NULL AND i.id IS NOT NULL
           AND (i.type <> 'CUSTOMER' OR i.currency <> b.currency)) AS wrong_booking
    FROM plugin_finance.payments p
    LEFT JOIN plugin_finance.invoices i ON i.id = p.invoice_id
    LEFT JOIN plugin_booking.bookings b ON b.id = p.booking_id;

CREATE TEMP VIEW live AS
  SELECT i.*, count(*) OVER (PARTITION BY tenant_id, booking_id) AS lives
    FROM plugin_finance.invoices i
   WHERE booking_id IS NOT NULL AND type = 'CUSTOMER' AND status NOT IN ('VOID', 'CANCELLED');

CREATE TEMP VIEW book AS
  SELECT b.*, coalesce(m.counted, 0) AS counted, coalesce(m.wrong, 0) AS wrong
    FROM plugin_booking.bookings b
    LEFT JOIN (SELECT booking_id,
                      sum(net) FILTER (WHERE counts AND NOT wrong_booking AND currency = b_currency) AS counted,
                      sum(net) FILTER (WHERE counts AND wrong_booking) AS wrong
                 FROM pay GROUP BY 1) m ON m.booking_id = b.id;

-- 1. Currency codes in capitals.
WITH u AS (UPDATE plugin_booking.bookings r SET currency = upper(r.currency), updated_at = now() FROM plugin_booking.bookings o
            WHERE o.id = r.id AND r.currency <> upper(r.currency) RETURNING r.*, o.currency AS was)
INSERT INTO changes (reason, tenant_id, record, id, reference, before, after)
SELECT 'currency not in capitals', tenant_id, 'booking', id, booking_ref, jsonb_build_object('currency', was), jsonb_build_object('currency', currency) FROM u ORDER BY u.id;
WITH u AS (UPDATE plugin_finance.invoices r SET currency = upper(r.currency), updated_at = now() FROM plugin_finance.invoices o
            WHERE o.id = r.id AND r.currency <> upper(r.currency) RETURNING r.*, o.currency AS was)
INSERT INTO changes (reason, tenant_id, record, id, reference, before, after)
SELECT 'currency not in capitals', tenant_id, 'invoice', id, invoice_ref, jsonb_build_object('currency', was), jsonb_build_object('currency', currency) FROM u ORDER BY u.id;
WITH u AS (UPDATE plugin_finance.payments r SET currency = upper(r.currency), updated_at = now() FROM plugin_finance.payments o
            WHERE o.id = r.id AND r.currency <> upper(r.currency) RETURNING r.*, o.currency AS was)
INSERT INTO changes (reason, tenant_id, record, id, reference, before, after)
SELECT 'currency not in capitals', tenant_id, 'payment', id, id::text, jsonb_build_object('currency', was), jsonb_build_object('currency', currency) FROM u ORDER BY u.id;

-- 2. Empty drafts beside the one invoice the customer was sent.
WITH extra AS (
  SELECT l.id FROM live l
   WHERE l.lives > 1 AND l.status = 'DRAFT'
     AND (SELECT count(*) FROM live o WHERE o.tenant_id = l.tenant_id AND o.booking_id = l.booking_id AND o.status <> 'DRAFT') = 1
     AND NOT EXISTS (SELECT 1 FROM live o WHERE o.tenant_id = l.tenant_id AND o.booking_id = l.booking_id AND o.status = 'DRAFT'
                        AND (o.paid_cents <> 0 OR EXISTS (SELECT 1 FROM plugin_finance.payments p WHERE p.invoice_id = o.id)))
), u AS (UPDATE plugin_finance.invoices i SET status = 'CANCELLED', updated_at = now() FROM extra e WHERE e.id = i.id RETURNING i.*)
INSERT INTO changes (reason, tenant_id, record, id, reference, before, after)
SELECT 'empty draft beside the live invoice', tenant_id, 'invoice', id, invoice_ref, '{"status": "DRAFT"}', '{"status": "CANCELLED"}' FROM u ORDER BY u.id;

-- Settled booking money that is not on the booking's only live invoice.
CREATE TEMP TABLE unplaced ON COMMIT DROP AS
  SELECT p.id, p.tenant_id, p.booking_id, p.invoice_id AS from_invoice, l.id AS to_invoice, p.net, p.created_at, p.currency, p.gateway
    FROM pay p JOIN live l ON l.booking_id = p.booking_id AND l.tenant_id = p.tenant_id AND l.lives = 1 AND l.currency = p.currency
   WHERE p.settled AND p.net > 0 AND p.listing_booking_id IS NULL
     AND (p.invoice_id IS NULL OR (p.inv_type = 'CUSTOMER' AND p.inv_status IN ('VOID', 'CANCELLED') AND p.inv_currency = p.currency));

-- A deposit written again although exactly those earlier payments already covered it.
CREATE TEMP TABLE deposit ON COMMIT DROP AS
  SELECT d.id, d.tenant_id, d.invoice_id, d.amount_cents, d.currency, b.counted - b.paid_amount_cents AS surplus
    FROM pay d JOIN book b ON b.id = d.booking_id
   WHERE d.gateway = 'booking_deposit' AND d.status = 'COMPLETED' AND d.refunded_cents = 0 AND d.chargeback_cents = 0
     AND NOT d.wrong_booking AND b.counted > b.paid_amount_cents AND b.counted - b.paid_amount_cents <= d.amount_cents
     AND (SELECT count(*) FROM pay o WHERE o.booking_id = d.booking_id AND o.gateway = 'booking_deposit' AND o.settled) = 1
     AND b.counted - b.paid_amount_cents =
         (SELECT sum(u.net) FROM unplaced u WHERE u.booking_id = d.booking_id AND u.to_invoice = d.invoice_id AND u.created_at < d.created_at);

-- An invoice that the moved money would overfill is left for a person.
CREATE TEMP TABLE moving ON COMMIT DROP AS
  SELECT u.* FROM unplaced u JOIN plugin_finance.invoices i ON i.id = u.to_invoice
   WHERE (SELECT coalesce(sum(p.net), 0) FROM pay p WHERE p.invoice_id = i.id AND p.counts)
         + (SELECT sum(x.net) FROM unplaced x WHERE x.to_invoice = i.id)
         - coalesce((SELECT sum(d.surplus) FROM deposit d WHERE d.invoice_id = i.id), 0) <= i.total_cents;
DELETE FROM deposit d WHERE NOT EXISTS (SELECT 1 FROM moving m WHERE m.to_invoice = d.invoice_id);

-- How much each invoice's paid total moves in steps 3 and 4.
CREATE TEMP TABLE shift ON COMMIT DROP AS
  SELECT invoice_id AS id, sum(cents) AS cents FROM (
    SELECT invoice_id, -surplus AS cents FROM deposit
    UNION ALL SELECT to_invoice, net FROM moving
    UNION ALL SELECT from_invoice, -net FROM moving WHERE from_invoice IS NOT NULL) s GROUP BY 1;

-- 3. Deposits counted twice: our bookkeeping entry shrinks, or stops counting when nothing is left of it.
WITH u AS (
  UPDATE plugin_finance.payments p
     SET amount_cents = CASE WHEN d.surplus < d.amount_cents THEN d.amount_cents - d.surplus ELSE p.amount_cents END,
         status = CASE WHEN d.surplus < d.amount_cents THEN p.status ELSE 'FAILED' END,
         failed_at = CASE WHEN d.surplus < d.amount_cents THEN p.failed_at ELSE now() END,
         failure_reason = CASE WHEN d.surplus < d.amount_cents THEN p.failure_reason ELSE 'Entered twice: already covered by earlier payments' END,
         updated_at = now()
    FROM deposit d WHERE d.id = p.id RETURNING p.*, d.amount_cents AS was
)
INSERT INTO changes (reason, tenant_id, record, id, reference, before, after)
SELECT 'deposit counted twice', tenant_id, 'payment', id, id::text, jsonb_build_object('amountCents', was, 'status', 'COMPLETED'),
       jsonb_build_object('amountCents', amount_cents, 'status', status) FROM u ORDER BY u.id;

-- 4. Payments put on the invoice they pay.
WITH u AS (UPDATE plugin_finance.payments p SET invoice_id = m.to_invoice, updated_at = now() FROM moving m WHERE m.id = p.id RETURNING p.*, m.from_invoice)
INSERT INTO changes (reason, tenant_id, record, id, reference, before, after)
SELECT 'payment missing from the invoice', tenant_id, 'payment', id, id::text, jsonb_build_object('invoiceId', from_invoice),
       jsonb_build_object('invoiceId', invoice_id) FROM u ORDER BY u.id;

-- 5. Supplier and other-currency payments taken off the booking they were wrongly counted on.
CREATE TEMP TABLE unlink ON COMMIT DROP AS
  SELECT id, wrong, paid_amount_cents, status, total_amount_cents, tenant_id, booking_ref FROM book b
   WHERE b.paid_amount_cents - b.wrong >= b.counted
     AND EXISTS (SELECT 1 FROM pay p WHERE p.booking_id = b.id AND p.wrong_booking);
WITH u AS (UPDATE plugin_finance.payments p SET booking_id = NULL, updated_at = now()
             FROM pay w JOIN unlink x ON x.id = w.booking_id WHERE w.id = p.id AND w.wrong_booking RETURNING p.*, x.id AS was)
INSERT INTO changes (reason, tenant_id, record, id, reference, before, after)
SELECT 'payment on another invoice counted on the booking', tenant_id, 'payment', id, id::text, jsonb_build_object('bookingId', was), '{"bookingId": null}' FROM u ORDER BY u.id;
WITH u AS (
  UPDATE plugin_booking.bookings b
     SET paid_amount_cents = x.paid_amount_cents - x.wrong, updated_at = now(),
         status = CASE WHEN b.status NOT IN ('DRAFT', 'CONFIRMED', 'PARTIALLY_PAID', 'FULLY_PAID') THEN b.status
                       WHEN b.total_amount_cents > 0 AND x.paid_amount_cents - x.wrong >= b.total_amount_cents THEN 'FULLY_PAID'
                       WHEN x.paid_amount_cents - x.wrong > 0 THEN 'PARTIALLY_PAID'
                       WHEN b.status IN ('PARTIALLY_PAID', 'FULLY_PAID') THEN 'CONFIRMED' ELSE b.status END
    FROM unlink x WHERE x.id = b.id AND x.wrong <> 0 RETURNING b.*, x.paid_amount_cents AS was, x.status AS was_status)
INSERT INTO changes (reason, tenant_id, record, id, reference, before, after)
SELECT 'payment on another invoice counted on the booking', tenant_id, 'booking', id, booking_ref,
       jsonb_build_object('paidCents', was, 'status', was_status), jsonb_build_object('paidCents', paid_amount_cents, 'status', status) FROM u ORDER BY u.id;

-- 6. Invoice totals: the money moved above, then invoices showing less than their payments.
CREATE TEMP TABLE totals ON COMMIT DROP AS
  SELECT i.id, i.paid_cents AS was, i.status AS was_status, i.total_cents, i.paid_at AS was_paid_at,
         greatest(i.paid_cents + coalesce(s.cents, 0), coalesce(r.received, 0), 0)::bigint AS paid
    FROM plugin_finance.invoices i
    LEFT JOIN shift s ON s.id = i.id
    LEFT JOIN (SELECT invoice_id, sum(net) AS received FROM pay WHERE counts GROUP BY 1) r ON r.invoice_id = i.id
   WHERE i.paid_cents <> greatest(i.paid_cents + coalesce(s.cents, 0), coalesce(r.received, 0), 0);
WITH n AS (
  SELECT *, CASE WHEN was_status IN ('DRAFT', 'VOID', 'CANCELLED') THEN was_status
                 WHEN paid <= 0 THEN CASE WHEN was_status IN ('PAID', 'PARTIALLY_PAID') THEN 'ISSUED' ELSE was_status END
                 WHEN paid >= total_cents THEN 'PAID' ELSE 'PARTIALLY_PAID' END AS status FROM totals
), u AS (UPDATE plugin_finance.invoices i SET paid_cents = n.paid, status = n.status, updated_at = now(),
                paid_at = CASE WHEN n.status = 'PAID' THEN coalesce(i.paid_at, now())
                               WHEN n.was_status = 'PAID' THEN NULL ELSE i.paid_at END
           FROM n WHERE n.id = i.id RETURNING i.*, n.was, n.was_status)
INSERT INTO changes (reason, tenant_id, record, id, reference, before, after)
SELECT 'invoice total does not match its payments', tenant_id, 'invoice', id, invoice_ref,
       jsonb_build_object('paidCents', was, 'status', was_status), jsonb_build_object('paidCents', paid_cents, 'status', status) FROM u ORDER BY u.id;

-- 7. Draft invoices saved with lines and a total of zero.
WITH l AS (
  SELECT i.id, sum(c.cents) AS cents FROM plugin_finance.invoices i
   CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(i.line_items) = 'array' THEN i.line_items ELSE '[]' END) e
   CROSS JOIN LATERAL (SELECT
     CASE WHEN jsonb_typeof(e->'unitPriceCents') = 'number' THEN (e->>'unitPriceCents')::numeric
          WHEN jsonb_typeof(e->'unitPrice') = 'number' THEN (e->>'unitPrice')::numeric * 100 END AS unit,
     CASE WHEN jsonb_typeof(e->'qty') = 'number' THEN (e->>'qty')::numeric
          WHEN jsonb_typeof(e->'quantity') = 'number' THEN (e->>'quantity')::numeric ELSE 1 END AS qty,
     CASE WHEN jsonb_typeof(e->'totalCents') = 'number' THEN (e->>'totalCents')::numeric
          WHEN jsonb_typeof(e->'total') = 'number' THEN (e->>'total')::numeric * 100 END AS total) v
   CROSS JOIN LATERAL (SELECT round(coalesce(v.unit * v.qty, v.total)) AS cents) c
   WHERE i.status = 'DRAFT' AND i.total_cents = 0 AND i.subtotal_cents = 0 AND i.tax_cents = 0 AND i.discount_cents = 0
     AND i.paid_cents = 0 AND NOT EXISTS (SELECT 1 FROM pay p WHERE p.invoice_id = i.id AND p.counts AND p.net <> 0)
   GROUP BY i.id HAVING bool_and(c.cents IS NOT NULL) AND sum(c.cents) > 0
), u AS (UPDATE plugin_finance.invoices i SET subtotal_cents = l.cents, total_cents = l.cents, updated_at = now() FROM l WHERE l.id = i.id RETURNING i.*)
INSERT INTO changes (reason, tenant_id, record, id, reference, before, after)
SELECT 'invoice total is zero but its lines are not', tenant_id, 'invoice', id, invoice_ref, '{"totalCents": 0}', jsonb_build_object('totalCents', total_cents) FROM u ORDER BY u.id;

-- 8. Group places: one for each booking that still holds one and each active member who is not the owner.
WITH g AS (
  SELECT g.id, g.enrolled_count AS was,
         (SELECT count(*) FROM plugin_booking.bookings b WHERE b.group_id = g.id AND b.tenant_id = g.tenant_id AND b.status NOT IN ('CANCELLED', 'REFUNDED'))
         + (SELECT count(*) FROM plugin_group_ops.group_members m WHERE m.group_id = g.id AND m.status = 'ACTIVE' AND m.role <> 'OWNER') AS taken
    FROM plugin_group_ops.trip_groups g
   WHERE (SELECT count(*) FROM plugin_group_ops.group_members m WHERE m.group_id = g.id AND m.role = 'OWNER') <= 1
), u AS (UPDATE plugin_group_ops.trip_groups t SET enrolled_count = g.taken, updated_at = now() FROM g WHERE g.id = t.id AND g.taken <> g.was RETURNING t.*, g.was)
INSERT INTO changes (reason, tenant_id, record, id, reference, before, after)
SELECT 'group places do not match', tenant_id, 'group', id, id::text, jsonb_build_object('enrolledCount', was), jsonb_build_object('enrolledCount', enrolled_count) FROM u ORDER BY u.id;

INSERT INTO plugin_finance.payment_transactions (tenant_id, payment_id, provider, type, amount_cents, currency, status, message, payload)
SELECT p.tenant_id, p.id, p.gateway, 'RECORD_CORRECTED', p.amount_cents, p.currency, 'CORRECTED', c.reason, jsonb_build_object('before', c.before, 'after', c.after)
  FROM changes c JOIN plugin_finance.payments p ON p.id = c.id WHERE c.record = 'payment';
INSERT INTO audit.audit_logs (tenant_id, action, namespace, resource, resource_id, before_state, after_state, metadata)
SELECT tenant_id, 'UPDATE', 'finance', record, id::text, before, after, jsonb_build_object('source', 'correct-money-records.sql', 'reason', reason) FROM changes;

SELECT reason, tenant_id AS organization, record, reference, before, after FROM changes ORDER BY seq;
SELECT count(*) AS changes, left(md5(coalesce(string_agg(concat_ws('|', reason, record, id, before, after), E'\n' ORDER BY reason, record, id), '')), 12) AS code
  FROM changes \gset
SELECT :changes = 0 AS nothing, :'apply' = '' AS preview, :'apply' = :'code' AS same \gset

\if :nothing
  ROLLBACK;
  \echo 'There is nothing to correct.'
\elif :preview
  ROLLBACK;
  \echo NOTHING WAS SAVED. These are the :changes changes it would make. To save exactly these, add: -v apply=:code
\elif :same
  COMMIT;
  \echo SAVED :changes changes. Run check-money-records.sql again to see what is left.
\else
  DO $$ BEGIN RAISE EXCEPTION 'NOTHING WAS SAVED. The changes are not the ones that were shown for that code. Run it without apply and read them again.'; END $$;
\endif
