// Production release source check for deploy.mjs (docs/operations/PREVIEW-ISOLATION.md 5장).
// Pure, so the decision table is unit-tested without git or a network.

/**
 * @param {{ lsRemoteStatus: number | null, tip?: string, head: string, dirty: boolean }} input
 *   lsRemoteStatus: exit status of `git ls-remote origin refs/heads/production` (null = could not run)
 *   tip: the remote production tip (undefined when the branch does not exist)
 * @returns {{ ok: boolean, message: string }}
 */
export function productionReleaseCheck({ lsRemoteStatus, tip, head, dirty }) {
  if (lsRemoteStatus !== 0) return { ok: false, message: "origin의 production 브랜치를 확인하지 못했습니다(네트워크·자격증명). Production 배포를 멈춥니다." };
  if (dirty) return { ok: false, message: "커밋하지 않은 변경이 있습니다. Production은 깨끗한 체크아웃에서만 배포합니다(git status)." };
  if (!tip) return { ok: true, message: "주의: origin에 production 브랜치가 아직 없습니다(Preview 분리 이전). 기존 절차대로 진행합니다." };
  if (!/^[0-9a-f]{40}$/.test(head) || head !== tip) {
    return { ok: false, message: `HEAD(${head.slice(0, 7) || "?"})가 origin/production 끝(${tip.slice(0, 7)})이 아닙니다. 릴리스 PR 병합 뒤 \`git switch production && git pull --ff-only\`에서 배포하세요.` };
  }
  return { ok: true, message: `릴리스 확인: HEAD = origin/production ${tip.slice(0, 7)}` };
}
