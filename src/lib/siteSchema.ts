import { ENGLISH_SITE_NAME, KOREAN_SITE_NAME } from "@/lib/brand";
import { PRIVACY_CONTACT_TEAM, SUPPORT_EMAIL } from "@/lib/contact";
import { PRODUCTION_HOST } from "@/lib/devstats/vercelDeployment.mjs";

// 홈의 구조화 데이터(JSON-LD). 검색 엔진·AI 검색이 서비스를 정확히 설명하게
// 이름·설명·사이트 검색 주소와 운영 주체를 적는다.
//
// 표기 원칙(2026-12-16 확정): 서비스 이름은 KOREAN_SITE_NAME, 운영 주체는
// 운영팀(PRIVACY_CONTACT_TEAM). 학교가 운영한다고 읽힐 값(학교를 publisher나
// parentOrganization으로 두는 것 등)은 넣지 않고, 신뢰를 깎는 라벨도 붙이지 않는다.
// 연락처는 처리방침·푸터에 이미 공개된 운영팀 주소만 쓴다.
//
// 한 개의 WebSite 객체로 둔다(@graph 아님): 회귀 검사
// (scripts/regression/core-headers-and-discovery.py)가 최상위 name을 읽는다.
export const SITE_DESCRIPTION = "교내 분실물 및 습득물 통합 조회·등록·관리 서비스";

export function siteSchema(host: string = PRODUCTION_HOST) {
  const url = `https://${host}/`;
  return {
    "@context": "https://schema.org",
    "@type": "WebSite",
    name: KOREAN_SITE_NAME,
    alternateName: ENGLISH_SITE_NAME,
    description: SITE_DESCRIPTION,
    inLanguage: "ko",
    url,
    publisher: {
      "@type": "Organization",
      name: PRIVACY_CONTACT_TEAM,
      url,
      email: SUPPORT_EMAIL,
    },
    potentialAction: {
      "@type": "SearchAction",
      target: { "@type": "EntryPoint", urlTemplate: `https://${host}/search?q={search_term_string}` },
      "query-input": "required name=search_term_string",
    },
  };
}

// <script> 안에 넣을 문자열. `<`를 이스케이프해 본문이 태그를 닫지 못하게 한다.
export function siteSchemaJson(host?: string): string {
  return JSON.stringify(siteSchema(host)).replace(/</g, "\\u003c");
}
