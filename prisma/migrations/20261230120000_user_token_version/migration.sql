-- Local-JWT revocation counter (see User.tokenVersion).
ALTER TABLE "users" ADD COLUMN "token_version" INTEGER NOT NULL DEFAULT 0;
