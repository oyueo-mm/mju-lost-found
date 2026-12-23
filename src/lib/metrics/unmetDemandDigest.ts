// S-4 미충족 수요 주간 요약: 최근 7일 동안 습득물을 찾으며 검색했지만 결과가
// 0건이었던 물건 낱말을 담당 기관 화면(/items)에 보여 준다. 경비실·학생지원팀이
// 보관 중인데 아직 올리지 않은 물건을 찾아 등록하게 하려는 것이다.
//
// 새로 모으는 값은 없다. 검색어 통계(searchDemandReport)가 이미 거른 결과,
// 즉 허용 어휘로만 된 낱말이면서 기간 안에 0건이 MIN_TERM_COUNT(3)회 이상인
// 것만 쓴다. 분실물 게시판 검색은 "누가 잃어버렸나" 확인이라 빼고, 습득물·
// 전체 검색만 합친다.
import { addDays } from "./daySelection";
import { kstDay } from "./record";
import { loadSearchDemand, type SearchDemandReport } from "./searchDemandReport";

export const UNMET_DIGEST_DAYS = 7;
export const UNMET_DIGEST_LIMIT = 5;

export type UnmetDemandItem = { term: string; zero: number };
export type UnmetDemandDigest = {
  from: string; // KST day, inclusive
  to: string; // KST day, inclusive (today)
  measured: boolean; // false: search counters not running yet or unreadable
  items: UnmetDemandItem[];
};

export function unmetDemandDigestOf(report: SearchDemandReport, from: string, to: string, limit = UNMET_DIGEST_LIMIT): UnmetDemandDigest {
  const byTerm = new Map<string, number>();
  for (const t of report.unmet) {
    if (t.board === "lost") continue;
    byTerm.set(t.term, (byTerm.get(t.term) ?? 0) + t.zero);
  }
  const items = [...byTerm]
    .map(([term, zero]) => ({ term, zero }))
    .sort((a, b) => b.zero - a.zero || a.term.localeCompare(b.term))
    .slice(0, limit);
  return { from, to, measured: report.since !== null && report.termsFrom !== null, items };
}

export async function loadUnmetDemandDigest(now: Date = new Date()): Promise<UnmetDemandDigest> {
  const today = kstDay(now);
  const from = addDays(today, 1 - UNMET_DIGEST_DAYS);
  // every unmet term: the report's top-50 mixes boards, and lost-board words
  // (dropped below) could otherwise crowd the found ones out
  const report = await loadSearchDemand(from, addDays(today, 1), today, { limit: Number.POSITIVE_INFINITY });
  return unmetDemandDigestOf(report, from, today);
}
