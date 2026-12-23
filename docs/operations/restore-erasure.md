# 백업으로 복구한 뒤 삭제 상태 다시 반영하기 (2026-12-22)

처리방침 3항의 "복구하는 경우 서비스를 다시 열기 전에 보관기간이 지난 정보를 다시 삭제하고, 백업 이후의 탈퇴·삭제를 확인해 다시 반영, 확인할 수 없으면 복구 시점을 공지하고 다시 요청을 받는다"를 지키는 절차다.
복원 검증(임시 DB에 풀었다 지우는 것)과 마이그레이션 리허설에는 해당하지 않는다. 서비스가 복원본을 쓰게 되는 경우에만 적용한다.

## 0. 원칙

- 복원본은 새(빈) 프로젝트에만 푼다(docs/operations.md 5장 "실제 복원"). 아래 1~4가 끝날 때까지 **Production 환경 변수를 복원본으로 바꾸지 않는다**(서비스를 다시 열지 않는다).
- 기준 시각 T = 백업의 `db/rowcounts.json`의 `takenAt`에서 1시간을 뺀 시각(`takenAt`은 덤프 뒤에 기록되므로 여유를 둔다. 넓게 잡아도 이미 지워진 것을 다시 지우는 것뿐이라 안전하다).
- 기존(손상된) DB를 읽을 수 있으면 그 DB가 최신 삭제 상태의 기준이다. 읽기만 한다(`operations:production` 가드, 승인 참조).

## 1. 보관기간 정리 (항상)

복원 DB를 가리키는 환경 파일로 보존 정리를 한 번 돌린다. 시각 기준이라 백업 뒤 만료된 것이 다시 지워진다.

```
npx tsx --env-file=<복원 DB 환경 파일> <스크립트>   # 스크립트: import { runRetention } from "@/lib/retention/service"; 결과 JSON 출력
```

- 미검증: 이 클라우드 환경에는 tsx가 없어(저장소 의존성 아님, 다른 scripts처럼 npx가 내려받음) 실행 리허설을 못 했다. runRetention 자체는 로컬 DB 시험(src/lib/retention/*.test.ts)이 있다. 처음 쓸 때 로컬 임시 DB에서 먼저 한 번 돌려 본다.
- cron 경로(`GET /api/admin/settings`)는 앱이 복원 DB를 가리켜야 하므로 이 단계에 쓰지 않는다.

## 2. 백업 이후 탈퇴·삭제 대조 (기존 DB를 읽을 수 있을 때)

기존 DB를 기준으로 복원 DB에 다시 적용한다. 앱의 기존 삭제 함수를 써서 사진·파생 데이터까지 함께 지운다.

| 무엇 | 기존 DB에서 찾는 법 | 복원 DB에 적용 |
| --- | --- | --- |
| 탈퇴 | `User."withdrawnAt" >= T` 인 id | 그 id마다 `withdrawAccount(id)` (src/lib/auth/withdrawal.ts, 이미 탈퇴면 not_found로 끝남) |
| 게시글 삭제 | 복원 DB의 LostPost·FoundPost id 중 기존 DB에 없는 것 | `deletePostRowInTx` + 커밋 뒤 `deletePostStorageObjects` (src/lib/posts/service.ts) |
| 탈퇴 글 비공개 | 기존 DB에서 `removedAt`이 있는데 복원 DB에 없는 글 | 같은 값으로 `removedAt` 설정 |
| 사진 삭제·교체 | 복원 DB의 PostImage 중 기존 DB에 없는 행 | 행 삭제 + `deletePostImagePaths` |
| 댓글 삭제 | 복원 DB의 Comment 중 기존 DB에 없거나 기존 DB에서 `deletedAt`이 있는 것 | 기존 삭제 규칙(`removeCommentInTx`) |
| 동의 철회 | ThankNote `senderPublicAt`·`publishedAt`, PostReturn `ownerRating`·`finderRating`과 동의 시각이 기존 DB에서 null | 복원 DB에서도 null |
| 그 밖의 본인 삭제 | KeywordAlert, PushSubscription, UserIdentityInfo, Feedback 중 기존 DB에 없는 행 | 행 삭제 |

- 적용 대상 id 목록(숫자 id만)은 작업 폴더 밖에 남기지 않고, 끝나면 지운다. 적용 건수만 기록한다.
- 기존 DB를 읽을 수 있다면 전체 복원보다 기존 DB를 고쳐 쓰는 편이 낫다. 그때 백업은 손상된 표의 행을 가져오는 데만 쓰고, 기존 DB에 없는 행·탈퇴 사용자의 행은 가져오지 않는다.

## 3. 대조할 수 없을 때 (기존 DB를 잃었을 때)

- T 이후의 탈퇴·삭제·동의 철회는 DB로 알 수 없다(새 기록을 따로 두지 않기 때문. 보통 마지막 백업에서 1일 이내).
- 확인할 수 있는 요청은 반영한다: 처리방침 7항 문의 메일로 받은 요청, 운영자가 처리한 요청 기록.
- 서비스를 다시 열 때 공지한다: 복구 시점(T), 그 뒤의 탈퇴·게시글 삭제·동의 철회는 반영되지 않았을 수 있으니 다시 요청해 달라는 안내, 요청 창구(7항 문의처, 앱의 탈퇴·삭제 기능). 공지 위치는 서비스 내 공지와 처리방침 변경 안내 바.

## 4. 사진 저장소 (항상)

- 2단계의 삭제 함수가 사진도 지운다. 남는 파일은 고아 파일 점검으로 확인한다.
- 주의: `scripts/sweepPostImageOrphans.ts`는 Production·Preview 프로젝트 ref만 알아서 **새 프로젝트로 복원하면 "unknown"으로 거부**한다. 새 프로젝트에서는 이 스크립트를 고치기 전까지 dry run 결과를 쓸 수 없다(출시 뒤 개선 후보).
- 이미지 변환 캐시(9-1)는 원본 주소가 바뀌면 영향이 없다. 같은 주소로 복구했다면 2단계에서 지운 사진마다 9-1의 수동 삭제를 한다.

## 5. 기록

- 복구 일시, T, 1단계 결과 JSON의 건수, 2단계 적용 건수(종류별), 3단계 공지 일시. 개인정보(이름·이메일·내용)는 적지 않는다.
