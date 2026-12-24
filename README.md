<div align="center">

<img src="public/icon-192.png" alt="" width="72" height="72">

# 명지대학교 분실물 센터

**MJU Find** · 교내 분실물과 습득물을 한곳에서 찾고, 등록하고, 돌려주는 서비스

[**서비스 바로가기 →**](https://mju-find.vercel.app)

🏆 2026학년도 명지대학교 바이브코딩 실전활용 경진대회 **장려상**

<br>

<picture>
<source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/showcase-still.webp">
<source media="(prefers-color-scheme: dark)" srcset="docs/assets/showcase-dark.webp">
<img src="docs/assets/showcase-light.webp" alt="휴대폰 다섯 대에 담은 분실물 센터. 가운데 화면은 홈에서 습득물 게시판, 게시글, 1:1 채팅으로 이어지고, 양옆에는 영어 화면, 통합 검색, 게시글, 다크 모드가 보입니다" width="100%">
</picture>

<sub>모든 화면은 실제 서비스 코드에 예시 데이터를 넣어 촬영했습니다. 게시글·닉네임·대화·통계 수치는 예시이고 사진은 합성 이미지입니다.</sub>

</div>

---

## 왜 만들었나요

학교에서 잃어버린 물건의 정보는 학생회, 커뮤니티, SNS, 경비실 등 여러 곳에 흩어져 있습니다. 누군가 이미 주웠더라도 서로 만나기 어렵습니다.
분실물 센터는 이 정보를 한곳에 모으고, 키워드뿐 아니라 **문장과 사진으로도** 찾을 수 있게 만들었습니다.

```mermaid
flowchart LR
    A["분실물 · 습득물 등록"] --> B["검색 · AI 추천"] --> C["댓글 · 채팅"] --> D["물건 반환"]
```

## 둘러보기

<sub>이미지를 누르면 원본 해상도로 볼 수 있습니다.</sub>

### 찾고 등록하기

<table>
<tr>
<td align="center" width="25%"><img src="docs/assets/home.webp" alt="홈" width="200"></td>
<td align="center" width="25%"><img src="docs/assets/lost.webp" alt="분실물 게시판" width="200"></td>
<td align="center" width="25%"><img src="docs/assets/search.webp" alt="통합 검색" width="200"></td>
<td align="center" width="25%"><img src="docs/assets/write.webp" alt="습득물 등록" width="200"></td>
</tr>
<tr>
<td align="center"><b>홈</b><br><sub>검색과 빠른 이동</sub></td>
<td align="center"><b>게시판</b><br><sub>사진으로 훑어보기</sub></td>
<td align="center"><b>통합 검색</b><br><sub>필터와 관련도순</sub></td>
<td align="center"><b>등록</b><br><sub>분류·장소 입력</sub></td>
</tr>
</table>

### 연락하고 돌려주기

<table>
<tr>
<td align="center" width="25%"><img src="docs/assets/post.webp" alt="게시글 상세" width="200"></td>
<td align="center" width="25%"><img src="docs/assets/chats.webp" alt="채팅 목록" width="200"></td>
<td align="center" width="25%"><img src="docs/assets/notifications.webp" alt="알림" width="200"></td>
<td align="center" width="25%"><img src="docs/assets/keywords.webp" alt="키워드 알림 설정" width="200"></td>
</tr>
<tr>
<td align="center"><b>게시글</b><br><sub>장소·시점·채팅 시작</sub></td>
<td align="center"><b>채팅</b><br><sub>게시글별 1:1 대화</sub></td>
<td align="center"><b>알림</b><br><sub>메시지·답글·키워드</sub></td>
<td align="center"><b>키워드 알림</b><br><sub>새 글이 올라오면 알림</sub></td>
</tr>
</table>

### 누구에게나 편하게

<table>
<tr>
<td align="center" width="50%"><img src="docs/assets/me.webp" alt="내 정보" width="200"></td>
<td align="center" width="50%"><img src="docs/assets/dark.webp" alt="다크 모드 게시판" width="200"></td>
</tr>
<tr>
<td align="center"><b>내 정보</b><br><sub>닉네임 공개, 실명 비공개</sub></td>
<td align="center"><b>다크 모드</b><br><sub>시스템 설정 연동</sub></td>
</tr>
</table>

### 7개 언어

한국어, English, 中文, Tiếng Việt, Монгол, 日本語, Français를 지원합니다. 이용자가 쓴 게시글은 작성한 언어 그대로 보여 줍니다.

<table>
<tr>
<td align="center" width="25%"><img src="docs/assets/english.webp" alt="영어 습득물 게시판" width="200"></td>
<td align="center" width="25%"><img src="docs/assets/chinese.webp" alt="중국어 홈" width="200"></td>
<td align="center" width="25%"><img src="docs/assets/japanese.webp" alt="일본어 게시글" width="200"></td>
<td align="center" width="25%"><img src="docs/assets/vietnamese.webp" alt="베트남어 습득물 게시판" width="200"></td>
</tr>
<tr>
<td align="center"><b>English</b></td>
<td align="center"><b>中文</b></td>
<td align="center"><b>日本語</b></td>
<td align="center"><b>Tiếng Việt</b></td>
</tr>
</table>

### PC 화면

<img src="docs/assets/pc-home.webp" alt="PC 홈" width="100%">

<img src="docs/assets/pc-lost.webp" alt="PC 분실물 게시판" width="100%">

### 관리자 운영 통계

방문, 검색, 게시글 등록 전환, 반환 현황을 개인을 식별하지 않는 집계로 확인합니다.

<img src="docs/assets/pc-admin.webp" alt="관리자 운영 통계 대시보드 (예시 수치)" width="100%">

## 주요 기능

| | |
| --- | --- |
| 🔎 **문장으로 검색** | 단어가 똑같지 않아도 뜻이 비슷한 게시글을 찾습니다 |
| 🖼️ **사진으로 검색** | 사진과 비슷한 물건이 담긴 게시글을 찾습니다 |
| ✨ **AI 추천** | 내용과 사진을 함께 비교해 관련 분실물·습득물을 보여 줍니다 |
| 💬 **채팅과 댓글** | 1:1 채팅(사진 전송), 댓글·답글 |
| 🔔 **알림** | 채팅, 댓글, 키워드, 신고 처리 알림 |
| 🏢 **단체** | 학생회·동아리 명의의 게시글, 댓글, 문의 |
| 🛡️ **신고와 관리** | 게시글·댓글·메시지·사용자 신고, 임시 숨김, 관리자 처리 |
| 🌏 **7개 언어** | 한국어, English, 中文, Tiếng Việt, Монгол, 日本語, Français |

## AI 검색이 동작하는 방식

문장과 사진을 각각 벡터로 바꾼 뒤 `pgvector`에서 가까운 게시글을 찾습니다. 임베딩 모델은 서버 함수 안에서 실행하므로 검색 내용이 외부 AI API로 전송되지 않습니다.

```mermaid
flowchart LR
    Q1["검색 문장"] --> T["텍스트 임베딩<br>ko-sroberta"]
    Q2["검색 사진"] --> I["이미지 임베딩<br>SigLIP"]
    T --> V[("pgvector<br>유사도 계산")]
    I --> V
    V --> R["관련 게시글"]
```

## 구조와 기술

```mermaid
flowchart LR
    U["브라우저 (PWA)"] --> N["Next.js<br>Vercel"]
    N --> A["Auth.js<br>Google 로그인"]
    N --> P[("PostgreSQL + pgvector<br>Supabase")]
    N --> S["Supabase Storage"]
    N --> RT["Supabase Realtime"]
```

`Next.js 16` · `React 19` · `TypeScript` · `Tailwind CSS 4` · `Prisma 7` · `PostgreSQL` · `pgvector` · `transformers.js` · `Vitest`

## 개인정보와 안전

- 로그인은 `@mju.ac.kr` Google 계정이 기본이며, 외부 관계자는 승인된 경우에만 일반 사용자로 이용합니다.
- 채팅 사진은 비공개 저장소에 두고, 업로드한 사진의 메타데이터는 제거합니다.
- 회원 탈퇴와 계정 비활성화를 구분하고, 보유 기간이 지난 데이터는 자동으로 정리합니다.
- 운영(Production)과 검증(Preview) 환경은 데이터베이스까지 분리합니다.

개인정보 처리방침·이용약관·운영정책은 서비스 안에서 확인할 수 있습니다.

## 로컬에서 실행하기

Node.js 24가 필요합니다.

```bash
git clone https://github.com/oyueo-mm/mju-lost-found.git
cd mju-lost-found
npm ci
npx prisma generate --config prisma7.config.ts
npm run dev
```

환경 변수는 `.env.example`을 참고해 `.env.development.local`에 둡니다. Preview 또는 로컬 PostgreSQL만 사용할 수 있고, 운영 DB 연결은 개발 서버가 거부합니다. 비밀키와 인증 정보는 저장소에 포함하지 않습니다.

비밀값과 DB 없이 전체 품질 검사(타입, 린트, 테스트, 빌드)를 돌리려면:

```bash
bash scripts/ci/verify.sh
```

## 문서

| 문서 | 내용 |
| --- | --- |
| [프로젝트 맥락](docs/PROJECT_CONTEXT.md) | 구조와 주요 결정 |
| [로드맵](docs/ROADMAP.md) | 다음 작업 |
| [CI/CD](docs/CI_CD.md) | 검증과 배포 절차 |
| [클라우드 개발](docs/CLOUD_DEVELOPMENT.md) | 개발 환경 |

---

개인정보 관련 문의:

`mjusmartlostfound@gmail.com`
