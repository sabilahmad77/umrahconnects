-- Additive. Account emails that are sent after the request is answered wait here, so a restart
-- loses none. A row says who gets which email, never the address, the text or the link.

-- CreateTable
CREATE TABLE "core"."waiting_emails" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "kind" VARCHAR(40) NOT NULL,
    "requested_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "locked_until" TIMESTAMPTZ,
    "last_error" VARCHAR(200),
    "failed_at" TIMESTAMPTZ,

    CONSTRAINT "waiting_emails_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "waiting_emails_next_attempt_at_idx" ON "core"."waiting_emails"("next_attempt_at");

-- CreateIndex
CREATE UNIQUE INDEX "waiting_emails_user_id_kind_key" ON "core"."waiting_emails"("user_id", "kind");

-- AddForeignKey
ALTER TABLE "core"."waiting_emails" ADD CONSTRAINT "waiting_emails_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "core"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
