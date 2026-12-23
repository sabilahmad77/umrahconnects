-- Additive. Invitations to join an organization's team. A row exists only while the
-- invitation is waiting for an answer: accepting, declining or withdrawing deletes it, and
-- the audit trail keeps what happened. The raw token is only ever in the email.

-- CreateTable
CREATE TABLE "core"."organization_invitations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tenant_id" UUID NOT NULL,
    "role_id" UUID NOT NULL,
    "invited_email" VARCHAR(255) NOT NULL,
    "token_hash" VARCHAR(64) NOT NULL,
    "invited_by" UUID NOT NULL,
    "last_sent_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "organization_invitations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "organization_invitations_token_hash_key" ON "core"."organization_invitations"("token_hash");

-- CreateIndex
CREATE UNIQUE INDEX "organization_invitations_tenant_id_invited_email_key" ON "core"."organization_invitations"("tenant_id", "invited_email");

-- AddForeignKey
ALTER TABLE "core"."organization_invitations" ADD CONSTRAINT "organization_invitations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "core"."tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "core"."organization_invitations" ADD CONSTRAINT "organization_invitations_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "core"."roles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Row-Level Security, as for every organization-private table (20260918180000).
ALTER TABLE "core"."organization_invitations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "core"."organization_invitations" FORCE ROW LEVEL SECURITY;
CREATE POLICY rls_tenant ON "core"."organization_invitations" FOR ALL
  USING ((core.rls_scope() = 'tenant' AND tenant_id = core.rls_tenant_id()))
  WITH CHECK ((core.rls_scope() = 'tenant' AND tenant_id = core.rls_tenant_id()));
CREATE POLICY rls_system ON "core"."organization_invitations" FOR ALL
  USING (core.rls_scope() = 'system')
  WITH CHECK (core.rls_scope() = 'system');

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'uc_app_runtime') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "core"."organization_invitations" TO uc_app_runtime;
  END IF;
END $$;
