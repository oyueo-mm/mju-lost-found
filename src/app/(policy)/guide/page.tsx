import type { Metadata } from "next";
import Link from "next/link";

import { KOREAN_SITE_NAME } from "@/lib/brand";
import { PRIVACY_CONTACT_TEAM, SUPPORT_EMAIL, SUPPORT_MAILTO } from "@/lib/contact";
import { guideFaqSchemaJson } from "@/lib/guideSchema";
import { SITE_DESCRIPTION } from "@/lib/siteSchema";

// 단계 4 G-2: "명지대 분실물"을 찾는 사람과 AI 검색이 출처로 삼을 수 있는
// 정적 안내 페이지. (policy) 그룹에 두어 로그인·동의 상태와 관계없이 열린다.
//
// 이 서비스에 실제로 있는 기능과 이미 확정된 문구만 적는다(지어낸 사실 금지).
// - 교내 협조 범위는 홈의 home.partners.body와 같은 사실만(2026-12-16 확정).
//   특정 경비실·사무실의 위치·운영 시간은 확인된 자료가 없어 적지 않는다.
// - 학교 공식 운영을 암시하지 않고, 신뢰를 깎는 라벨도 붙이지 않는다.
// - 경찰민원24 주소는 Lost112Notice와 같은 공개 검색 페이지.
// 한국어 검색 유입이 목적이라 정책 문서처럼 한국어만 둔다.
export const metadata: Metadata = {
  title: `명지대학교 분실물 찾는 법 | ${KOREAN_SITE_NAME}`,
  description:
    "명지대학교 교내에서 물건을 잃어버렸거나 주웠을 때: 습득물 검색, 분실물 등록과 알림, 습득물 등록, 돌려주는 방법, 교내에서 찾지 못했을 때 경찰민원24 안내.",
  alternates: { canonical: "/guide" },
};

const POLICE_LOST_ITEM_SEARCH = "https://minwon24.police.go.kr/cvlcpt/cvlcptAply.do?cvlcptId=MW-201";
const LINK_CLASS = "font-medium text-primary hover:opacity-80";

function In({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link href={href} prefetch={false} className={LINK_CLASS}>
      {children}
    </Link>
  );
}

type Section = { id: string; title: string; body: React.ReactNode };

const GUIDE_SECTIONS: Section[] = [
  {
    id: "lost",
    title: "물건을 잃어버렸어요",
    body: (
      <>
        <p>
          먼저 <In href="/found">습득물 보기</In>에서 캠퍼스(인문캠퍼스·자연캠퍼스)와 카테고리를 골라 최근에 올라온
          습득물을 확인하세요. <In href="/search">검색</In>에는 물건 이름을 적거나, 특징을 문장으로 적거나 사진을 올려
          비슷한 게시글을 찾을 수 있습니다.
        </p>
        <p>글 보기와 검색은 로그인 없이 할 수 있습니다.</p>
      </>
    ),
  },
  {
    id: "not-yet",
    title: "찾는 물건이 아직 올라오지 않았어요",
    body: (
      <>
        <p>
          <In href="/lost/new">분실물 글</In>을 올려 두면 등록한 물건과 비슷한 게시글을 추천해 드리고, 습득자가 글을 보고
          연락할 수 있습니다. <In href="/me/keyword-alerts">키워드 알림</In>을 등록하면 그 낱말이 들어간 새 글이 올라올 때
          알림을 받습니다.
        </p>
        <p>글 올리기, 채팅, 알림은 명지대학교 계정(@mju.ac.kr)으로 로그인한 뒤 이용할 수 있습니다.</p>
      </>
    ),
  },
  {
    id: "found",
    title: "물건을 주웠어요",
    body: (
      <>
        <p>
          <In href="/found/new">습득물 글</In>에 발견한 장소와 날짜, 사진을 올려 주세요. 신분증·학생증·카드처럼 이름이나
          학번이 보이는 물건은 그 부분이 보이지 않게 찍어 주세요.
        </p>
        <p>
          현재 보관 상태(직접 보관, 기관에 맡김 등)를 고를 수 있습니다. 직접 보관 중이라면 보관 위치를 공개하지 않아도
          되고, 돌려받는 방법은 채팅으로 정합니다. 주운 물건은 게시자에게 돌려주거나 경찰관서에 맡겨 주세요.
        </p>
      </>
    ),
  },
  {
    id: "return",
    title: "주인을 확인하고 돌려주려면",
    body: (
      <p>
        글의 채팅으로 이야기하세요. 글에 공개되지 않은 특징을 물어보면 주인인지 확인하기 쉽습니다. 물건을 돌려받거나 돌려준
        뒤에는 글 상태를 바꿔 두면 다른 사람이 헛걸음하지 않습니다.
      </p>
    ),
  },
  {
    id: "campus",
    title: "교내에서 물건을 맡기는 곳",
    body: (
      <p>
        이 서비스는 학생지원팀·채플 측의 습득물 관리·운영 협조와 일부 경비실과 협의한 이용 안내를 바탕으로 합니다. 습득물을
        기관에 맡겼다면 글에 맡긴 곳을 적어 주세요. 담당자가 접수를 확인하면 글에 &ldquo;기관 보관 중&rdquo;으로
        표시됩니다.
      </p>
    ),
  },
  {
    id: "police",
    title: "교내에서 찾지 못했어요",
    body: (
      <p>
        경찰에 신고된 습득물은{" "}
        <a href={POLICE_LOST_ITEM_SEARCH} target="_blank" rel="noopener noreferrer" className={LINK_CLASS}>
          경찰민원24 습득물 검색 <span aria-hidden="true">↗</span>
          <span className="sr-only">(새 창에서 열림)</span>
        </a>
        에서 확인할 수 있습니다.
      </p>
    ),
  },
  {
    id: "about",
    title: "누가 운영하나요",
    body: (
      <p>
        {KOREAN_SITE_NAME}는 {PRIVACY_CONTACT_TEAM}이 운영하는 {SITE_DESCRIPTION}입니다. 문의는{" "}
        <a href={SUPPORT_MAILTO} className={LINK_CLASS}>
          {SUPPORT_EMAIL}
        </a>
        로 보내 주세요.
      </p>
    ),
  },
];

export default function FindGuidePage() {
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-6">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: guideFaqSchemaJson() }} />
      <div className="flex flex-col gap-1.5">
        <p className="text-xs font-medium tracking-wide text-muted-foreground">이용 안내</p>
        <h1 className="text-xl font-semibold text-foreground">명지대학교 분실물 찾는 법</h1>
        <p className="text-sm text-muted-foreground break-keep">
          교내에서 물건을 잃어버렸거나 주웠을 때 {KOREAN_SITE_NAME}를 이렇게 이용하세요.
        </p>
      </div>
      <div className="flex flex-col gap-5 rounded-card border border-border bg-card p-5 text-sm text-foreground">
        {GUIDE_SECTIONS.map((section, i) => (
          <section
            key={section.id}
            id={section.id}
            aria-labelledby={`${section.id}-title`}
            className={`flex flex-col gap-1.5 ${i > 0 ? "border-t border-border pt-5" : ""}`}
          >
            <h2 id={`${section.id}-title`} className="font-semibold">
              {section.title}
            </h2>
            <div className="flex flex-col gap-2 leading-relaxed break-keep text-muted-foreground">{section.body}</div>
          </section>
        ))}
      </div>
    </div>
  );
}
