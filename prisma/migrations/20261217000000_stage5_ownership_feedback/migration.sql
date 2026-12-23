BEGIN;
-- 단계 5 (N-1·R-5·N-7·M-5·U-5): additive only, one transaction. Two new
-- server-only tables and four nullable columns; no stored row changes. A
-- deployment without this code ignores all of it. Rolling back = DROP the two
-- tables and the four columns (nothing else references them).

-- N-1 소유 확인 질문: one fixed question per found post (code from
-- lib/posts/ownershipCheck.ts) and the finder's own private memo of the
-- expected answer, shown only to the finder. Removed with the post.
CREATE TABLE public."OwnershipCheck" (
  found_post_id integer PRIMARY KEY REFERENCES public."FoundPost"(id) ON DELETE CASCADE,
  question text NOT NULL CHECK (question IN ('inside','mark','accessory','damage','detail')),
  note text CHECK (note IS NULL OR char_length(note) BETWEEN 1 AND 100),
  created_at timestamp(3) NOT NULL DEFAULT (now() AT TIME ZONE 'UTC'),
  updated_at timestamp(3) NOT NULL DEFAULT (now() AT TIME ZONE 'UTC')
);

-- M-5 추천 피드백: the source post's author marks a recommended post as "not
-- it". Post pair only -- no user column; at most one row per pair.
CREATE TABLE public."RecommendationFeedback" (
  id serial PRIMARY KEY,
  source_type text NOT NULL CHECK (source_type IN ('lost','found')),
  source_id integer NOT NULL,
  candidate_type text NOT NULL CHECK (candidate_type IN ('lost','found')),
  candidate_id integer NOT NULL,
  verdict text NOT NULL CHECK (verdict IN ('not_it')),
  created_at timestamp(3) NOT NULL DEFAULT (now() AT TIME ZONE 'UTC'),
  CHECK (source_type <> candidate_type)
);
CREATE UNIQUE INDEX "uq_recfeedback_pair" ON public."RecommendationFeedback" (source_type, source_id, candidate_type, candidate_id);
CREATE INDEX "RecommendationFeedback_created" ON public."RecommendationFeedback" (created_at);

-- R-5 양측 반환 확인 / N-7 반환 뒤 만족도: on the existing return record.
-- confirmed_at: the return partner (not the one who marked it done) confirmed.
-- *_rating: one optional fixed choice per side.
ALTER TABLE public."PostReturn" ADD COLUMN "confirmed_at" timestamp(3);
ALTER TABLE public."PostReturn" ADD COLUMN "owner_rating" text CHECK ("owner_rating" IS NULL OR "owner_rating" IN ('good','okay','bad'));
ALTER TABLE public."PostReturn" ADD COLUMN "finder_rating" text CHECK ("finder_rating" IS NULL OR "finder_rating" IN ('good','okay','bad'));

-- U-5 감사 쪽지 공개 모음: the note's writer agreed to show it, without names,
-- in the public collection. NULL = not agreed (every existing note). Clearing
-- it withdraws the note from the collection.
ALTER TABLE public."ThankNote" ADD COLUMN "sender_public_at" timestamp(3);

-- Server-only. No client policies; drop anything a default ACL granted.
ALTER TABLE public."OwnershipCheck" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."RecommendationFeedback" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public."OwnershipCheck" FROM PUBLIC;
REVOKE ALL ON TABLE public."RecommendationFeedback" FROM PUBLIC;
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON TABLE public."OwnershipCheck" FROM %I', r);
      EXECUTE format('REVOKE ALL ON TABLE public."RecommendationFeedback" FROM %I', r);
      EXECUTE format('REVOKE ALL ON SEQUENCE public."RecommendationFeedback_id_seq" FROM %I', r);
    END IF;
  END LOOP;
END $$;
COMMIT;
