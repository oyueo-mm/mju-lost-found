# MJU Find 운영 문서

운영 지침의 현재 목차입니다. 비밀값·세션 쿠키·개인정보는 이 폴더에 기록하지 않습니다.

| 문서 | 용도 |
| --- | --- |
| [Content 신규 측정 구간](content-measurement.md) | 실제 집계 키 분리, 최초 관측·부분 측정, 활성화·롤백 |
| [DB 접근 보호·통계 무결성](database-safety.md) | 개발·테스트 차단, 운영 작업 승인, 측정 기간 분리 제안 |
| [2026-11-10 통계 점검](statistics-integrity-2026-11-10.md) | 확인 사실, 관련 21행 의미, 원인 가설과 조사 한계 |
| [UTM 운영 표준 v1.0](utm-standard.md) | 명명 규칙, 집계 의미, 용량 제한, 기존 QR 호환성 |
| [QR 발급·설치 등록부](qr-registry.csv) | QR별 URL, 승인된 장소, 발급 준비·설치·회수 상태 |
| [확정 건물 코드](buildings.json) | 운영자가 학생지원팀 확인 결과로 확정한 8개 코드 |
| [포스터 절차](poster-workflow.md) | 생성, 검증, 인쇄, 배부, 점검 |
| [기관 담당자 지정·온보딩](officer-onboarding.md) | 소유자 지정 절차, 담당자 접속 QR, 담당자용 1쪽 안내 |
| [배포·검증·롤백](deployment.md) | 환경 분리, Preview 검증, 배포 기록과 복구 |
| [D-1 Production 최종 검증](release-d1-production-2026-11-16.md) | 배포 SHA·롤백 대상·사용자 검증·백업 실패 별도 기록 |
| [D-2 초기 상세 계획](release-d2-plan-2026-11-16.md) | 최초 설계 근거. 이후 승인된 구현·Preview 결과는 아래 별도 문서 |
| [백업 snapshot 복구](backup-snapshot-repair-2026-11-16.md) | 경합 재현·공유 snapshot·암호화 실제 복원·예약 실행 검증 |
| [D-2 구현·Preview 검사](release-d2-review-2026-11-16.md) | 작업 테이블·실행 임대·입력 버전·모델 번들·Preview 결과 |
| [D-2 배포 전환·롤백](release-d2-transition.md) | 구버전 저장 차단·새 worker 330초 대기·큐 보존·비파괴 검사 |
| [D-2 Production 최종 결과](release-d2-production-2026-11-16.md) | 현재 Production 8baa381·공존 보완·53개 테이블 복원·성능 비교 |
| [D-3 상세 계획](release-d3-plan-2026-11-16.md) | Auth.js 연결·private 수신·참여자 권한·읽음 검증·이벤트 합치기, 미구현 |
| [세션 연속성·자동 재개·휴대폰 운영](CONTINUITY.md) | 끊긴 턴의 플랫폼 재개, 주기 점검, 중복 작업 감지, 휴대폰으로 하는 소유자 조작 |
| [보안 후속 항목](security-followups.md) | 삭제 이미지 CDN 잔존·백업 snapshot 일관성 문제 |
| [기술 의사결정 위임](DECISION-AUTHORITY.md) | 통합 운영 모델의 판단 범위, 소유자 예약 범위(헌법), 위임 병합 기록·이견·보류·상향, 경계 회귀 시험, 개인정보 문서 통상 개정 위임, 소유자 결정 A~D·요청 형식 |
| [위임 체계 근본 보강](HARDENING.md) | 결정 D: 클라우드 세션 오프라인 격리·네트워크 중개자, App 출처 merge-guard·Ruleset 우회 제거, 환경 `owner-approval` 승인 병합(휴대폰), 무결성 감시·동결, 소유자 1회 설정·되돌리기·남은 위험 |
| [Production 자동 배포 설계](PRODUCTION-AUTODEPLOY-DESIGN.md) | 설계만(비활성): 변경 등급 P0~P4, 사전 점검, 마이그레이션 동반 릴리스(M-3), 배포 뒤 관찰·자동 롤백·중지, 활성화 절차 |
| [인수인계](handover.md) | **현재 배포·DB·브랜치 상태**, 운영 이슈, 승인 대기, 계정·등록부·현장 미결 사항 |
| [프로젝트 맥락](../PROJECT_CONTEXT.md) · [로드맵](../ROADMAP.md) | 새 세션 진입점, 우선순위와 백로그 |
| [클라우드 개발](../CLOUD_DEVELOPMENT.md) · [CI/CD](../CI_CD.md) | Claude Code Web 환경, GitHub Actions 배포 체계와 전환 단계 |
| [PC 없는 Production 운영](PRODUCTION-OPS.md) | 클라우드 백업·복원 검증·릴리스·롤백·점검의 설계, 소유자 활성화 순서, 장애 대응(휴면) |
| [PC 없이 도는 운영](CLOUD-ONLY.md) | PC 의존 목록·대체 경로, 정체 감지(`ops-brief.mjs`), 소유자에게 남는 것, PC를 꺼도 되는 조건 |
| [운영 이상 감지](OPS-WATCH.md) | AI 상시 점검을 대체하는 규칙 기반 감시(`ops-watch.yml`): 재확인·중복 제거·쿨다운, AI 대기열, 소유자 결정 |

기존 상세 지침은 복제하지 않고 아래 원문을 연결합니다.

- [기존 운영 가이드](../operations.md): 환경, 비밀 관리, 백업, 보유기간 정리, 장애 대응. 기존 문서의 요금제·도구 버전 등 환경 의존 내용은 실행 전 현재 설정과 대조합니다.
- [관리자 권한](../ADMIN_PERMISSIONS.md): `promotion.manage`, `stats.operations` 등 권한의 기준.
- [물품 운영](../ITEM_OPERATIONS.md), [기관 담당자 운영](../INSTITUTION_OFFICER_REPORT.md).
- [과거 UTM 독립 도구 Preview 검증](../UTM_ADMIN_PREVIEW_REPORT.md): 과거 배포 시점의 기록이며 현행 명명 규칙은 본 폴더의 v1.0을 따릅니다.

문서·CSV 변경은 기능 변경처럼 diff를 검토하고 검증 결과와 함께 전달합니다. 실제 설치·승인 여부가 확인되지 않으면 날짜나 완료 상태를 추정해 채우지 않습니다.
