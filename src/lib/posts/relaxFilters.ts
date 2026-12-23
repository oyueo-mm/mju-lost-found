// 0건일 때 조건 완화 (S-5, docs/SERVICE_IMPROVEMENT_CANDIDATES.md 4-3):
// a search that found nothing offers, for each filter that is set, a link to
// the same search without it. Pure URL work: nothing is stored or counted,
// and the search words, board, status and sort stay as they were.

export type RelaxKind = "campus" | "period" | "category";

// Query keys cleared together by one button. `period` covers the quick
// ranges and the custom from/to dates (with the unknown-time switch that
// only means something next to them); `category` covers 대분류, 소분류 and
// the legacy free-text category.
const RELAX_GROUPS: Record<RelaxKind, readonly string[]> = {
  campus: ["campus"],
  period: ["period", "from", "to", "unknownTime"],
  category: ["category", "categoryCode", "subcategory"],
};

const RELAX_ORDER: readonly RelaxKind[] = ["category", "campus", "period"];

export type RelaxOption = { kind: RelaxKind; href: string };

type Params = Record<string, string | string[] | undefined>;

function hasValue(value: string | string[] | undefined): boolean {
  return Array.isArray(value) ? value.some((v) => v.trim() !== "") : typeof value === "string" && value.trim() !== "";
}

// One option per filter group that is set, in a fixed order. The page number
// is dropped (the relaxed search starts at page 1). Returns [] without any
// filter, so a search narrowed only by its words offers nothing here.
export function relaxOptions(basePath: string, params: Params | undefined): RelaxOption[] {
  if (!params) return [];
  const options: RelaxOption[] = [];
  for (const kind of RELAX_ORDER) {
    const keys = RELAX_GROUPS[kind];
    if (!keys.some((key) => hasValue(params[key]))) continue;
    const next = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (key === "page" || keys.includes(key) || value === undefined) continue;
      const values = Array.isArray(value) ? value : [value];
      // An empty `status` is the boards' "상태 전체" and must survive.
      for (const v of values) if (v || key === "status") next.append(key, v);
    }
    const query = next.toString();
    options.push({ kind, href: query ? `${basePath}?${query}` : basePath });
  }
  return options;
}
