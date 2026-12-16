import { KOREAN_SITE_NAME } from "@/lib/brand";
import { PRIVACY_CONTACT_TEAM, SUPPORT_EMAIL } from "@/lib/contact";
import { SITE_DESCRIPTION } from "@/lib/siteSchema";

// 단계 4 G-4: AI 검색·답변 도구가 읽는 서비스 소개 요약(llms.txt).
// 정적 사실만 적는다: 서비스 명칭, 운영 주체, 로그인 없이 열리는 공개 페이지,
// 개인정보 비수집 범위. 학교 공식 운영을 암시하지 않고, 협력 범위는 홈·/guide와
// 같은 사실(학생지원팀·채플 측 습득물 관리·운영 협조, 일부 경비실과 이용 안내
// 협의)만 쓴다. 게시글 개별 주소는 나열하지 않는다(G-3 색인 기준 참고).
export function buildLlmsTxt(origin: string): string {
  return `# ${KOREAN_SITE_NAME}

> ${KOREAN_SITE_NAME}는 ${PRIVACY_CONTACT_TEAM}이 운영하는 ${SITE_DESCRIPTION}입니다. 명지대학교 교내(인문캠퍼스·자연캠퍼스)에서 잃어버렸거나 주운 물건의 게시글을 찾고, 올리고, 돌려주는 과정을 돕습니다.

## 알아 둘 점

- 글 보기와 검색은 로그인 없이 할 수 있습니다. 글 올리기, 채팅, 알림은 명지대학교 계정(@mju.ac.kr)으로 로그인해야 합니다.
- 습득물 관리와 운영은 학생지원팀·채플 측의 협조를 받고, 일부 경비실과 이용 안내를 협의했습니다. 학교 전체의 공식 서비스라는 뜻은 아닙니다.
- 신분증·학생증처럼 이름이 보이는 물건은 사진에서 그 부분을 가리도록 안내합니다.
- 교내에서 찾지 못한 물건은 경찰민원24 습득물 검색을 안내합니다.

## 공개 페이지

- [이용 안내: 명지대학교 분실물 찾는 법](${origin}/guide): 잃어버렸을 때, 주웠을 때, 돌려주는 방법
- [습득물 목록](${origin}/found): 교내에서 주운 물건의 최근 글
- [분실물 목록](${origin}/lost): 잃어버린 물건을 찾는 글
- [검색](${origin}/search): 물건 이름·특징·사진으로 게시글 찾기

## 문의

- 운영팀: ${SUPPORT_EMAIL}
`;
}
