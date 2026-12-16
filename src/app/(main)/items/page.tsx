import { Select } from "@/components/ui/Select";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireReadyUser } from "@/lib/auth/session";
import { officerScope } from "@/lib/institution/service";
import { canAny } from "@/lib/permissions/check";
import { ITEM_PERMISSION_KEYS, PERMISSION_INFO } from "@/lib/permissions/definitions";
import { prisma } from "@/lib/db/prisma";
import { Prisma } from "@/generated/prisma/client";
import { readCustody, MANAGEMENT_ACTION_LABELS } from "@/lib/posts/custodySchema";
import { kstDay } from "@/lib/metrics/record";
import { addDays } from "@/lib/metrics/daySelection";
import { LONG_TERM_CUSTODY_DAY_OPTIONS, custodyDaysElapsed, custodyStartedAt, parseLongTermDays } from "@/lib/posts/longTermCustody";
import { CUSTODY_STARTED_SQL, longTermCustodySql } from "@/lib/posts/longTermCustodySql";
import { loadUnmetDemandDigest } from "@/lib/metrics/unmetDemandDigest";

export default async function ItemManagementPage({ searchParams }: { searchParams: Promise<{ view?: string; q?: string; place?: string; sort?: string; org?: string; page?: string; days?: string }> }) {
  const user = await requireReadyUser("write", "/items");
  const scope = await officerScope(user.id);
  if (!scope) {
    // No item permission -> the page does not exist for this account. A permission without a 담당 기관 gets an explanation, not data.
    if (!canAny(user, ITEM_PERMISSION_KEYS)) notFound();
    return <div className="space-y-3"><h1 className="text-xl font-semibold">물품 관리</h1><p className="rounded-card border border-border p-6 text-sm text-muted-foreground">물품 관리 권한은 있지만 담당 기관이 지정되지 않아 물품을 처리할 수 없습니다. 전체 관리자에게 담당 기관 지정을 요청해주세요.</p></div>;
  }
  const p = await searchParams;
  const view = ["stored", "longterm", "completed", "incoming", "candidates", "transferring"].includes(p.view ?? "") ? p.view! : "stored";
  const page = Math.max(1, Math.min(10000, Math.floor(Number(p.page)) || 1));
  const org = scope.platform ? /^\d+$/.test(p.org ?? "") ? Number(p.org) : null : scope.organizationId;
  const days = parseLongTermDays(p.days);
  const now = new Date();
  const longTerm = longTermCustodySql(days, now);
  const owned = org ? Prisma.sql`p.custody_organization_id = ${org}` : Prisma.sql`p.custody_organization_id IS NOT NULL`;
  const keeping = Prisma.sql`p.removed_at IS NULL AND p.temp_hidden_at IS NULL AND p.status::text = '보관 중'`;
  const condition = Prisma.sql`p.removed_at IS NULL AND p.temp_hidden_at IS NULL
    AND ${view === "candidates" ? Prisma.sql`p.custody_organization_id IS NULL` : view === "incoming" ? org ? Prisma.sql`p.pending_transfer_organization_id = ${org}` : Prisma.sql`p.pending_transfer_organization_id IS NOT NULL` : owned}
    AND p.status::text = ${view === "completed" ? "완료" : "보관 중"}
    ${view === "transferring" ? Prisma.sql`AND p.pending_transfer_organization_id IS NOT NULL` : Prisma.empty}
    ${view === "longterm" ? Prisma.sql`AND ${longTerm}` : Prisma.empty}
    ${p.q ? Prisma.sql`AND (p.title ILIKE ${"%" + p.q.slice(0, 100) + "%"} OR p.description ILIKE ${"%" + p.q.slice(0, 100) + "%"})` : Prisma.empty}
    ${p.place ? Prisma.sql`AND p.custody->>'place' ILIKE ${"%" + p.place.slice(0, 200) + "%"}` : Prisma.empty}`;
  const since = new Date(`${addDays(kstDay(), -29)}T00:00:00+09:00`);
  const base = org ? { custodyOrganizationId: org } : { custodyOrganizationId: { not: null } };
  const [ids, stored, incoming, returned, activity, institutions, longTermCount, unmet] = await Promise.all([
    prisma.$queryRaw<{ id: number; total: bigint }[]>`SELECT p.id, count(*) OVER() AS total FROM "FoundPost" p WHERE ${condition}
      ORDER BY ${view === "longterm" ? Prisma.sql`${CUSTODY_STARTED_SQL} ASC` : p.sort === "received" ? Prisma.sql`p.custody->>'confirmedAt' DESC NULLS LAST` : Prisma.sql`p.created_at DESC`}, p.id DESC LIMIT 20 OFFSET ${(page - 1) * 20}`,
    prisma.foundPost.count({ where: { ...base, status: "KEEPING", removedAt: null, tempHiddenAt: null } }),
    prisma.foundPost.count({ where: { ...(org ? { pendingTransferOrganizationId: org } : { pendingTransferOrganizationId: { not: null } }), status: "KEEPING", removedAt: null, tempHiddenAt: null } }),
    prisma.postStatusChange.count({ where: { action: "complete", postType: "found", ...(org && { organizationId: org }), createdAt: { gte: since } } }),
    prisma.postStatusChange.findMany({ where: { ...(org && { OR: [{ organizationId: org }, { targetOrganizationId: org }] }), organizationId: { not: null } }, orderBy: { id: "desc" }, take: 10, select: { id: true, postId: true, action: true, institution: true, createdAt: true, fromStatus: true, toStatus: true } }),
    scope.platform ? prisma.organization.findMany({ where: { managementCampus: { not: null } }, select: { id: true, name: true } }) : [],
    prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM "FoundPost" p WHERE ${owned} AND ${keeping} AND ${longTerm}`,
    view === "stored" ? loadUnmetDemandDigest(now) : null,
  ]);
  const items = await prisma.foundPost.findMany({ where: { id: { in: ids.map((i) => i.id) } }, select: { id: true, title: true, custody: true, createdAt: true, custodyOrganization: { select: { name: true } }, pendingTransferOrganization: { select: { name: true } } } });
  items.sort((a, b) => ids.findIndex((r) => r.id === a.id) - ids.findIndex((r) => r.id === b.id));
  const total = Number(ids[0]?.total ?? 0);
  const href = (n: number) => `/items?${new URLSearchParams({ view, q: p.q ?? "", place: p.place ?? "", sort: p.sort ?? "created", org: p.org ?? "", ...(view === "longterm" && { days: String(days) }), page: String(n) })}`;
  const orgQuery = org ? `&org=${org}` : "";
  const showDays = view === "stored" || view === "longterm";
  const format = (d: string | Date) => new Date(d).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" });
  return <div className="space-y-5"><div><h1 className="text-xl font-semibold">물품 관리</h1><p className="text-sm text-muted-foreground">{scope.platform ? "전체 관리자 · 전체 기관" : `${scope.institution}${scope.facility ? ` · ${scope.facility}` : ""}`} · 실제 접수한 물품을 보관·인계·반환합니다. 가능한 작업: {scope.permissions.map((k) => PERMISSION_INFO[k].label).join(", ")}</p></div>
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">{[["보관 중", stored], ["수령 확인 대기", incoming], ["최근 30일 반환", returned]].map(([label, n]) => <div key={label} className="rounded-card border border-border bg-card p-3"><p className="text-xs text-muted-foreground">{label}</p><b className="text-xl">{n}</b></div>)}<Link href={`/items?view=longterm&days=${days}${orgQuery}`} className="rounded-card border border-border bg-card p-3"><p className="text-xs text-muted-foreground">{days}일 이상 보관</p><b className={`text-xl ${Number(longTermCount[0]?.n ?? 0) > 0 ? "text-destructive" : ""}`}>{Number(longTermCount[0]?.n ?? 0)}</b></Link></div>
    <nav className="flex flex-wrap gap-2" aria-label="물품 구분">{[["stored", "접수·보관 물품"], ["longterm", "장기 보관"], ["completed", "반환 완료"], ["transferring", "인계 요청 중"], ["incoming", "인계 수령 대기"], ["candidates", "접수 전 공개 습득물"]].map(([v, label]) => <Link key={v} href={`/items?view=${v}${v === "longterm" ? `&days=${days}` : ""}${orgQuery}`} aria-current={view === v ? "page" : undefined} className={`rounded-full border border-border px-3 py-2 text-sm ${view === v ? "bg-primary text-primary-foreground" : "bg-card"}`}>{label}</Link>)}</nav>
    {unmet?.measured && unmet.items.length > 0 && <section aria-labelledby="unmet-demand" className="space-y-2 rounded-card border border-border bg-card p-4 text-sm">
      <h2 id="unmet-demand" className="font-medium">최근 7일 찾았지만 결과가 없던 물건</h2>
      <p className="text-muted-foreground">습득물을 찾는 검색에서 결과가 0건이던 물건입니다. 보관 중인데 아직 올리지 않은 물건이 있다면 등록해주세요. 검색한 사람은 알 수 없고, 정해진 물건 낱말만 3회 이상일 때 보입니다.</p>
      <ul className="flex flex-wrap gap-2">{unmet.items.map((u) => <li key={u.term} className="rounded-full border border-border px-3 py-1">{u.term} <span className="text-muted-foreground">{u.zero}회</span></li>)}</ul>
      <Link href="/found/new" className="inline-block rounded-lg bg-primary px-3 py-2 text-primary-foreground">습득물 등록</Link>
    </section>}
    {view === "candidates" && <p className="text-sm text-muted-foreground">공개 습득물 검색입니다. 실제 물품을 수령한 경우에만 게시글에서 접수 확인을 해주세요. 발견 캠퍼스와 수령 기관이 달라도 접수할 수 있습니다.</p>}
    {view === "longterm" && <section aria-labelledby="long-term-notice" className="space-y-2 rounded-card border border-border bg-card p-4 text-sm">
      <h2 id="long-term-notice" className="font-medium">오래 보관 중인 물품 · 경찰 제출 검토</h2>
      <p className="text-muted-foreground">기관이 접수를 확인한 날(접수 기록이 없으면 등록일)부터 {days}일 이상 지난 보관 중 물품입니다. 오래 보관할수록 소유자를 찾기 어려워지니, 기관 내부 기준에 따라 경찰서·지구대·파출소 제출을 검토해주세요. 「유실물법」은 관리자가 있는 건물에서 습득한 물건을 그 관리자에게 인계하도록 정하고 있으며(제10조), 제출 기한과 절차는 경찰이나 기관 규정을 확인해주세요.</p>
      <p className="text-muted-foreground">경찰에 제출한 물품은 게시글에서 &lsquo;찾음·반환 완료&rsquo;로 처리하지 말고, 보관 장소 변경에 제출한 경찰관서를 적어 이력을 남겨주세요. 소유자는 경찰민원24 유실물 검색으로 이어서 찾을 수 있습니다.</p>
      <nav className="flex flex-wrap gap-2" aria-label="장기 보관 기준">{LONG_TERM_CUSTODY_DAY_OPTIONS.map((d) => <Link key={d} href={`/items?view=longterm&days=${d}${orgQuery}`} aria-current={d === days ? "true" : undefined} className={`rounded-full border border-border px-3 py-1 ${d === days ? "bg-primary text-primary-foreground" : "bg-background"}`}>{d}일 이상</Link>)}</nav>
    </section>}
    <form className="flex flex-wrap gap-2"><input type="hidden" name="view" value={view} />{view === "longterm" && <input type="hidden" name="days" value={days} />}<label className="min-w-36 flex-1 text-sm">키워드<input name="q" defaultValue={p.q} maxLength={100} className="block w-full rounded-lg border border-border p-2" /></label><label className="min-w-36 flex-1 text-sm">보관 장소<input name="place" defaultValue={p.place} maxLength={200} className="block w-full rounded-lg border border-border p-2" /></label><label className="text-sm">정렬<Select name="sort" defaultValue={p.sort ?? "created"} className="block rounded-lg border border-border bg-card p-2"><option value="created">등록일순</option><option value="received">접수일순</option></Select></label>{scope.platform && <label className="text-sm">기관<Select name="org" defaultValue={p.org ?? ""} className="block rounded-lg border border-border bg-card p-2"><option value="">전체 기관</option>{institutions.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}</Select></label>}<button className="self-end rounded-lg bg-primary p-2 text-primary-foreground">조회</button></form>
    <ul className="space-y-3">{items.map((i) => { const c = readCustody(i.custody); return <li key={i.id} className="rounded-card border border-border bg-card p-4"><div className="flex items-start justify-between gap-2"><Link className="font-medium text-primary" href={`/post/${i.id}?type=found`}>{i.title}</Link>{showDays && <Link href={`/items/${i.id}/label`} className="shrink-0 rounded-full border border-border px-2 py-0.5 text-xs">라벨 인쇄</Link>}</div><p className="mt-1 text-sm">{i.custodyOrganization?.name ?? "기관 접수 전"} · {c?.place || "보관 장소 미등록"}</p><p className="text-xs text-muted-foreground">{c?.confirmedAt ? `접수: ${format(c.confirmedAt)}` : "작성자 신고 · 기관 미확인"} · 등록: {format(i.createdAt)}</p>{showDays && (() => { const elapsed = custodyDaysElapsed(custodyStartedAt(c?.confirmedAt, i.createdAt), now); return <p className={`text-xs ${elapsed >= days ? "font-medium text-destructive" : "text-muted-foreground"}`}>보관 {elapsed}일째</p>; })()}{i.pendingTransferOrganization && <p className="text-xs text-primary">{i.pendingTransferOrganization.name} 수령 확인 대기</p>}</li>; })}</ul>
    {!items.length && <p className="rounded-card border border-border p-6 text-sm text-muted-foreground">조회한 물품이 없습니다.</p>}
    <div className="flex gap-4 text-sm">{page > 1 && <Link href={href(page - 1)}>이전</Link>}<span>{page}페이지 · {total}건</span>{page * 20 < total && <Link href={href(page + 1)}>다음</Link>}</div>
    <details className="rounded-card border border-border p-4"><summary>최근 기관 처리 이력</summary><ul className="mt-3 space-y-2 text-sm">{activity.map((a) => <li key={a.id}><Link href={`/post/${a.postId}?type=found`} className="text-primary">물품 #{a.postId}</Link> · {a.institution} · {MANAGEMENT_ACTION_LABELS[a.action ?? ""] ?? "상태 변경"} · {a.fromStatus} → {a.toStatus} · {format(a.createdAt)}</li>)}</ul></details>
  </div>;
}
