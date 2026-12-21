import { KOREAN_SITE_NAME } from "@/lib/brand";
import { PRODUCTION_HOST } from "@/lib/devstats/vercelDeployment.mjs";

// /guide 의 구조화 데이터(FAQPage JSON-LD). 검색 엔진·AI 답변 도구가 "명지대 분실물
// 어디서 찾아" 같은 질문에 이 서비스의 사실을 그대로 인용하게 한다(GEO).
// 답변은 /guide 본문에 이미 있는 사실만 요약한다(지어낸 사실·학교 공식 운영
// 암시 금지, 특정 경비실·사무실 위치·운영 시간 없음).
export const GUIDE_FAQ: ReadonlyArray<{ question: string; answer: string }> = [
  {
    question: "명지대학교에서 잃어버린 물건은 어떻게 찾나요?",
    answer: `${KOREAN_SITE_NAME}의 습득물 목록에서 캠퍼스(인문캠퍼스·자연캠퍼스)와 카테고리를 고르거나, 검색에 물건 이름·특징을 적거나 사진을 올려 비슷한 게시글을 찾을 수 있습니다. 글 보기와 검색은 로그인 없이 할 수 있습니다.`,
  },
  {
    question: "찾는 물건이 아직 올라오지 않았으면 어떻게 하나요?",
    answer: "분실물 글을 올려 두면 비슷한 게시글을 추천받고 습득자가 연락할 수 있습니다. 키워드 알림을 등록하면 그 낱말이 들어간 새 글이 올라올 때 알림을 받습니다. 글 올리기·채팅·알림은 명지대학교 계정(@mju.ac.kr)으로 로그인해야 합니다.",
  },
  {
    question: "교내에서 물건을 주웠을 때는 어떻게 하나요?",
    answer: "습득물 글에 발견한 장소와 날짜, 사진을 올려 주세요. 신분증·학생증·카드처럼 이름이나 학번이 보이는 물건은 그 부분이 보이지 않게 찍어 주세요. 주운 물건은 게시자에게 돌려주거나 경찰관서에 맡겨 주세요.",
  },
  {
    question: "교내에서 물건을 찾지 못했을 때는 어떻게 하나요?",
    answer: "경찰에 신고된 습득물은 경찰민원24 습득물 검색에서 확인할 수 있습니다.",
  },
];

export function guideFaqSchema(host: string = PRODUCTION_HOST) {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    inLanguage: "ko",
    url: `https://${host}/guide`,
    mainEntity: GUIDE_FAQ.map(({ question, answer }) => ({
      "@type": "Question",
      name: question,
      acceptedAnswer: { "@type": "Answer", text: answer },
    })),
  };
}

// <script> 안에 넣을 문자열. `<`를 이스케이프해 본문이 태그를 닫지 못하게 한다.
export function guideFaqSchemaJson(host?: string): string {
  return JSON.stringify(guideFaqSchema(host)).replace(/</g, "\\u003c");
}
