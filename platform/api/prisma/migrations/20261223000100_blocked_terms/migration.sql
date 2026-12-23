-- Additive. Words and phrases refused in posts, comments and group discussions.
-- Names follow Prisma's conventions so `prisma migrate diff` stays empty.

-- CreateTable
CREATE TABLE "social"."blocked_terms" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "term" VARCHAR(100) NOT NULL,
    "normalized" VARCHAR(200) NOT NULL,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "blocked_terms_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "blocked_terms_normalized_key" ON "social"."blocked_terms"("normalized");

-- The runtime role already gets this through ALTER DEFAULT PRIVILEGES (20260918180000);
-- granted explicitly as well so the table works on a database created before that.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'uc_app_runtime') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON "social"."blocked_terms" TO uc_app_runtime;
  END IF;
END $$;

-- Starter list: unambiguous insults and obscenities only. Words that also have an ordinary
-- religious, travel or everyday meaning are left out on purpose. Moderators maintain it from here.
INSERT INTO "social"."blocked_terms" ("term", "normalized") VALUES
  ('fuck', 'fuck'),
  ('fucks', 'fucks'),
  ('fucked', 'fucked'),
  ('fucker', 'fucker'),
  ('fuckers', 'fuckers'),
  ('fucking', 'fucking'),
  ('motherfucker', 'motherfucker'),
  ('motherfuckers', 'motherfuckers'),
  ('bitch', 'bitch'),
  ('bitches', 'bitches'),
  ('cunt', 'cunt'),
  ('cunts', 'cunts'),
  ('whore', 'whore'),
  ('whores', 'whores'),
  ('slut', 'slut'),
  ('sluts', 'sluts'),
  ('asshole', 'asshole'),
  ('assholes', 'assholes'),
  ('faggot', 'faggot'),
  ('faggots', 'faggots'),
  ('nigger', 'nigger'),
  ('niggers', 'niggers'),
  ('nigga', 'nigga'),
  ('raghead', 'raghead'),
  ('ragheads', 'ragheads'),
  ('towelhead', 'towelhead'),
  ('towelheads', 'towelheads'),
  ('porn', 'porn'),
  ('porno', 'porno'),
  ('kill yourself', 'kill yourself'),
  ('شرموطة', 'شرموطه'),
  ('الشرموطة', 'الشرموطه'),
  ('شراميط', 'شراميط'),
  ('قحبة', 'قحبه'),
  ('القحبة', 'القحبه'),
  ('قحاب', 'قحاب'),
  ('منيوك', 'منيوك'),
  ('متناك', 'متناك'),
  ('كسمك', 'كسمك'),
  ('كس امك', 'كس امك'),
  ('كس اختك', 'كس اختك'),
  ('ابن الكلب', 'ابن الكلب'),
  ('سكس', 'سكس');
