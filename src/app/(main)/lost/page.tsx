import type { Metadata } from "next";
import { guardPublicPage } from "@/lib/security/readGuardPage";
import { needsSearchApi } from "@/lib/posts/searchIntent";
import { SearchFilterBar } from "@/components/search/SearchFilterBar";
import { Pagination } from "@/components/search/Pagination";
import { SemanticSearchNotice } from "@/components/search/SemanticSearchNotice";
import { PostCard } from "@/components/post/PostCard";
import { EmptyState } from "@/components/ui/EmptyState";
import { Lost112Notice } from "@/components/search/Lost112Notice";
import { LinkButton } from "@/components/ui/Button";
import { BoardHeader } from "@/components/search/BoardHeader";
import { everytimeWelcome } from "@/components/home/EverytimeWelcomeSlot";
import { BOARD_RESULTS_GRID_CLASS } from "@/components/search/resultsLayout";
import { searchPostsCached } from "@/lib/posts/listCache";
import { recordDaily } from "@/lib/metrics/record";
import { narrowsResults, recordSearchDemand } from "@/lib/metrics/searchDemand";
import { SemanticSearchResults } from "@/components/search/SemanticSearchResults";
import { DEFAULT_LIMIT, DEFAULT_PAGE, LOST_STATUSES, listQuerySchema } from "@/lib/posts/schema";
import { normalizeSearchParams } from "@/lib/posts/searchParams";
import { getTranslator } from "@/lib/i18n/server";
import { statusLabelKey } from "@/lib/i18n/labels";
import { NO_IMAGE_INDEX_ROBOTS } from "@/lib/posts/indexPolicy";

type SearchParams = Record<string, string | string[] | undefined>;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslator();
  return {
    title: `${t("board.lost.title")} | ${t("brand.name")}`,
    alternates: { canonical: "/lost" },
    // 단계 4 G-3: 목록의 사진이 이미지 검색에 노출되지 않게 한다(Preview는 layout에서 noindex).
    ...(process.env.VERCEL_ENV === "production" ? { robots: NO_IMAGE_INDEX_ROBOTS } : {}),
  };
}

