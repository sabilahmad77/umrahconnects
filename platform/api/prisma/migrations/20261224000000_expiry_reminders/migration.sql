-- Additive. Which passport, visa and driver licence dates the staff of an organization were already
-- reminded of. A row holds the record's id and the date, no name or number, and goes once the date passed.

-- CreateTable
CREATE TABLE "core"."expiry_reminders" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "kind" VARCHAR(20) NOT NULL,
    "record_id" UUID NOT NULL,
    "expires_on" DATE NOT NULL,
    "reminded_on" DATE NOT NULL,

    CONSTRAINT "expiry_reminders_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "expiry_reminders_tenant_id_kind_record_id_expires_on_key" ON "core"."expiry_reminders"("tenant_id", "kind", "record_id", "expires_on");

-- AddForeignKey
ALTER TABLE "core"."expiry_reminders" ADD CONSTRAINT "expiry_reminders_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "core"."tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Row-Level Security, as for every organization-private table (20260918180000).
ALTER TABLE "core"."expiry_reminders" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "core"."expiry_reminders" FORCE ROW LEVEL SECURITY;
CREATE POLICY rls_tenant ON "core"."expiry_reminders" FOR ALL
  USING ((core.rls_scope() = 'tenant' AND tenant_id = core.rls_tenant_id()))
  WITH CHECK ((core.rls_scope() = 'tenant' AND tenant_id = core.rls_tenant_id()));
CREATE POLICY rls_system ON "core"."expiry_reminders" FOR ALL
  USING (core.rls_scope() = 'system')
  WITH CHECK (core.rls_scope() = 'system');

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'uc_app_runtime') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "core"."expiry_reminders" TO uc_app_runtime;
  END IF;
END $$;
