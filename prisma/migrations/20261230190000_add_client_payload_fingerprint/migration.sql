-- AlterTable: fingerprint of the canonical payload that first used a client_id.
-- Replaying the same idempotency key with a different payload is rejected with 409
-- instead of silently returning the original transaction. Nullable for rows without
-- a client_id and for rows created before this column (their original payload is
-- unknown, so their replays remain unverified for backward compatibility).
ALTER TABLE "transactions" ADD COLUMN "client_payload_fingerprint" VARCHAR(64);
