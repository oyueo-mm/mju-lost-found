import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { PrintLabelButton } from "@/components/items/PrintLabelButton";
import { requireReadyUser } from "@/lib/auth/session";
import { prisma } from "@/lib/db/prisma";
import { officerScope } from "@/lib/institution/service";
import { qrSvg } from "@/lib/metrics/qrDownloads";
import { buildCustodyLabel } from "@/lib/posts/custodyLabel";

export const metadata: Metadata = { title: "보관 라벨", robots: { index: false, follow: false } };

// O-4 보관 라벨: 담당 기관이 실물 봉투·보관함에 붙일 라벨(62×40mm)을 인쇄한다.
// 담당 기관이 보관 중인 물품만(전체 관리자는 기관이 접수한 모든 물품). 라벨에는
// 개인정보가 섞일 수 있는 자유 입력을 싣지 않는다(lib/posts/custodyLabel.ts).
// 인쇄할 때는 라벨만 보이고 사이트 머리말·안내는 숨긴다.
const PRINT_CSS = `
@media print {
  @page { margin: 6mm; }
  body * { visibility: hidden !important; }
  .custody-label, .custody-label * { visibility: visible !important; }
  .custody-label { position: absolute; left: 0; top: 0; box-shadow: none !important; border-color: #000 !important; background: #fff !important; color: #000 !important; }
}`;

export default async function CustodyLabelPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: raw } = await params;
  if (!/^\d{1,9}$/.test(raw)) notFound();
  const id = Number(raw);
  const user = await requireReadyUser("write", `/items/${id}/label`);
  const scope = await officerScope(user.id);
  if (!scope) notFound();
  const post = await prisma.foundPost.findUnique({
    where: { id },
    select: {
      id: true, category: true, categoryCode: true, subcategory: true, campus: true, foundAt: true, foundDate: true, createdAt: true,
      custody: true, removedAt: true, custodyOrganizationId: true, custodyOrganization: { select: { name: true } },
    },
  });
  // 기관이 접수한 물품만, 담당 기관 계정은 자기 기관이 보관 중인 것만.
  if (!post || post.removedAt || post.custodyOrganizationId == null) notFound();
  if (!scope.platform && post.custodyOrganizationId !== scope.organizationId) notFound();

  const label = buildCustodyLabel(post);
  const qr = `data:image/svg+xml;base64,${Buffer.from(await qrSvg(label.url)).toString("base64")}`;
  const rows: [string, string | null][] = [
    ["분류", label.category],
    ["습득", [label.foundOn, label.campus].filter(Boolean).join(" · ")],
    ["접수", [label.receivedOn, label.institution].filter(Boolean).join(" · ") || null],
    ["보관", label.place],
  ];

  return (
    <div className="space-y-4">
      <style>{PRINT_CSS}</style>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold">보관 라벨</h1>
          <p className="text-sm text-muted-foreground">62×40mm 라벨 기준입니다. 인쇄 대화상자에서 배율을 100%(실제 크기)로 두세요.</p>
        </div>
        <div className="flex gap-2">
          <Link href={`/post/${post.id}?type=found`} className="rounded-lg border border-border px-4 py-2 text-sm">게시글</Link>
          <PrintLabelButton />
        </div>
      </div>
      <section
        aria-label={`물품 ${label.number} 보관 라벨`}
        className="custody-label flex h-[40mm] w-[62mm] gap-[2mm] overflow-hidden rounded-sm border border-border bg-white p-[2.5mm] text-black"
      >
        <div className="flex min-w-0 flex-1 flex-col">
          <p className="shrink-0 truncate text-[6.5pt] leading-tight">명지대학교 분실물 센터</p>
          <p className="shrink-0 text-[15pt] font-bold leading-tight tracking-tight">{label.number}</p>
          <dl className="mt-[1mm] min-h-0 space-y-[0.4mm] overflow-hidden text-[7pt] leading-tight">
            {rows.filter(([, v]) => v).map(([k, v]) => (
              <div key={k} className="flex gap-[1mm]">
                <dt className="shrink-0 font-semibold">{k}</dt>
                <dd className="line-clamp-2 min-w-0 break-keep [overflow-wrap:anywhere]">{v}</dd>
              </div>
            ))}
          </dl>
        </div>
        <div className="flex w-[22mm] shrink-0 flex-col items-center justify-center">
          {/* eslint-disable-next-line @next/next/no-img-element -- inline SVG data URI, nothing to optimize */}
          <img src={qr} alt={`게시글 ${label.number} QR`} className="h-[22mm] w-[22mm]" />
          <p className="mt-[0.5mm] text-center text-[5.5pt] leading-tight">QR로 게시글 확인</p>
        </div>
      </section>
      <p className="text-xs text-muted-foreground">라벨에는 글 번호·분류·날짜·캠퍼스·담당 기관·보관 장소만 들어갑니다. 제목·설명·발견 장소 문장은 이름이나 연락처가 섞일 수 있어 넣지 않습니다.</p>
    </div>
  );
}
