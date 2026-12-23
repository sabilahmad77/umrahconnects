-- Additive. Lets a platform moderator remove a reported group post or comment, and restore it.
-- Names follow Prisma's conventions so `prisma migrate diff` stays empty.

-- AlterTable
ALTER TABLE "plugin_group_ops"."group_posts" ADD COLUMN "hidden_at" TIMESTAMPTZ;

-- AlterTable
ALTER TABLE "plugin_group_ops"."group_post_comments" ADD COLUMN "hidden_at" TIMESTAMPTZ;