export default async function LostListPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  // Security audit A-5: brake on floods before any query.
  await guardPublicPage();
  const raw = normalizeSearchParams(await searchParams);
  // 게시판 리디자인 Phase: `status=` (empty) is the filter's "상태 전체" --
  // every status. listQuerySchema rejects an empty status (and a rejected
  // parse drops every other filter too), so it is taken out before parsing
  // and applied below as "no status filter".
  const { status: rawStatus, ...rawWithoutStatus } = raw;
  const parseInput = rawStatus ? raw : rawWithoutStatus;
  const t = await getTranslator();
  // 다국어(i18n) Phase: `value`는 언제나 DB에 저장된 한국어 원문 그대로다
  // (listQuerySchema가 검증하는 값이므로 절대 번역하지 않는다) -- 화면에
  // 보이는 `label`만 현재 언어로 바뀐다.
  const statusOptions = LOST_STATUSES.map((s) => ({ value: s, label: t(statusLabelKey(s)) }));
  // `type` is always "lost" here regardless of the URL -- this board's
  // identity isn't user-controlled the way it is on /search.
  const parsed = listQuerySchema.safeParse({ mode: "unified", ...parseInput, type: "lost" });
  const baseQuery = parsed.success ? parsed.data : { type: "lost" as const, page: DEFAULT_PAGE, limit: DEFAULT_LIMIT };
  // Phase 31: no explicit status filter defaults to "찾는 중" (still
  // in-progress) rather than every status ever recorded -- browsing this
  // board is about items still being looked for, not archived "찾음"
  // posts. LOST_STATUSES[0] is that in-progress status by construction
  // (see its own definition). Only applied when `status` is absent from
  // the URL -- an explicit ?status=찾음 still works exactly as before.
  const query = { ...baseQuery, status: rawStatus === "" ? undefined : (rawStatus ?? LOST_STATUSES[0]) };
  // Browser-loaded semantic results keep the visitor's normal session
  // and leave the models in the API functions, without a server self-fetch.
  const mode = parsed.success ? parsed.data.mode : "keyword";

  // 운영 통계: a keyword search made on this page (search words, first page)
  // -- the same rule /api/posts' searchPosts applies to its own requests.
  // That path and this one never overlap (this page calls the keyword-only
  // searchPosts directly; semantic mode goes through /api/posts and is
  // counted there), so nothing is counted twice.
  const searchWords = parsed.success ? parsed.data.q?.trim() : undefined;
  if (!needsSearchApi(mode, searchWords) && searchWords && (query.page ?? 1) === 1) {
    recordDaily("search.keyword", ["lost", searchWords, { ...query, q: undefined }]);
  }

  let posts;
  try {
    posts =
      needsSearchApi(mode, searchWords)
        ? null
        : await searchPostsCached(query); // 단계 4 C-2: 검색어·기간 없는 목록만 20초 메모리 캐시
  } catch (error) {
    console.error("Failed to load lost posts", error);
    return (
      <div className="flex flex-col gap-6">
        <h1 className="text-xl font-semibold text-foreground">{t("board.lost.title")}</h1>
        <div className="rounded-card border border-destructive/30 bg-destructive-muted p-10 text-center text-sm text-destructive">
          {t("board.loadError")}
        </div>
      </div>
    );
  }

  // 검색어·미충족 수요 (lib/metrics/searchDemand.ts), with the same first-page rule
  if (posts && searchWords && (query.page ?? 1) === 1) {
    recordSearchDemand({ board: "lost", q: searchWords, total: posts.total, filtered: narrowsResults(query) });
  }

  return (
    // data-wide-board: on a wide screen the page shell widens for a
    // fourth column (the wide-board variant, globals.css).
    <div data-wide-board className="flex flex-col gap-4 sm:gap-6">
      {await everytimeWelcome(raw.utm_source)}
      <BoardHeader
        title={t("board.lost.title")}
        description={t("board.lost.description")}
        newHref="/lost/new"
        newLabel={t("board.lost.new")}
      />
      <SearchFilterBar
        basePath="/lost"
        statusOptions={statusOptions}
        defaultStatus={LOST_STATUSES[0]}
        imageSearchEnabled
        fixedType="lost"
        resultCount={posts?.total}
      >
        <SemanticSearchNotice mode={mode} />
        {posts === null ? (
          <SemanticSearchResults params={{ ...parseInput, type: "lost", mode, ...(query.status && { status: query.status }) }} basePath="/lost" board />
        ) : <>
        {posts.items.length === 0 ? (
          <div className="flex flex-col gap-4">
            <EmptyState
              title={
                raw.q || raw.category || raw.categoryCode || raw.subcategory || raw.campus || raw.status || raw.period
                  ? t("search.empty.title")
                  : t("board.lost.empty.title")
              }
              description={
                raw.q || raw.category || raw.categoryCode || raw.subcategory || raw.campus || raw.status || raw.period
                  ? t("search.empty.description")
                  : t("board.lost.empty.description")
              }
              action={
                raw.q || raw.category || raw.categoryCode || raw.subcategory || raw.campus || raw.status || raw.period ? (
                  <LinkButton href="/lost" variant="secondary">
                    {t("search.resetFilters")}
                  </LinkButton>
                ) : (
                  <LinkButton href="/lost/new">{t("board.lost.newCta")}</LinkButton>
                )
              }
            />
            <Lost112Notice />
          </div>
        ) : (
          <div className={BOARD_RESULTS_GRID_CLASS}>
            {posts.items.map((post) => (
              <PostCard key={post.id} post={post} variant="board" hideEmptyThumbnail />
            ))}
          </div>
        )}
        <Pagination basePath="/lost" currentSearchParams={raw} page={posts.page} totalPages={posts.totalPages} />
        </>}
      </SearchFilterBar>
    </div>
  );
}
