@AGENTS.md

# Claude Code 전용 메모

운영 안전 정책과 프로젝트 규칙의 원본은 위에서 불러온 `AGENTS.md`다(Codex와 공용). 여기에는 Claude Code에만 해당하는 내용만 둔다.

- 모든 설명·질문·진행 보고·최종 보고는 한국어로 한다. 최종 보고는 `AGENTS.md` "보고 정책"의 항목을 따른다.
- Claude Code Web(클라우드) 세션: `.claude/settings.json`의 SessionStart 훅이 Node 24·`npm ci`·`prisma generate`·`next typegen`을 준비한다. 세션에는 운영 비밀값과 Vercel 토큰이 없으며 배포는 GitHub Actions가 한다. 절차는 `docs/CLOUD_DEVELOPMENT.md`.
- 클라우드 세션에서 PR은 Create PR 버튼 또는 `gh api`(REST)로 만든다. `gh pr`은 프록시가 막는다. PR 대상 브랜치는 `vercel`이며 `main`은 쓰지 않는다.
- 로컬 Windows 세션: Vitest는 PowerShell에서 실행한다. Git Bash에서 `vercel curl /경로`, `vercel api /경로`는 `MSYS_NO_PATHCONV=1`이 필요하다.
