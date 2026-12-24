import { formatEffectiveDate } from "@/lib/auth/terms";
import Link from "next/link";
import { PRIVACY_POLICY_EFFECTIVE_DATE } from "@/lib/policy/privacyPolicy";
import { PRIVACY_CONTACT_TEAM, SUPPORT_EMAIL, SUPPORT_MAILTO } from "@/lib/contact";
import { LAST_ACTIVE_INTERVAL_MINUTES } from "@/lib/metrics/activityTime";
import { MIN_TERM_COUNT } from "@/lib/metrics/searchTerm";
import { SEARCH_TERM_RETENTION_DAYS } from "@/lib/retention/policy";

type Section = { title: string; body: React.ReactNode };

// 실제 보유정책은 lib/retention/policy.ts·service.ts, 탈퇴 처리는
// auth/withdrawal.ts를 따릅니다. 문서 편집으로 동의 버전을 바꾸지 않습니다.
const RETENTION_ROWS = [
  ["채팅 메시지 본문", "상대방의 대화 기록 유지를 위해 탈퇴 후 90일"],
  ["보낸 감사 후기(칭찬 태그·감사 메시지)", "받은 분의 기록이므로 받은 분이 숨기거나 탈퇴할 때까지. 탈퇴 즉시 프로필 공개와 감사 후기 모음 공개 동의가 해제되고 다시 공개되지 않으며, 보낸 사람은 ‘탈퇴한 사용자’로 표시"],
  ["반환 기록에 남긴 반환 확인", "상대방과 함께 쓰는 반환 기록이므로 반환 기록과 함께 보관하며, 탈퇴한 분의 계정은 식별정보를 제거한 ‘탈퇴한 사용자’로 연결"],
  ["반환 만족도와 분석 이용 동의 시각", "본인이 지우거나 탈퇴하거나 반환이 취소될 때까지. 탈퇴 즉시 본인의 만족도와 동의가 삭제되고 상대방의 답과 반환 기록은 그대로 둠"],
  ["신고·제재·이의신청 기록과 관련 증거(게시글·댓글·채팅·사진·감사 후기의 신고 시점 사본 포함)", "처리 중에는 보관하며, 처리 완료 후 1년. 이용 정지나 재가입 보류 사유가 남으면 계속 보관. 관련 관리자 열람 기록의 최소 보관기간(열람 후 1년)이 끝날 때까지 함께 보관할 수 있음"],
  ["재가입 보류 식별값", "원래 계정 식별자로 되돌릴 수 없는 값으로 보관하며, 이용 정지·미처리 신고 등 보류 사유가 모두 끝나면 즉시 삭제"],
  ["재가입 요청·처리 기록", "처리 후 1년"],
  ["관리자의 채팅 및 이름·소속 열람 기록", "최소 1년"],
  ["관리자의 운영 작업 기록(작업 관리자·작업 종류·대상 번호·시각)", "작업 후 1년"],
  ["관리자의 로그인·방문 기록(로그인 시각, 방문 시작·마지막 활동 시각)", "로그인·마지막 활동 후 1년"],
] as const;

