BEGIN;
-- M-3 키워드 알림 기간: the last KST day an alert still notifies (inclusive).
-- Additive only: a new nullable column, no existing row changes. NULL = no
-- end date, which is every existing alert, so behaviour is unchanged until a
-- member picks a period. A deployment without this code ignores the column.
ALTER TABLE public."KeywordAlert" ADD COLUMN "active_until" DATE;
COMMIT;
