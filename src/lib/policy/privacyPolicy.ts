// 개인정보처리방침 개정 이력 -- the one place a policy revision is recorded.
// The newest entry's date is the policy's 시행일 (shown in its §11 and by
// the in-service notice, lib/policy/privacyNotice.ts); §11 lists them all.
//
// A revision is a document change. It never asks anyone to consent again
// by itself: the consent screen and its versions live apart
// (auth/terms.ts), and are changed only when the consent itself is.
//
// How a change is handled (decide per change; when unsure, have it
// reviewed rather than calling it notice-only):
//  - notice: wording, typos, clearer explanations, a processor or a
//    retention detail described more exactly, processing the policy already
//    covers, a shorter retention or a deletion added. Add an entry here
//    with consent "notice"; nothing else changes.
//  - the consent screen's text changes but what members agreed to does
//    not (it only explains more): bump CURRENT_PRIVACY_VERSION in
//    auth/terms.ts and keep the earlier version in ACCEPTED_PRIVACY_VERSIONS
//    -- new consents record exactly what they saw, no one is asked again.
//  - a change that needs everyone's new consent (a new required item, a new
//    purpose outside what was agreed and not otherwise allowed, a longer
//    retention, a new third-party provision): bump CURRENT_PRIVACY_VERSION
//    and drop the versions that no longer suffice from
//    ACCEPTED_PRIVACY_VERSIONS; members on them see the consent screen once.
//    Record it here with consent "reconsent".
//  - an optional purpose (marketing, ...) gets its own optional consent,
//    never part of the required one, and never blocks the service.
// Never add a consent for processing the service does not actually do.

export type PrivacyPolicyRevision = {
  date: string; // KST day the revision took effect on Production
  summary: string; // what changed, one sentence (shown in §11; the newest also in the notice)
  consent: "notice" | "reconsent";
  // History-page presentation only; summary remains the full notice text.
  history?: { summary: string; before: string; after: string };
};