const SECTIONS: Section[] = [
  {
    title: "1. 수집 항목과 방법",
    body: (
      <ul className="flex list-disc flex-col gap-2 pl-5">
        <li>
          <strong className="font-medium text-foreground">회원 정보</strong>: Google 계정 식별자, 이메일, 닉네임,
          동의·로그인 기록. Google 로그인으로 계정 정보를 받고, 이메일 인증 여부는 로그인 확인에만 사용합니다.
          내부 계정 이름은 이메일의 @ 앞부분으로 저장합니다.
        </li>
        <li>
          <strong className="font-medium text-foreground">이름·소속(학과·단과대학, 필수)</strong>: 회원 확인과 신고·분쟁
          처리를 위해 수집합니다. 동의 후 명지대 Google 계정 이름에서 가져오거나 직접 입력받으며, 다른 이용자에게 공개하지 않습니다.
        </li>
        <li>
          <strong className="font-medium text-foreground">이용자가 작성·제공한 정보</strong>: 게시글(제목·내용·장소·날짜·사진),
          댓글·답글, 채팅 메시지·사진, 감사 후기(칭찬 태그·감사 메시지, 보낸 사람·받은 사람과 관련 게시글·반환 기록·채팅방의 연결,
          작성·공개 시각, 보낸 분의 감사 후기 모음 공개 동의 시각),
          반환 확인, 반환 만족도(좋았어요·보통이에요·아쉬웠어요 중 선택과 분석 이용 동의 시각), 채팅방이 AI 추천 게시글에서 시작됐는지 여부, AI 추천에 표시한 &lsquo;이 물건 아니에요&rsquo;(두 게시글의 짝만 저장하고
          누른 사람은 기록하지 않음), 신고·이의신청·재가입 요청, 알림 설정·개선 제안, 단체 신청 정보(단체·연락처·신청 사유 등).
          외부 관계자 이용 승인 시에는 관리자가 이메일·이름·소속·캠퍼스를 입력합니다.
        </li>
        <li>
          <strong className="font-medium text-foreground">운영·보안 과정에서 생성되는 기록</strong>: 조회·알림 등 이용 내역,
          관리자 조치·열람 기록, 회원별 이용 일자·최근 이용 시각, 접속 정보·쿠키. 자동 수집 정보는 5항에서 안내합니다.
        </li>
      </ul>
    ),
  },
  {
    title: "2. 이용 목적과 동의",
    body: (
      <>
        <p>
          회원 가입·관리, 분실물·습득물 게시·검색·추천과 소통, 신고·분쟁 처리 및 부정 이용 방지, 이용 통계 작성과
          서비스 개선·보안을 위해 사용합니다. 마케팅·광고에는 이용하지 않으며, 목적이 바뀌면 미리 알리고 필요한 동의를 받습니다.
        </p>
        <p className="mt-2">
          감사 후기는 채팅에서 찾음 완료로 기록된 반환에 대해 물건을 돌려받은 분이 돌려준 분에게 보내는 선택 기능으로, 받은 분에게 전달하고
          받은 분이 확인·관리하며 신고·분쟁 처리에 이용합니다. 처음에는 받은 분만 볼 수 있고, 받은 분이 선택한 경우에만 받은 분의 프로필에
          칭찬 태그·감사 메시지·공개일이 표시됩니다. 보낸 사람의 닉네임·계정 정보는 표시하지 않지만, 메시지 내용으로 보낸 사람이 짐작될 수
          있습니다. 연락처·학번처럼 보이는 내용이 있는 후기는 공개되지 않으며, 받은 분은 언제든 비공개로 바꾸거나 목록에서 숨길 수 있습니다.
          보낸 분이 감사 후기 모음 공개에 동의하고, 받은 분도 감사 후기 모음 공개를 안내받은 뒤(이 개정 시행일 이후) 프로필에 공개한 후기만 누구나 볼 수
          있는 감사 후기 모음에 칭찬 태그·감사 메시지·공개일로 표시되며, 보낸 사람·받은 사람·물건·채팅방은 표시하지 않습니다. 시행일 전에 프로필에 공개한
          후기는 모음에 나오지 않습니다. 보낸 분은 동의를 철회하고 받은 분은 비공개로 바꿀 수 있으며, 어느 쪽이든 모음에서 바로 빠집니다.
        </p>
        <p className="mt-2">
          반환 확인은 반환의
          두 당사자가 선택해 남기는 것으로, 확인 여부는 두 당사자에게 표시되고 반환 기록의 신뢰도 확인에 이용합니다. 반환 만족도는 별도 동의를 받아야
          남길 수 있는 선택 항목이며, 남긴 본인만 봅니다. 동의하면 만족도를 반환 기록과 연결해 반환까지 걸린 기간, 물품 종류, 반환 경로(기관·개인),
          AI 추천에서 시작된 연락인지, 반환 뒤 30일 안의 재방문 여부와의 관계를 분석해 서비스 개선에만 이용합니다. 분석에는 이름·소속·연락처·글 내용을
          쓰지 않고, 재방문은 별도로 관리하는 키 없이는 계정과 연결할 수 없는 가명 값으로만 확인하며, 결과는 통계 권한이 있는 관리자에게만 집계로 보여 주며,
          응답 5건 미만 칸과, 같은 표의 합계나 두 표를 맞대어 빼는 방법으로 5건 미만의 답이 계산되지 않도록 함께 가린 칸이나 표는 숨깁니다. 세 개
          이상의 표를 조합한 추정까지 모두 막지는 못하므로 열람을 통계 권한이 있는 관리자로 제한합니다. 만족도와 동의는 본인이 지우거나(선택한 항목을 다시 누름)
          탈퇴하거나 반환이 취소될 때까지 보관하며, 그때 함께 삭제되어 분석에서 빠집니다. 동의하지 않아도 반환·감사 후기 등 다른 기능은
          그대로 이용할 수 있습니다. 이 항목들은 그 밖의 이용자에게 공개하지 않습니다. AI 추천의 &lsquo;이 물건 아니에요&rsquo; 표시는 그 게시글 작성자에게 같은
          추천을 다시 보이지 않게 하고 추천 정확도 개선에만 이용합니다.
        </p>
        <p className="mt-2">
          AI 검색·추천을 위해 게시글의 글과 사진을 서버 안에서 변환해 저장합니다. 검색에 입력한 사진은 결과를 만드는 데만
          사용하고 저장하지 않습니다. 검색에 입력한 글은 결과를 만드는 데 사용하고, 검색 글 자체는 저장하지 않으며 5항의 검색어
          통계(미리 정한 물품명·브랜드·모델·색상 등의 낱말만, 검색한 사람과 연결하지 않는 횟수)로만 집계합니다. 다만 요청 주소에
          포함된 검색어는 호스팅 접속 기록에 남을 수 있습니다.
        </p>
        <p className="mt-2">
          Google 로그인과 별도로 동의 화면에서 직접 동의해야 회원 기능을 이용할 수 있습니다. 동의하지 않아도 공개 게시글
          열람·검색은 가능합니다. 필수 동의(이름·소속 포함)를 철회하면 회원탈퇴로 처리됩니다.
        </p>
        <p className="mt-2">
          개인정보의 추가 이용은 원래 수집 목적과의 관련성, 수집 경위·기존 안내에 따른 예측 가능성, 이용자의 이익을 부당하게
          침해하는지, 식별값 변환·접근 제한·합계 표시·보관기간 등 안전조치를 기준으로 판단합니다. 운영팀은 이 기준의 충족 여부를
          점검하며, 요건을 충족하지 않는 추가 이용에는 별도의 동의 등 적법한 근거가 필요합니다.
        </p>
      </>
    ),
  },
  {
    title: "3. 보관기간과 파기",
    body: (
      <>
        <p>
          회원 정보는 계정 유지 중 보관하며, 작성한 콘텐츠는 직접 삭제하거나 운영상 삭제 사유가 생길 때까지 보관합니다.
          계정 비활성화는 데이터를 보존하는 기능으로, 같은 Google 계정으로 로그인하면 복구됩니다(알림 내역은 삭제).
        </p>
        <p className="mt-2">
          회원탈퇴 시 계정 식별정보·이름·소속·동의 기록, 알림·조회·이용 일자 기록, 최근 이용 시각, 단체 구성원·외부 승인 정보, 개선 제안,
          작성한 게시글·사진·댓글을 운영 DB·파일 저장소에서 즉시 삭제합니다. 다른 이용자의 댓글·답글과 연결된 글은 내용을 지운 상태로 남고,
          계정은 식별정보를 제거한 &lsquo;탈퇴한 사용자&rsquo;로 남습니다. 채팅 사진과 받은 감사 후기도 삭제합니다.
          다만 아래 표의 정보와 신고·분쟁 관련 정보는 예외로 보관합니다.
        </p>
        <div className="mt-3 overflow-x-auto rounded-lg border border-border">
          <table className="w-full text-left text-sm">
            <caption className="border-b border-border bg-muted/40 px-3 py-2 text-left font-medium text-foreground">
              탈퇴 후에도 보관하는 정보
            </caption>
            <thead className="border-b border-border">
              <tr>
                <th scope="col" className="w-2/5 px-3 py-2 font-medium text-foreground">정보</th>
                <th scope="col" className="px-3 py-2 font-medium text-foreground">기간·사유</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {RETENTION_ROWS.map(([item, period]) => (
                <tr key={item}>
                  <th scope="row" className="px-3 py-2 align-top font-normal">{item}</th>
                  <td className="px-3 py-2 align-top">{period}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-2">
          보관기간이 지난 정보는 매일 자동 정리하며, 전자 기록은 데이터베이스·파일 저장소에서 삭제합니다.
          탈퇴와 동시에 생성돼 남은 이용 일자 기록도 이때 삭제합니다. 법령상 보존 의무가 있으면 해당 기간을 따릅니다.
          자동 수집 정보의 보관기간은 5항과 같습니다.
        </p>
        <p className="mt-2">
          복구를 위해 DB·사진을 매일 암호화 백업합니다. 자동 백업은 최근 7일분, 주별 최근 4개, 월별 최근 3개를 보관하여
          최장 약 3개월간 남으며, 새 백업의 복원 검증이 성공하면 오래된 사본을 삭제합니다. 복원 검증에 실패한 자동 백업과
          예전 방식의 주별 백업은 자동으로 지워지지 않으므로, 운영자가 확인한 뒤 삭제할 때까지 위 기간보다 더 남을 수
          있으나 늦어도 6개월 안에 삭제합니다. 이와 별도로 서비스 변경 전에 만드는 수동 백업은 다음 변경의 복원 검증이 끝나면 운영자가 삭제하며, 늦어도 6개월 안에 삭제합니다. 백업에는 탈퇴·만료 전에 저장된 정보가 사본 삭제 때까지 남을 수 있으며, 복구와 복원 가능 여부
          확인(복원·변경 사전 시험) 외의 목적으로는 열람·이용하지 않습니다. 백업으로 서비스를 복구할 때는 다시 열기 전에 보관기간이 지난 정보를 정리 작업으로 다시 삭제합니다. 백업 이후의 탈퇴·삭제는 기존 데이터베이스를 읽을 수 있으면 확인해 다시 반영하고, 확인할 수 없으면 복구 시점을 공지해 다시 요청을 받습니다. 암호화한 백업 사본은
          4항의 클라우드 저장소에도 보관하며(서비스 변경 전에 만드는 사본 포함, 최장 약 3개월), 사본을 여는 키는 운영자만 가집니다.
        </p>
      </>
    ),
  },
  {
    title: "4. 처리 위탁과 제3자 제공",
    body: (
      <>
        <p>
          하위 수탁자는 각 업체의 공개 목록(
          <a href="https://vercel.com/legal/sub-processors" target="_blank" rel="noopener noreferrer" className="font-medium text-primary hover:opacity-80">Vercel</a>,{" "}
          <a href="https://supabase.com/legal/customer-resources/subprocessor-list" target="_blank" rel="noopener noreferrer" className="font-medium text-primary hover:opacity-80">Supabase</a>
          )에서 확인할 수 있습니다. 서비스가 직접 마케팅·광고 등 다른 목적으로 개인정보를 제3자에게 제공하지는 않습니다.
        </p>
        <p className="mt-2">
          서버 함수와 주 데이터베이스·파일 저장소는 서울 지역으로 설정되어 있습니다.
          다만 이 설정이 모든 처리를 국내로 제한하지는 않습니다. Vercel은 미국 등 수탁처리 지역에서 운영·보안 업무를 처리할 수
          있고, Supabase는 EU 데이터센터의 로그 처리, 미국 등에서의 지원·운영, 전 세계 CDN의 파일 전송을 안내하고 있습니다.
        </p>
        {/* [&_a]:underline: 본문 속 링크를 색만이 아니라 밑줄로도 구분(WCAG 1.4.1, axe link-in-text-block) */}
        <ul className="mt-2 flex list-disc flex-col gap-2 pl-5 [&_a]:underline [&_a]:underline-offset-2">
          <li>
            Vercel Inc. (<a href="mailto:privacy@vercel.com" className="text-primary hover:opacity-80">privacy@vercel.com</a>):
            서비스 요청 시 접속 정보와 서버가 처리하는 회원·콘텐츠 정보를 전송해 호스팅·서버 실행·정기 보유기간 정리·보안·오류 분석에 사용합니다.
            매일, 그리고 서비스 변경 전에는 서울 지역의 임시 서버에서 3항의 백업을 만들고 복원 검증·암호화를 처리하며(처리 항목은 백업에 포함된
            회원·작성·이용 기록과 이미지), 그 서버는 작업이 끝나면 삭제합니다.
            현재 Hobby 요금제의 서버 실행 로그 조회 보관기간은 1시간이며, 별도 플랫폼·보안 기록의 보관기간과 같지는 않습니다.
          </li>
          <li>
            Supabase Pte. Ltd. (<a href="mailto:privacy@supabase.io" className="text-primary hover:opacity-80">privacy@supabase.io</a>):
            서비스 이용 중 회원 정보·작성 정보·이용 기록·이미지를 데이터베이스·파일 저장소에 저장하고 실시간 채팅 알림을 전달합니다.
            지원 요청이나 보안 사고 대응 시 필요한 정보에
            국외에서 접근할 수 있습니다. 서비스 데이터의 보관·삭제는 3항에 따릅니다. 현재 Free 요금제의 로그 조회기간은
            1일이며, Supabase 제공 자동 백업·시점 복구(PITR)는 사용하지 않습니다. 로그 조회기간은 별도 플랫폼·보안 기록의
            삭제 기한과 같지는 않습니다.
          </li>
          <li>
            Cloudflare, Inc. (개인정보 보호책임자: 101 Townsend St., San Francisco, CA 94107, USA,{" "}
            <a href="https://www.cloudflare.com/privacypolicy/" target="_blank" rel="noopener noreferrer" className="font-medium text-primary hover:opacity-80">Cloudflare 개인정보 처리방침</a>):
            복구용 백업을 보관합니다. 이전 항목은 3항 백업에 포함된 회원·작성·이용 기록과 이미지이고, 이전 국가는
            미국(Cloudflare R2의 미국 지정 저장소)입니다. 운영자가 암호화한 파일을 매일, 그리고 서비스 변경 전에 암호화된 통신으로 전송합니다.
            이용 목적은 3항의 복구·복원 확인이며 보유기간도 3항과 같습니다. 국외 이전의 근거는 개인정보 보호법 제28조의8제1항제3호(서비스
            제공에 필요한 처리 위탁·보관)입니다. 이전을 원하지 않으면 7항의 이메일로 요청할 수 있으며, 백업 사본만 따로 제외할 수는 없어
            회원탈퇴로 처리합니다. 이미 만든 사본은 보관기간이 끝나면 삭제됩니다.
          </li>
        </ul>
        <p className="mt-2">
          지역 밖 처리에 관한 업체의 안내는{" "}
          <a href="https://vercel.com/docs/security/compliance" target="_blank" rel="noopener noreferrer" className="font-medium text-primary hover:opacity-80">Vercel</a>과{" "}
          <a href="https://supabase.com/legal/privacy-resources/data-residency-and-transfers-faq" target="_blank" rel="noopener noreferrer" className="font-medium text-primary hover:opacity-80">Supabase</a>
          에서 확인할 수 있습니다. 관련 문의·처리정지 요청은 7항의 운영팀 이메일로 할 수 있으며, 서비스 제공에 필수인 처리를
          중단하면 해당 기능의 이용이 제한될 수 있습니다.
        </p>
      </>
    ),
  },
  {
    title: "5. 자동 수집 정보와 쿠키",
    body: (
      <>
        <ul className="flex list-disc flex-col gap-2 pl-5">
          <li>
            <strong className="font-medium text-foreground">접속·보안 기록</strong>: 비로그인 AI 검색 이용량 제한을 위해
            IP를 되돌릴 수 없는 값으로 변환해 저장하고, 2일이 지난 기록을 수시로 삭제합니다. Vercel 접속·운영 기록에는
            IP, 브라우저·기기 정보(User-Agent), 요청 주소·오류, 회원 번호와 이름·소속 확인 결과(값 제외)가 포함될 수 있으며,
            업체의 보관기간에 따라 삭제됩니다. API 응답 시간·오류율은 회원 정보 없는 합계로 90일간 보관합니다.
          </li>
          <li>
            <strong className="font-medium text-foreground">쿠키</strong>: 로그인 유지·보안용 쿠키(세션은 30일 미이용 시
            만료, 로그아웃 시 삭제), 언어 설정(locale, 1년), 비로그인 게시글 조회수 중복 방지 식별값(anon_uid, 1년), 변경 안내를 닫은 시행일(1년)을 사용합니다.
          </li>
          <li>
            <strong className="font-medium text-foreground">방문 통계·브라우저 저장소</strong>: 방문 시각·화면 종류 등 방문
            요약과 미전송 조회 기록, 변경 안내를 닫은 시행일을 브라우저에 저장합니다. 방문 요약은 다음 방문 때 교체하며,
            7일이 지난 요약은 통계에 반영하지 않습니다. 서버에는 조회·방문 수, 로그인 여부·기기 종류·유입 경로·캠페인,
            방문 시간대·체류 시간·첫 화면·마지막 화면·화면 간 이동(바로 앞 화면 종류) 등의 개인을 식별할 수 없는 날짜별 합계만 저장합니다.
          </li>
          <li>
            <strong className="font-medium text-foreground">검색어 통계</strong>: 검색 개선과 찾는 물건의 수요 파악을 위해, 검색 글에서
            미리 정한 물품명·브랜드·모델·색상 등의 낱말만 골라 게시판·날짜별 검색 횟수와 결과가 없었던 횟수로 집계합니다. 그 밖의
            내용(이름·학번·전화번호·이메일·문장 등)은 저장하기 전에 버리고, 정한 낱말이 없는 검색은 글 없이 검색 횟수와 결과 유무만
            셉니다. 숫자는 브랜드·모델명과 함께 쓴 세 자리 이하 모델 번호 하나만 남기며, 검색 글에 숫자가 다섯 개 이상이면 숫자를
            남기지 않습니다. 검색한 사람·계정·IP·기기와 연결해 저장하지 않습니다. 낱말별 합계는 {SEARCH_TERM_RETENTION_DAYS}일간 보관 후
            삭제하며, 관리자 통계 화면에는 조회 기간에 {MIN_TERM_COUNT}회 이상 검색된 낱말만 표시합니다.
          </li>
          <li>
            <strong className="font-medium text-foreground">회원별 이용 일자</strong>: 로그인 상태로 이용한 날짜를 하루
            한 번 기록해 활성 회원·재방문 통계를 만듭니다. 회원과 대조할 수 있는 개인정보로 취급하며, 연간 이용 추이와
            전년 동월 비교를 위해 이용한 날로부터
            400일간 보관합니다(탈퇴 시 삭제는 3항 참고). 관리자 통계 화면·다운로드 파일에는 합계만 표시하며 회원별 이용 기록은
            표시하지 않습니다. 탈퇴하면 지난 기간의 활성 회원·재방문 통계도 줄어들 수 있습니다.
            다만 관리자 사용자 상세 보기에서는 보관 중인 기록의 최근 이용일(날짜만)을 확인할 수 있고, 관리자 계정의 기록은 7항의
            관리자 활동 화면에도 표시합니다.
          </li>
          <li>
            <strong className="font-medium text-foreground">최근 이용 시각</strong>: 로그인 상태로 화면을 보거나 조작한 가장 최근
            시각을 회원 계정에 하나만 저장합니다(최대 {LAST_ACTIVE_INTERVAL_MINUTES}분 간격으로 덮어쓰며 이력은 남기지 않음). 회원 관리와 부정 이용
            대응을 위해 관리자 사용자 상세 보기에만 표시하며(관리자 계정은 7항의 관리자 활동 화면에도 표시), 회원탈퇴 시 삭제합니다.
          </li>
          <li>
            <strong className="font-medium text-foreground">회원과 연결되지 않는 집계</strong>: 날짜·시간대별 로그인 횟수·조회 수·이용 회원 수와
            위 방문 통계 합계에는 회원 정보가 없으며, 보관 기한 없이 탈퇴 후에도 남습니다.
          </li>
        </ul>
        <p className="mt-2">
          브라우저 설정에서 쿠키·브라우저 저장소를 삭제하거나 차단할 수 있습니다. 로그인 쿠키를 거부하면 회원 기능을 이용할 수 없고,
          언어 쿠키를 거부하면 언어 선택이 유지되지 않습니다. 방문 통계·변경 안내용 저장소를 차단해도 서비스는 이용할 수 있습니다.
        </p>
      </>
    ),
  },
  {
    title: "6. 이용자의 권리와 행사 방법",
    body: (
      <>
        <p>
          내 정보에서 닉네임 변경, 이름·소속 확인과 정정 요청, 계정 비활성화·회원탈퇴·동의 철회를 할 수 있습니다.
          Google에서 가져온 이름·소속은 계정 정보를 고친 뒤 다시 로그인하면 반영됩니다. 작성한 콘텐츠는 해당 화면에서
          수정·삭제할 수 있으며, 개인정보 열람·정정·삭제·처리정지는 아래 문의처로 요청할 수 있습니다.
        </p>
        <p className="mt-2">
          탈퇴한 계정은 복구되지 않습니다. 다시 가입해도 이전 콘텐츠와 연결되지 않으며, 이용 정지·미처리 신고·제재·검토 전
          이의신청이 있으면 재가입 승인이 필요합니다. 활성 단체의 유일한 대표 관리자는 탈퇴·비활성화 전에 권한을 위임해야 합니다.
        </p>
      </>
    ),
  },
  {
    title: "7. 개인정보 보호와 문의",
    body: (
      <>
        <p>
          운영상 개인정보 조회는 관리자 권한으로 제한합니다. 운영자는 이용자 관리·신고 처리를 위해 이메일을 조회할 수 있으며,
          이름·소속은 처리 중인 신고의 당사자에 한해 사유를 입력해야 열람할 수 있습니다. 열람자·대상·신고·사유·시각을 기록합니다.
        </p>
        <p className="mt-2">
          관리 업무 점검과 권한 오남용 방지를 위해 관리자가 완료한 운영 작업(신고 처리·제재·게시물 조치·권한 변경·공지·설정 변경 등)의
          작업 관리자·작업 종류·대상 번호·시각을 기록하며, 내용은 저장하지 않고 작업 후 1년간 보관합니다. 같은 목적으로 관리자 계정의
          로그인 시각과 방문(로그인 상태로 30분 이상 쉬지 않고 이용한 구간)의 시작·마지막 활동 시각도 1년간 기록합니다. 방문한 화면,
          클릭, 검색어, 채팅 내용은 기록하지 않습니다. 관리자 활동 화면에는 이 기록과 관리자 계정의 최근 로그인·최근 이용 시각·이용
          일자를 관리자별로 표시하며, 각 관리자는 본인 기록만, 지정된 상위 관리자는 전체 관리자의 기록을 볼 수 있습니다.
        </p>
        <p className="mt-2">
          개인정보 보호업무와 열람·정정·삭제·처리정지 등 권리 행사 요청은 {PRIVACY_CONTACT_TEAM}(
          <a href={SUPPORT_MAILTO} className="break-all font-medium text-primary hover:opacity-80">{SUPPORT_EMAIL}</a>
          )으로 연락해주세요.
        </p>
        <p className="mt-2">명지대학교 분실물 센터는 {PRIVACY_CONTACT_TEAM}이 운영하는 교내 분실물·습득물 통합 조회·등록·관리 서비스입니다. 개인정보처리자는 {PRIVACY_CONTACT_TEAM}이며, 이 서비스가 명지대학교의 운영이나 보증을 의미하지는 않습니다.</p>
      </>
    ),
  },
];

export default function PrivacyPolicyPage() {
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-6">
      <div className="flex flex-col gap-1.5">
        <p className="text-xs font-medium tracking-wide text-muted-foreground">정책</p>
        <h1 className="text-xl font-semibold text-foreground">개인정보처리방침</h1>
      </div>

      <div className="flex flex-col gap-5 rounded-card border border-border bg-card p-5 text-sm leading-relaxed text-foreground">
        {SECTIONS.map((section, i) => (
          <section key={section.title} className={`flex flex-col gap-2 ${i > 0 ? "border-t border-border pt-5" : ""}`}>
            <h2 className="font-semibold">{section.title}</h2>
            <div className="text-muted-foreground">{section.body}</div>
          </section>
        ))}
      </div>

      {/* 변경 안내 바의 /policy/privacy#changes 링크를 유지합니다. */}
      <div id="changes" className="scroll-mt-24 space-y-3 text-sm leading-relaxed text-muted-foreground">
        <p>시행일: {formatEffectiveDate(PRIVACY_POLICY_EFFECTIVE_DATE)}</p>
        <Link href="/policy/privacy/history" className="inline-block font-medium text-primary hover:opacity-80">
          이전 개인정보처리방침 및 변경 내역
        </Link>
      </div>
    </div>
  );
}
