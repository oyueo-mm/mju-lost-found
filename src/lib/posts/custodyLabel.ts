// O-4 보관 라벨: 담당 기관이 실물 봉투·보관함에 붙이는 인쇄 라벨의 내용.
//
// 개인정보가 섞일 수 있는 자유 입력(제목·설명·발견 장소 문장)은 라벨에 싣지
// 않는다. 학생증 주인 이름처럼 제목에 이름이 들어가는 일이 흔하고, 라벨은
// 보관함 앞에서 누구나 볼 수 있기 때문이다. 싣는 값은 글 번호, 분류(정해진
// 목록의 라벨, 목록 밖 값은 "기타"), 캠퍼스, 날짜, 담당 기관 이름과 담당자가
// 적은 보관 장소, 공개 게시글로 가는 QR뿐이다.
import { ko } from "@/lib/i18n/messages/ko";
import { categoryLabelKey, postCategoryLabelKeys } from "@/lib/i18n/labels";
import { PRODUCTION_HOST } from "@/lib/devstats/vercelDeployment.mjs";
import { dbDateToDateOnly } from "./eventDate";
import { kstDateOnly } from "./eventPeriod";
import { readCustody } from "./custodySchema";

export type CustodyLabelSource = {
  id: number;
  category: string;
  categoryCode: string | null;
  subcategory: string | null;
  campus: string;
  foundAt: Date | null;
  foundDate: Date | null;
  createdAt: Date;
  custody: unknown;
  custodyOrganization: { name: string } | null;
};

export type CustodyLabel = {
  number: string;
  category: string;
  campus: string;
  foundOn: string | null;
  receivedOn: string | null;
  institution: string | null;
  place: string | null;
  url: string;
};

// 라벨 QR은 실물에 오래 붙어 있으므로 Preview에서 만들어도 Production 주소를 쓴다.
export function custodyLabelUrl(id: number): string {
  return `https://${PRODUCTION_HOST}/post/${id}?type=found`;
}

function labelCategory(post: Pick<CustodyLabelSource, "category" | "categoryCode" | "subcategory">): string {
  const { categoryKey, subcategoryKey } = postCategoryLabelKeys(post);
  if (categoryKey) return subcategoryKey ? `${ko[categoryKey]} · ${ko[subcategoryKey]}` : ko[categoryKey];
  const legacy = categoryLabelKey(post.category);
  return legacy ? ko[legacy] : ko["taxonomy.category.etc"];
}

export function buildCustodyLabel(post: CustodyLabelSource): CustodyLabel {
  const custody = readCustody(post.custody);
  const foundOn = post.foundDate ? dbDateToDateOnly(post.foundDate) : post.foundAt ? kstDateOnly(post.foundAt) : null;
  const confirmed = custody?.confirmedAt ? new Date(custody.confirmedAt) : null;
  return {
    number: `#${post.id}`,
    category: labelCategory(post),
    campus: post.campus,
    foundOn,
    receivedOn: confirmed && !Number.isNaN(confirmed.getTime()) ? kstDateOnly(confirmed) : null,
    institution: post.custodyOrganization?.name ?? custody?.institution ?? null,
    place: custody?.place || null,
    url: custodyLabelUrl(post.id),
  };
}
