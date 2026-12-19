BEGIN;
-- 단계 5 N-7 반환 만족도의 별도 동의와 분석 연결 (소유자 결정 2026-12-17).
-- Additive only: three new columns, no stored row changes. A deployment
-- without this code ignores them. Rolling back = DROP the three columns and
-- the two CHECK constraints (nothing else references them).
--
-- *_rating_consent_at: when that side agreed (separate, optional consent) to
-- have its rating linked with the return record for service-improvement
-- analysis. A rating is stored only with its consent; withdrawing clears both.
ALTER TABLE public."PostReturn" ADD COLUMN "owner_rating_consent_at" timestamp(3);
ALTER TABLE public."PostReturn" ADD COLUMN "finder_rating_consent_at" timestamp(3);
ALTER TABLE public."PostReturn" ADD CONSTRAINT "PostReturn_owner_rating_consent" CHECK ("owner_rating" IS NULL OR "owner_rating_consent_at" IS NOT NULL);
ALTER TABLE public."PostReturn" ADD CONSTRAINT "PostReturn_finder_rating_consent" CHECK ("finder_rating" IS NULL OR "finder_rating_consent_at" IS NOT NULL);

-- via_recommendation: the room was opened from a post reached through an AI
-- recommendation card (a fact about the room, set once; never who looked at
-- which recommendation). Existing rooms: false (unknown before this change).
ALTER TABLE public."ChatRoom" ADD COLUMN "via_recommendation" boolean NOT NULL DEFAULT false;
COMMIT;