// Newest first. The first entry's date must be the day it reaches
// Production -- set it at the release.
export const PRIVACY_POLICY_REVISIONS: readonly PrivacyPolicyRevision[] = [
  {
    // 게시할 때 확정: 시행일 = Production 게시일 + 7일(안내 기간). 그날까지 클라우드 백업을 켜지 않는다
    // (docs/operations/PRODUCTION-OPS.md 5장). 직전 방침의 보존본도 게시 때 만든다.
    date: "2027-01-06",
    summary:
      "3·4항에 복구용 백업의 클라우드 보관을 추가했습니다: 암호화한 백업 사본을 Cloudflare, Inc.의 미국 지정 저장소에도 보관하며(이전 항목은 백업에 포함된 기록·이미지, 매일과 서비스 변경 전 전송), 보유기간은 최장 약 3개월이고 여는 키는 운영자만 가집니다. 수집 항목·이용 목적·보관기간은 바뀌지 않습니다. 백업 작성·복원 검증·암호화는 Vercel Inc.의 서울 지역 임시 서버에서 처리합니다.",
    consent: "notice",
    history: {
      summary: "복구용 백업의 클라우드(국외) 보관 안내",
      before: "3·4항: 백업 사본을 두는 곳과 국외 보관 안내 없음",
      after:
        "3항: 암호화한 사본을 클라우드 저장소에도 보관(최장 약 3개월, 여는 키는 운영자만). 4항: 수탁자 Cloudflare, Inc. 추가(이전 항목·국가 미국·시기와 방법·근거·거부 방법), Vercel Inc.의 업무에 서울 지역 임시 서버의 백업 처리 추가",
    },
  },
  {
    // Preview: set to the actual KST day it reaches Production (단계 5). If the
    // 2026-12-15 revision reached Production on an earlier day, add its archive
    // (history/<commit>) before this one is released.
    date: "2026-12-23",
    summary:
      "1·2·3항에 단계 5 선택 기능을 추가했습니다: 반환 확인, 별도 동의를 받는 반환 만족도(정해진 선택지, 본인만 보며 반환 기간·물품 종류·반환 경로·추천 이용·재방문과의 관계를 가명 집계로만 분석, 지우거나 탈퇴하면 삭제), AI 추천의 ‘이 물건 아니에요’ 표시(게시글 짝만 저장), 보낸 분과 받은 분이 모두 동의한 감사 후기만 이름 없이 보여 주는 감사 후기 모음(동의 철회 가능, 탈퇴 시 해제). 또 3항의 백업 안내를 실제 운영에 맞게 정정했습니다(매일 백업, 자동 백업 최근 7일분·주별 4개·월별 3개 보관으로 최장 약 3개월, 복원 검증에 실패한 사본과 예전 주별 사본은 운영자 확인 뒤 삭제하며 늦어도 6개월, 서비스 변경 전 수동 백업은 다음 변경의 복원 검증 뒤 삭제하며 늦어도 6개월). 필수 수집 항목·문의처 변경 없음. 백업 보관 안내가 바뀌어 기존 회원은 로그인할 때 개인정보 수집·이용 동의 화면에서 한 번 다시 동의합니다.",
    consent: "reconsent",
    history: {
      summary: "반환 확인·만족도·추천 피드백·감사 후기 모음 안내",
      before: "감사 후기는 받은 분 프로필에만 공개, 반환 확인·만족도·추천 피드백 안내 없음",
      after:
        "1항 항목 추가(반환 확인, 반환 만족도와 분석 이용 동의 시각, 채팅방의 AI 추천 시작 여부, 추천 ‘이 물건 아니에요’ 게시글 짝, 감사 후기 모음 공개 동의 시각), 2항 이용·공개 범위(모음은 보낸 분 동의와 시행일 이후 받은 분의 공개가 모두 있을 때만 이름 없이, 철회 가능; 반환 확인은 두 당사자에게 표시; 만족도는 별도 동의 시에만 반환 기록과 연결해 가명·5건 미만 가림 집계로 통계 권한 관리자만 열람, 지우면 철회), 3항 탈퇴 시 모음 동의 해제·반환 기록 보관, 만족도·동의는 지우기·탈퇴·반환 취소 때 삭제, 3항 백업 안내를 실제 운영(매일 백업, 자동 백업 일 7·주 4·월 3 보관, 복원 검증 실패본·예전 주별 사본은 운영자 확인 뒤 삭제하며 늦어도 6개월, 수동 백업은 다음 변경 검증 뒤 삭제·늦어도 6개월, 백업으로 복구할 때 보관기간 지난 정보 재삭제·백업 이후 탈퇴·삭제 재반영 또는 공지)에 맞게 정정, 동의 화면에도 백업의 보관·목적·파기 안내를 넣고 기존 회원 재동의",
    },
  },
  {
    // Preview: set to the actual KST day it reaches Production
    date: "2026-12-23",
    summary: "7항의 서비스 운영 주체 안내를 정리하고(개인정보처리자는 명지대학교 분실물 센터 운영팀), 이용약관 9조도 같은 취지로 바꿨습니다. 수집 항목·보관기간·문의처 변경 없음.",
    consent: "notice",
    history: {
      summary: "7항 운영 주체 안내 문구 정리",
      before: "7항: 학생들이 자체 운영하는 서비스이며 학교 공식 서비스·부서가 아니라는 안내",
      after: "7항: 명지대학교 분실물 센터 운영팀이 운영하는 교내 분실물·습득물 통합 조회·등록·관리 서비스, 개인정보처리자는 운영팀이며 학교의 운영·보증을 의미하지 않는다는 안내(개인정보 문의처 동일)",
    },
  },
  {
    // Preview: set to the actual KST day it reaches Production (S3-DATA)
    date: "2026-12-23",
    summary:
      "5항에 검색어 통계(검색 글에서 미리 정한 물품명·브랜드·모델·색상 등의 낱말만 골라 게시판·날짜별 검색 횟수와 결과 없음 횟수로 집계, 이름·학번·전화번호·이메일·문장 등 그 밖의 내용은 저장 전에 버림, 정한 낱말이 없는 검색은 횟수와 결과 유무만, 검색한 사람과 연결하지 않음, 90일 보관, 3회 이상 검색된 낱말만 관리자 통계에 표시)와 방문 통계의 화면 간 이동 합계를 추가하고, 2항의 검색 글 안내를 이에 맞춰 고쳤습니다.",
    consent: "notice",
    history: {
      summary: "검색어 통계·화면 간 이동 합계 안내, 2항 검색 글 안내 정정",
      before:
        "2항: 검색에 입력한 문장·사진은 결과를 만드는 데만 사용하고 저장하지 않음. 5항: 검색어 통계 안내 없음, 방문 통계는 첫 화면·마지막 화면 등의 합계",
      after:
        "2항: 사진은 저장하지 않고, 검색 글도 저장하지 않으며 정한 낱말만 5항 검색어 통계로 집계. 5항: 물품명·브랜드·모델·색상 등 낱말별 검색·결과 없음 횟수(90일 보관, 3회 이상만 표시), 낱말이 없는 검색은 횟수·결과 유무만, 화면 간 이동 합계 추가",
    },
  },
  {
    // Preview: set to the actual KST day it reaches Production
    date: "2026-11-05",
    summary:
      "감사 후기(칭찬 태그·감사 메시지, 보낸 사람·받은 사람과 반환 기록의 연결)를 1항에, 전달·받은 분의 선택에 따른 프로필 공개 범위를 2항에, 회원탈퇴 시 처리(받은 후기 삭제, 보낸 후기는 받은 분에게 남되 공개 해제)를 3항에 추가했습니다.",
    consent: "notice",
    history: {
      summary: "감사 후기 처리와 탈퇴 시 처리 안내",
      before: "감사 후기 처리·공개·탈퇴 시 처리 안내 없음",
      after: "감사 후기 항목·목적·공개 범위와 탈퇴 시 처리(받은 후기 삭제, 보낸 후기 공개 해제) 명시",
    },
  },
  {
    // Preview: set to the actual KST day it reaches Production
    date: "2026-10-18",
    summary:
      "관리자 계정의 로그인 시각과 방문(로그인 상태의 이용 구간) 시작·마지막 활동 시각 기록(1년 보관, 화면·검색어·채팅 내용은 기록하지 않음)을 3·7항에 추가했습니다.",
    consent: "notice",
    history: {
      summary: "관리자 로그인·방문 기록 안내",
      before: "관리자 운영 작업 기록만 안내",
      after: "관리자 로그인·방문 시작·마지막 활동 시각 기록(1년 보관) 추가",
    },
  },
  {
    date: "2026-10-17",
    summary:
      "관리자가 완료한 운영 작업 기록(작업 관리자·종류·대상 번호·시각, 1년 보관)과 관리자 활동 화면에서 관리자 계정의 이용 기록을 관리자별로 표시하는 범위(본인·지정된 상위 관리자)를 3·5·7항에 추가했습니다.",
    consent: "notice",
    history: {
      summary: "관리자 운영 작업 기록·관리자 활동 화면 안내",
      before: "관리자 조치·열람 기록 항목만 안내, 운영 작업 기록의 보관기간 없음, 이용 기록은 관리자 사용자 상세에만 표시",
      after: "운영 작업 기록 1년 보관, 관리자 계정의 이용 기록을 관리자 활동 화면에 표시(본인·지정된 상위 관리자만)",
    },
  },
  {
    date: "2026-10-17",
    summary:
      "관리자 사용자 상세에 최근 이용 시각(로그인 상태의 가장 최근 활동 시각 1개, 최대 5분 간격으로 덮어씀, 회원탈퇴 시 삭제)을 표시하고, 시간대별 이용 회원 수 합계와 변경 안내를 닫은 기록(쿠키, 1년)을 안내에 추가했습니다.",
    consent: "notice",
    history: {
      summary: "최근 이용 시각·시간대별 이용 회원 수·안내 닫기 쿠키 안내",
      before: "관리자 사용자 상세에 최근 이용일(날짜)만 표시, 시간대별 로그인 횟수·조회 수 합계",
      after: "최근 이용 시각 1개 저장·관리자 상세 표시(탈퇴 시 삭제), 시간대별 이용 회원 수 합계, 안내 닫기 쿠키(1년)",
    },
  },
  {
    date: "2026-10-16",
    summary: "회원별 이용 일자 통계(400일 보관, 회원탈퇴 시 삭제)를 안내하고, 처리방침을 간소화했습니다. 개인정보 문의처·처리 지역·백업 안내와 추가 이용 판단 기준을 보완했습니다.",
    consent: "notice",
    history: {
      summary: "회원별 이용 일자: 400일 보관·탈퇴 시 삭제 안내",
      before: "회원별 이용 일자 보관·삭제 안내 없음",
      after: "이용 통계 목적, 400일 보관·탈퇴 시 삭제 명시",
    },
  },
  {
    date: "2026-10-16",
    summary: "방문 통계에 방문 시간·체류 시간·이탈 화면의 시간대·구간별 합계를 추가하고, 이를 위해 브라우저 저장소에 현재 방문의 요약을 보관한다는 내용을 8조에 추가했습니다.",
    consent: "notice",
    history: {
      summary: "방문 시간대·체류 시간·첫/마지막 화면 집계 추가",
      before: "조회·방문 수, 기기·유입 경로 등 합계 안내",
      after: "방문 시간대·체류 시간·첫/마지막 화면 집계와 방문 요약 저장 안내 추가",
    },
  },
  {
    date: "2026-10-16",
    summary: "8조 방문 통계의 날짜별 합계에 접속 기기 종류(모바일·PC·태블릿·기타)를 추가했습니다.",
    consent: "notice",
    history: {
      summary: "접속 기기 종류별 방문 통계 추가",
      before: "기기 종류별 통계 안내 없음",
      after: "모바일·PC·태블릿·기타별 합계 안내 추가",
    },
  },
  {
    date: "2026-10-15",
    summary: "8조에 방문 통계용 브라우저 저장소 안내를 추가했습니다.",
    consent: "notice",
    history: {
      summary: "방문 통계·브라우저 저장소 사용 안내 추가",
      before: "방문 통계용 브라우저 저장소 별도 안내 없음",
      after: "방문 통계용 저장소 사용과 삭제·차단 선택권 안내",
    },
  },
  {
    date: "2026-10-14",
    summary: "이름, 소속(학과·단과대학)을 개인정보 수집·이용 동의의 필수 항목에 추가했습니다(1조).",
    consent: "reconsent",
    history: {
      summary: "이름·소속 수집을 필수 동의로 변경",
      before: "이름·소속 별도 선택 동의",
      after: "개인정보 수집·이용의 필수 동의에 포함",
    },
  },
];

export const PRIVACY_POLICY_EFFECTIVE_DATE = PRIVACY_POLICY_REVISIONS[0].date;
export const LATEST_PRIVACY_POLICY_REVISION = PRIVACY_POLICY_REVISIONS[0];
