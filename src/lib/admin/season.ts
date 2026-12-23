import { ITEM_PERMISSION_KEYS, type PermissionKey } from "@/lib/permissions/definitions";

// 단계 5 N-5 학기 주기 운영 알림: 개강·시험·종강처럼 분실물이 몰리거나 정리가
// 필요한 시기에 관리자 센터에 점검표를 띄운다. 기간은 학교가 발표한 학사 일정이
// 아니라 해마다 비슷한 달 기준의 대략값이다(학사 일정과 다를 수 있다고 화면에
// 적는다). 점검표는 이미 있는 화면으로 가는 링크와 할 일 문장뿐이며, 장기 보관
// 물품의 폐기·이관 기준은 정하지 않는다(경찰 제출은 담당 기관 지침을 따른다는
// R-4 안내로만 연결). 상태를 저장하지 않는다.

export type SeasonKind = "start" | "midterm" | "final" | "break";
export type ChecklistItem = { text: string; href: string; anyOf: readonly PermissionKey[] };
export type OperatingSeason = { key: string; kind: SeasonKind; label: string; checklist: readonly ChecklistItem[] };

// [month, day] in KST, inclusive. Spring 1학기, fall 2학기.
const WINDOWS: { key: string; kind: SeasonKind; label: string; from: [number, number]; to: [number, number] }[] = [
  { key: "spring-start", kind: "start", label: "1학기 개강 전후", from: [2, 15], to: [3, 15] },
  { key: "spring-midterm", kind: "midterm", label: "1학기 중간고사 무렵", from: [4, 10], to: [4, 30] },
  { key: "spring-final", kind: "final", label: "1학기 기말고사·종강 무렵", from: [6, 1], to: [6, 25] },
  { key: "fall-start", kind: "start", label: "2학기 개강 전후", from: [8, 15], to: [9, 15] },
  { key: "fall-midterm", kind: "midterm", label: "2학기 중간고사 무렵", from: [10, 10], to: [10, 31] },
  { key: "fall-final", kind: "final", label: "2학기 기말고사·종강 무렵", from: [12, 1], to: [12, 24] },
  // 방학: 학기 사이 비는 기간도 점검표를 보여 신학기 준비(신입생 홍보 포함)를 놓치지 않게 한다.
  { key: "winter-break", kind: "break", label: "겨울방학·신학기 준비", from: [12, 25], to: [2, 14] },
  { key: "summer-break", kind: "break", label: "여름방학·2학기 준비", from: [6, 26], to: [8, 14] },
];

const ITEMS = ITEM_PERMISSION_KEYS;
const CHECKLISTS: Record<SeasonKind, readonly ChecklistItem[]> = {
  start: [
    { text: "이용 안내 공지가 이번 학기 기준으로 맞는지 확인", href: "/admin/announcements", anyOf: ["settings.manage"] },
    { text: "기관 담당자 계정과 권한이 그대로인지 확인", href: "/admin/organizations", anyOf: ["institutions.manage"] },
    { text: "보관 라벨·봉투 등 접수 준비물 확인", href: "/items", anyOf: ITEMS },
    { text: "신입생·재학생 안내용 홍보 링크 준비", href: "/admin/utm", anyOf: ["promotion.manage"] },
    { text: "지난 학기 이용 현황·반환 통계 확인", href: "/admin/stats", anyOf: ["stats.operations"] },
  ],
  midterm: [
    { text: "열람실·강의실 습득물이 늘어나는 시기: 접수 전 공개 습득물 확인", href: "/items?view=candidates", anyOf: ITEMS },
    { text: "장기 보관 목록 확인", href: "/items?view=longterm", anyOf: ITEMS },
    { text: "처리 대기 신고 확인", href: "/admin/reports?status=pending", anyOf: ["reports.view"] },
  ],
  final: [
    { text: "방학 전 장기 보관 목록 확인(경찰 제출 여부는 담당 기관 지침에 따름)", href: "/items?view=longterm", anyOf: ITEMS },
    { text: "인계 요청 중인 물품이 멈춰 있지 않은지 확인", href: "/items?view=transferring", anyOf: ITEMS },
    { text: "방학 중 보관 장소 운영 시간이 바뀌면 공지", href: "/admin/announcements", anyOf: ["settings.manage"] },
  ],
  break: [
    { text: "장기 보관 목록과 인계 중인 물품 확인(경찰 제출 여부는 담당 기관 지침에 따름)", href: "/items?view=longterm", anyOf: ITEMS },
    { text: "개강 전 이용 안내 공지와 기관 담당자 권한 확인", href: "/admin/announcements", anyOf: ["settings.manage"] },
    { text: "신입생 안내·학생회 제휴용 홍보 링크(QR) 준비", href: "/admin/utm", anyOf: ["promotion.manage"] },
    { text: "지난 학기 운영 통계 돌아보기", href: "/admin/stats", anyOf: ["stats.operations"] },
  ],
};

const KST_OFFSET_MS = 9 * 3_600_000;

// The season `now` (KST) falls in, or null outside every window.
export function operatingSeason(now: Date = new Date()): OperatingSeason | null {
  const kst = new Date(now.getTime() + KST_OFFSET_MS);
  const md = (kst.getUTCMonth() + 1) * 100 + kst.getUTCDate();
  const w = WINDOWS.find((x) => {
    const from = x.from[0] * 100 + x.from[1];
    const to = x.to[0] * 100 + x.to[1];
    // 해를 넘기는 기간(12월 말~2월 중순)
    return from <= to ? md >= from && md <= to : md >= from || md <= to;
  });
  return w ? { key: w.key, kind: w.kind, label: w.label, checklist: CHECKLISTS[w.kind] } : null;
}

// Only the steps this account can open.
export function visibleChecklist(season: OperatingSeason, canAny: (keys: readonly PermissionKey[]) => boolean): ChecklistItem[] {
  return season.checklist.filter((c) => canAny(c.anyOf));
}
