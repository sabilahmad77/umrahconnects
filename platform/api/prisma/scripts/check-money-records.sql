-- Lists bookings, invoices and payments whose stored money does not add up. It changes nothing:
-- everything runs in one READ ONLY transaction. Run it after `prisma migrate deploy`, as the
-- database owner:
--   psql -X -v ON_ERROR_STOP=1 -f prisma/scripts/check-money-records.sql
--
-- "action" says what to do with a row:
--   script   correct-money-records.sql puts it right (it shows its changes first)
--   by hand  the records do not prove what is right; somebody has to look at it
-- No names or contact details are printed, only references and ids.
\set QUIET on
\set ON_ERROR_STOP on
\pset pager off
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '5min';

DO $$
BEGIN
  IF row_security_active('plugin_finance.payments') OR row_security_active('plugin_finance.invoices')
     OR row_security_active('plugin_booking.bookings') THEN
    RAISE EXCEPTION 'Run this as a superuser or a BYPASSRLS owner: % cannot see every record', current_user;
  END IF;
END $$;

WITH
pay AS (
  SELECT p.*, p.amount_cents - p.refunded_cents - p.chargeback_cents AS net,
         -- Money that counts as received: settled, or captured and under an open dispute.
         (p.status IN ('COMPLETED', 'PARTIALLY_REFUNDED')) AS settled,
         (p.status IN ('COMPLETED', 'PARTIALLY_REFUNDED')
           OR (p.status = 'DISPUTED' AND p.gateway_status = 'DISPUTE_OPEN' AND p.paid_at IS NOT NULL)) AS counts,
         i.type AS inv_type, i.status AS inv_status, i.currency AS inv_currency, i.invoice_ref,
         b.booking_ref, b.currency AS b_currency,
         -- Only a customer invoice in the booking's own currency raises the booking's paid total.
         (b.id IS NOT NULL AND i.id IS NOT NULL
           AND (i.type <> 'CUSTOMER' OR upper(i.currency) <> upper(b.currency))) AS wrong_booking
    FROM plugin_finance.payments p
    LEFT JOIN plugin_finance.invoices i ON i.id = p.invoice_id
    LEFT JOIN plugin_booking.bookings b ON b.id = p.booking_id
),
live AS (
  SELECT * FROM plugin_finance.invoices
   WHERE booking_id IS NOT NULL AND type = 'CUSTOMER' AND status NOT IN ('VOID', 'CANCELLED')
),
dup AS (
  SELECT l.tenant_id, l.booking_id, string_agg(l.invoice_ref || ' ' || l.status, ', ' ORDER BY l.created_at, l.id) AS refs,
         count(*) FILTER (WHERE l.status <> 'DRAFT') = 1
           AND bool_and(l.status <> 'DRAFT' OR (l.paid_cents = 0 AND NOT EXISTS
             (SELECT 1 FROM plugin_finance.payments p WHERE p.invoice_id = l.id))) AS empty_drafts
    FROM live l GROUP BY 1, 2 HAVING count(*) > 1
),
-- Settled booking money that is not on the booking's only live invoice, which asks for it again.
-- A duplicate that is only an empty draft goes first, so its booking has one live invoice too.
target AS (
  SELECT l.* FROM live l LEFT JOIN dup d ON d.booking_id = l.booking_id AND d.tenant_id = l.tenant_id
   WHERE d.booking_id IS NULL OR (d.empty_drafts AND l.status <> 'DRAFT')
),
unplaced AS (
  SELECT p.*, t.id AS to_invoice, t.invoice_ref AS to_ref
    FROM pay p JOIN target t ON t.booking_id = p.booking_id AND t.tenant_id = p.tenant_id AND upper(t.currency) = upper(p.currency)
   WHERE p.settled AND p.net > 0 AND p.listing_booking_id IS NULL
     AND (p.invoice_id IS NULL OR (p.inv_type = 'CUSTOMER' AND p.inv_status IN ('VOID', 'CANCELLED')
                                    AND upper(p.inv_currency) = upper(p.currency)))
),
book AS (
  SELECT b.*, coalesce(m.counted, 0) AS counted, coalesce(m.wrong, 0) AS wrong
    FROM plugin_booking.bookings b
    LEFT JOIN (SELECT booking_id,
                      sum(net) FILTER (WHERE counts AND NOT wrong_booking AND upper(currency) = upper(b_currency)) AS counted,
                      sum(net) FILTER (WHERE counts AND wrong_booking) AS wrong
                 FROM pay GROUP BY 1) m ON m.booking_id = b.id
),
-- The booking's own record of a deposit, written again on its invoice although payments already
-- covered it: the surplus is exactly the earlier payments that stayed off the invoice.
deposit AS (
  SELECT d.*, bk.counted - bk.paid_amount_cents AS surplus
    FROM pay d JOIN book bk ON bk.id = d.booking_id
   WHERE d.gateway = 'booking_deposit' AND d.status = 'COMPLETED' AND d.refunded_cents = 0 AND d.chargeback_cents = 0
     AND NOT d.wrong_booking AND bk.counted > bk.paid_amount_cents
     AND bk.counted - bk.paid_amount_cents <= d.amount_cents
     AND (SELECT count(*) FROM pay o WHERE o.booking_id = d.booking_id AND o.gateway = 'booking_deposit' AND o.settled) = 1
     AND bk.counted - bk.paid_amount_cents =
         (SELECT sum(u.net) FROM unplaced u
           WHERE u.booking_id = d.booking_id AND u.to_invoice = d.invoice_id AND u.created_at < d.created_at)
),
inv AS (
  SELECT i.*, coalesce((SELECT sum(p.net) FROM pay p WHERE p.invoice_id = i.id AND p.counts), 0) AS received
    FROM plugin_finance.invoices i
),
lines AS (
  SELECT i.id, sum(l.cents) AS cents, bool_and(l.cents IS NOT NULL) AS readable
    FROM plugin_finance.invoices i
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(i.line_items) = 'array' THEN i.line_items ELSE '[]' END) e
    CROSS JOIN LATERAL (SELECT
      CASE WHEN jsonb_typeof(e->'unitPriceCents') = 'number' THEN (e->>'unitPriceCents')::numeric
           WHEN jsonb_typeof(e->'unitPrice') = 'number' THEN (e->>'unitPrice')::numeric * 100 END AS unit,
      CASE WHEN jsonb_typeof(e->'qty') = 'number' THEN (e->>'qty')::numeric
           WHEN jsonb_typeof(e->'quantity') = 'number' THEN (e->>'quantity')::numeric ELSE 1 END AS qty,
      CASE WHEN jsonb_typeof(e->'totalCents') = 'number' THEN (e->>'totalCents')::numeric
           WHEN jsonb_typeof(e->'total') = 'number' THEN (e->>'total')::numeric * 100 END AS total) v
    CROSS JOIN LATERAL (SELECT round(coalesce(v.unit * v.qty, v.total)) AS cents) l
   WHERE i.total_cents = 0
   GROUP BY i.id
),
places AS (
  SELECT g.id, g.tenant_id, g.name, g.enrolled_count,
         (SELECT count(*) FROM plugin_booking.bookings b
           WHERE b.group_id = g.id AND b.tenant_id = g.tenant_id AND b.status NOT IN ('CANCELLED', 'REFUNDED'))
         + (SELECT count(*) FROM plugin_group_ops.group_members m
             WHERE m.group_id = g.id AND m.status = 'ACTIVE' AND m.role <> 'OWNER') AS taken,
         (SELECT count(*) FROM plugin_group_ops.group_members m WHERE m.group_id = g.id AND m.role = 'OWNER') AS owners
    FROM plugin_group_ops.trip_groups g
),
findings (check_name, tenant_id, record, reference, details, action) AS (
  SELECT 'currency not in capitals', tenant_id, 'booking', booking_ref, 'currency ' || currency, 'script'
    FROM plugin_booking.bookings WHERE currency <> upper(currency)
  UNION ALL
  SELECT 'currency not in capitals', tenant_id, 'invoice', invoice_ref, 'currency ' || currency, 'script'
    FROM plugin_finance.invoices WHERE currency <> upper(currency)
  UNION ALL
  SELECT 'currency not in capitals', tenant_id, 'payment', id::text, 'currency ' || currency, 'script'
    FROM plugin_finance.payments WHERE currency <> upper(currency)
  UNION ALL
  SELECT 'more than one live invoice', d.tenant_id, 'booking', b.booking_ref, d.refs,
         CASE WHEN d.empty_drafts THEN 'script' ELSE 'by hand' END
    FROM dup d LEFT JOIN plugin_booking.bookings b ON b.id = d.booking_id
  UNION ALL
  SELECT 'deposit counted twice', d.tenant_id, 'payment', d.id::text,
         format('booking %s, invoice %s: deposit of %s repeats %s already paid', d.booking_ref, d.invoice_ref, d.amount_cents, d.surplus), 'script'
    FROM deposit d
  UNION ALL
  SELECT 'payment missing from the invoice', u.tenant_id, 'payment', u.id::text,
         format('booking %s: %s %s is not on invoice %s', u.booking_ref, u.net, u.currency, u.to_ref),
         CASE WHEN (SELECT v.received + (SELECT sum(x.net) FROM unplaced x WHERE x.to_invoice = u.to_invoice)
                           - coalesce((SELECT sum(d.surplus) FROM deposit d WHERE d.invoice_id = u.to_invoice), 0) <= v.total_cents
                      FROM inv v WHERE v.id = u.to_invoice) THEN 'script' ELSE 'by hand' END
    FROM unplaced u
  UNION ALL
  SELECT 'payment on another invoice counted on the booking', p.tenant_id, 'payment', p.id::text,
         format('booking %s: %s %s, %s, on %s invoice %s', p.booking_ref, p.net, p.currency, p.status, p.inv_type, p.invoice_ref),
         CASE WHEN bk.paid_amount_cents - bk.wrong >= bk.counted THEN 'script' ELSE 'by hand' END
    FROM pay p JOIN book bk ON bk.id = p.booking_id WHERE p.wrong_booking
  UNION ALL
  SELECT 'booking shows less paid than its payments', bk.tenant_id, 'booking', bk.booking_ref,
         format('shows %s, payments add up to %s', bk.paid_amount_cents, bk.counted), 'by hand'
    FROM book bk
   WHERE bk.paid_amount_cents < bk.counted AND NOT EXISTS (SELECT 1 FROM deposit d WHERE d.booking_id = bk.id)
  UNION ALL
  SELECT 'booking shows more paid than its total', bk.tenant_id, 'booking', bk.booking_ref,
         format('shows %s of %s', bk.paid_amount_cents, bk.total_amount_cents), 'by hand'
    FROM book bk
   WHERE bk.paid_amount_cents > bk.total_amount_cents
     AND NOT (bk.wrong > 0 AND bk.paid_amount_cents - bk.wrong BETWEEN bk.counted AND bk.total_amount_cents)
  UNION ALL
  SELECT 'invoice total does not match its payments', v.tenant_id, 'invoice', v.invoice_ref,
         format('shows %s paid, payments add up to %s', v.paid_cents, v.received),
         CASE WHEN v.paid_cents < v.received THEN 'script' ELSE 'by hand' END
    FROM inv v WHERE v.paid_cents <> v.received
  UNION ALL
  SELECT 'invoice marked paid but not covered', v.tenant_id, 'invoice', v.invoice_ref,
         format('%s of %s paid', v.paid_cents, v.total_cents), 'by hand'
    FROM inv v WHERE v.status = 'PAID' AND v.paid_cents < v.total_cents AND v.paid_cents = v.received
  UNION ALL
  SELECT 'invoice total is zero but its lines are not', v.tenant_id, 'invoice', v.invoice_ref,
         format('%s, lines add up to %s', v.status, coalesce(l.cents::text, 'an unreadable amount')),
         CASE WHEN v.status = 'DRAFT' AND l.readable AND v.subtotal_cents = 0 AND v.tax_cents = 0
                   AND v.discount_cents = 0 AND v.paid_cents = 0 AND v.received = 0 THEN 'script' ELSE 'by hand' END
    FROM inv v JOIN lines l ON l.id = v.id
   WHERE v.status NOT IN ('VOID', 'CANCELLED') AND v.discount_cents = 0 AND (l.cents > 0 OR NOT l.readable)
  UNION ALL
  SELECT 'open invoice on a cancelled booking', l.tenant_id, 'invoice', l.invoice_ref,
         format('booking %s is %s, %s of %s paid', b.booking_ref, b.status, l.paid_cents, l.total_cents), 'by hand'
    FROM live l JOIN plugin_booking.bookings b ON b.id = l.booking_id WHERE b.status IN ('CANCELLED', 'REFUNDED')
  UNION ALL
  SELECT 'money held until it is refunded', p.tenant_id, 'payment', p.id::text,
         format('%s, taken %s %s, refunded %s%s', p.gateway_status, coalesce(p.captured_cents, p.amount_cents),
                coalesce(p.captured_currency, p.currency), p.refunded_cents,
                CASE WHEN p.gateway_status = 'AMOUNT_MISMATCH' AND p.captured_cents IS NULL
                     THEN '; the amount taken is not recorded, look it up at the provider' ELSE '' END), 'by hand'
    FROM pay p
   WHERE p.status = 'DISPUTED' AND (p.gateway_status = 'AMOUNT_MISMATCH'
         OR (p.gateway_status = 'CAPTURED_AFTER_CANCEL' AND p.paid_at IS NOT NULL))
  UNION ALL
  SELECT 'more returned than was taken', p.tenant_id, 'payment', p.id::text,
         format('taken %s, refunded %s, lost in disputes %s', coalesce(p.captured_cents, p.amount_cents), p.refunded_cents, p.chargeback_cents), 'by hand'
    FROM pay p WHERE p.refunded_cents + p.chargeback_cents > greatest(p.amount_cents, coalesce(p.captured_cents, 0))
  UNION ALL
  SELECT 'lost dispute may have been partial', p.tenant_id, 'payment', p.id::text,
         format('%s taken off, the dispute was for %s', p.chargeback_cents, t.disputed), 'by hand'
    FROM pay p
    JOIN (SELECT payment_id, max(amount_cents) AS disputed FROM plugin_finance.payment_transactions
           WHERE type = 'DISPUTE_OPENED' AND amount_cents > 0 GROUP BY 1 HAVING count(*) = 1) t ON t.payment_id = p.id
   WHERE p.gateway_status = 'DISPUTE_LOST' AND p.chargeback_cents > t.disputed
  UNION ALL
  SELECT 'marketplace booking does not match its payments', ve.tenant_id, 'marketplace booking', lb.id::text,
         format('says %s, received %s of %s', lb.payment_status, m.received, lb.total_amount_cents), 'by hand'
    FROM marketplace.listing_bookings lb
    JOIN marketplace.listings li ON li.id = lb.listing_id
    JOIN marketplace.vendors ve ON ve.id = li.vendor_id
    CROSS JOIN LATERAL (SELECT coalesce(sum(p.net) FILTER (WHERE p.counts), 0) AS received, count(*) AS payments
                          FROM pay p WHERE p.listing_booking_id = lb.id) m
   WHERE (lb.payment_status = 'PAID' AND m.received < lb.total_amount_cents)
      OR (lb.payment_status IN ('UNPAID', 'REFUNDED') AND m.received > 0)
      OR (lb.payment_status = 'PARTIAL' AND (m.received <= 0 OR m.received >= lb.total_amount_cents))
  UNION ALL
  SELECT 'group places do not match', g.tenant_id, 'group', g.id::text,
         format('shows %s taken, bookings and members add up to %s', g.enrolled_count, g.taken),
         CASE WHEN g.owners <= 1 THEN 'script' ELSE 'by hand' END
    FROM places g WHERE g.enrolled_count <> g.taken
  UNION ALL
  SELECT 'safeguard missing', NULL, 'database', 'invoices_one_live_customer_per_booking',
         'once no booking has two live invoices, run the deployment again; it adds this rule', 'by hand'
   WHERE NOT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = 'plugin_finance'
                       AND indexname = 'invoices_one_live_customer_per_booking')
)
SELECT check_name AS "check", tenant_id AS organization, record, reference, details, action
  FROM findings
UNION ALL
SELECT '= TOTAL', NULL, NULL, NULL,
       format('%s to correct with the script, %s by hand', count(*) FILTER (WHERE action = 'script'),
              count(*) FILTER (WHERE action = 'by hand')), NULL
  FROM findings
ORDER BY 1 DESC, 2, 3, 4;

ROLLBACK;
