import type { Metadata } from "next";
import { guardPublicPage } from "@/lib/security/readGuardPage";
import { needsSearchApi } from "@/lib/posts/searchIntent";
import { SearchFilterBar } from "@/components/search/SearchFilterBar";
import { Pagination } from "@/components/search/Pagination";
import { SemanticSearchNotice } from "@/components/search/SemanticSearchNotice";
import { PostCard } from "@/components/post/PostCard";
import { EmptyState } from "@/components/ui/EmptyState";
import { ZeroResultActions } from "@/components/search/ZeroResultActions";
import { LinkButton } from "@/components/ui/Button";
import { BoardHeader } from "@/components/search/BoardHeader";
import { everytimeWelcome } from "@/components/home/EverytimeWelcomeSlot";
import { BOARD_RESULTS_GRID_CLASS } from "@/components/search/resultsLayout";
import { searchPostsCached } from "@/lib/posts/listCache";
import { recordDaily } from "@/lib/metrics/record";
import { narrowsResults, recordSearchDemand } from "@/lib/metrics/searchDemand";
import { SemanticSearchResults } from "@/components/search/SemanticSearchResults";
import { DEFAULT_LIMIT, DEFAULT_PAGE, FOUND_STATUSES, listQuerySchema } from "@/lib/posts/schema";
import { normalizeSearchParams } from "@/lib/posts/searchParams";
import { getTranslator } from "@/lib/i18n/server";
import { statusLabelKey } from "@/lib/i18n/labels";
import { NO_IMAGE_INDEX_ROBOTS } from "@/lib/posts/indexPolicy";

type SearchParams = Record<string, string | string[] | undefined>;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslator();
  return {
    title: `${t("board.found.title")} | ${t("brand.name")}`,
    alternates: { canonical: "/found" },
    // 단계 4 G-3: 목록의 사진이 이미지 검색에 노출되지 않게 한다(Preview는 layout에서 noindex).
    ...(process.env.VERCEL_ENV === "production" ? { robots: NO_IMAGE_INDEX_ROBOTS } : {}),
  };
}

export default async function FoundListPage({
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
  // 다국어(i18n) Phase: lost/page.tsx의 같은 주석 참고 -- value는 DB의
  // 한국어 원문, label만 번역된다.
  const statusOptions = FOUND_STATUSES.map((s) => ({ value: s, label: t(statusLabelKey(s)) }));
  const parsed = listQuerySchema.safeParse({ mode: "unified", ...parseInput, type: "found" });
  const baseQuery = parsed.success ? parsed.data : { type: "found" as const, page: DEFAULT_PAGE, limit: DEFAULT_LIMIT };
  // Phase 31: see the matching comment in lost/page.tsx -- no explicit
  // status filter defaults to "보관 중" (still in-progress) rather than
  // every status ever recorded.
  const query = { ...baseQuery, status: rawStatus === "" ? undefined : (rawStatus ?? FOUND_STATUSES[0]) };
  // Semantic results use the browser's session, not a server self-fetch.
  const mode = parsed.success ? parsed.data.mode : "keyword";

  // 운영 통계: a keyword search made on this page (search words, first page)
  // -- the same rule /api/posts' searchPosts applies to its own requests.
  // That path and this one never overlap (this page calls the keyword-only
  // searchPosts directly; semantic mode goes through /api/posts and is
  // counted there), so nothing is counted twice.
  const searchWords = parsed.success ? parsed.data.q?.trim() : undefined;
  if (!needsSearchApi(mode, searchWords) && searchWords && (query.page ?? 1) === 1) {
    recordDaily("search.keyword", ["found", searchWords, { ...query, q: undefined }]);
  }

  let posts;
  try {
    posts =
      needsSearchApi(mode, searchWords)
        ? null
        : await searchPostsCached(query); // 단계 4 C-2: 검색어·기간 없는 목록만 20초 메모리 캐시
  } catch (error) {
    console.error("Failed to load found posts", error);
    return (
      <div className="flex flex-col gap-6">
        <h1 className="text-xl font-semibold text-foreground">{t("board.found.title")}</h1>
        <div className="rounded-card border border-destructive/30 bg-destructive-muted p-10 text-center text-sm text-destructive">
          {t("board.loadError")}
        </div>
      </div>
    );
  }

  // 검색어·미충족 수요 (lib/metrics/searchDemand.ts), with the same first-page rule
  if (posts && searchWords && (query.page ?? 1) === 1) {
    recordSearchDemand({ board: "found", q: searchWords, total: posts.total, filtered: narrowsResults(query) });
  }

  return (
    // data-wide-board: on a wide screen the page shell widens for a
    // fourth column (the wide-board variant, globals.css).
    <div data-wide-board className="flex flex-col gap-4 sm:gap-6">
      {await everytimeWelcome(raw.utm_source)}
      <BoardHeader
        title={t("board.found.title")}
        description={t("board.found.description")}
        newHref="/found/new"
        newLabel={t("board.found.new")}
      />
      <SearchFilterBar
        basePath="/found"
        statusOptions={statusOptions}
        defaultStatus={FOUND_STATUSES[0]}
        imageSearchEnabled
        fixedType="found"
        resultCount={posts?.total}
      >
        <SemanticSearchNotice mode={mode} />
        {posts === null ? (
          <SemanticSearchResults params={{ ...parseInput, type: "found", mode, ...(query.status && { status: query.status }) }} basePath="/found" board />
        ) : <>
        {posts.items.length === 0 ? (
          <div className="flex flex-col gap-4">
            <EmptyState
              title={
                raw.q || raw.category || raw.categoryCode || raw.subcategory || raw.campus || raw.status || raw.period
                  ? t("search.empty.title")
                  : t("board.found.empty.title")
              }
              description={
                raw.q || raw.category || raw.categoryCode || raw.subcategory || raw.campus || raw.status || raw.period
                  ? t("search.empty.description")
                  : t("board.found.empty.description")
              }
              action={
                raw.q || raw.category || raw.categoryCode || raw.subcategory || raw.campus || raw.status || raw.period ? (
                  <LinkButton href="/found" variant="secondary">
                    {t("search.resetFilters")}
                  </LinkButton>
                ) : (
                  <LinkButton href="/found/new">{t("board.found.newCta")}</LinkButton>
                )
              }
            />
            <ZeroResultActions q={raw.q} type="found" basePath="/found" params={raw} />
          </div>
        ) : (
          <div className={BOARD_RESULTS_GRID_CLASS}>
            {posts.items.map((post) => (
              <PostCard key={post.id} post={post} variant="board" hideEmptyThumbnail />
            ))}
          </div>
        )}
        <Pagination basePath="/found" currentSearchParams={raw} page={posts.page} totalPages={posts.totalPages} />
        </>}
      </SearchFilterBar>
    </div>
  );
}
