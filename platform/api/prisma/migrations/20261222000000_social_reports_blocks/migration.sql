-- Additive. Safety lane (Google Play User Generated Content policy): user blocks and
-- content reports. Names follow Prisma's conventions so `prisma migrate diff` stays empty.

-- CreateTable
CREATE TABLE "social"."user_blocks" (
    "blocker_user_id" UUID NOT NULL,
    "blocked_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_blocks_pkey" PRIMARY KEY ("blocker_user_id","blocked_user_id")
);

-- CreateTable
CREATE TABLE "social"."content_reports" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "reporter_user_id" UUID NOT NULL,
    "target_type" VARCHAR(20) NOT NULL,
    "target_id" UUID NOT NULL,
    "target_user_id" UUID,
    "reason" VARCHAR(30) NOT NULL,
    "note" VARCHAR(1000),
    "status" VARCHAR(20) NOT NULL DEFAULT 'open',
    "open_key" VARCHAR(10) DEFAULT 'open',
    "target_hidden" BOOLEAN NOT NULL DEFAULT false,
    "resolved_at" TIMESTAMPTZ,
    "resolved_by" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "content_reports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "user_blocks_blocked_user_id_idx" ON "social"."user_blocks"("blocked_user_id");

-- CreateIndex
CREATE INDEX "content_reports_status_created_at_idx" ON "social"."content_reports"("status", "created_at");

-- CreateIndex
CREATE INDEX "content_reports_target_idx" ON "social"."content_reports"("target_type", "target_id");

-- CreateIndex
CREATE UNIQUE INDEX "content_reports_one_open_per_reporter_key" ON "social"."content_reports"("reporter_user_id", "target_type", "target_id", "open_key");

-- AddForeignKey
ALTER TABLE "social"."user_blocks" ADD CONSTRAINT "user_blocks_blocker_user_id_fkey" FOREIGN KEY ("blocker_user_id") REFERENCES "core"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social"."user_blocks" ADD CONSTRAINT "user_blocks_blocked_user_id_fkey" FOREIGN KEY ("blocked_user_id") REFERENCES "core"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social"."content_reports" ADD CONSTRAINT "content_reports_reporter_user_id_fkey" FOREIGN KEY ("reporter_user_id") REFERENCES "core"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The runtime role already gets these through ALTER DEFAULT PRIVILEGES (20260918180000);
-- granted explicitly as well so the tables work on a database created before that.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'uc_app_runtime') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "social"."user_blocks", "social"."content_reports" TO uc_app_runtime;
  END IF;
END $$;
