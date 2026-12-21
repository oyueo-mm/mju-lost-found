import { PreviewSyntheticControls } from "@/components/admin/PreviewSyntheticControls";
import { InfoIcon } from "@/components/icons";
import { loadAppliedScenarios } from "@/lib/metrics/synthetic/apply";
import { SYNTHETIC_SCENARIOS, SYNTHETIC_SPECS, windowOf } from "@/lib/metrics/synthetic/windows";

// Preview-only (the caller checks assertSyntheticAllowed): the six
// scenarios of 가상 통계, each in its own past period that real usage never
// reaches.
export async function PreviewSyntheticPanel() {
  const applied = await loadAppliedScenarios().catch(() => null);
  const items = SYNTHETIC_SCENARIOS.map((key) => {
    const w = windowOf(key);
    return { key, label: SYNTHETIC_SPECS[key].label, description: SYNTHETIC_SPECS[key].description, from: w.from, to: w.to, applied: applied?.[key] ?? 0 };
  });
  return (
    <details className="group rounded-card border border-warning/40 bg-warning/10">
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded-card px-4 py-3 text-sm font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40">
        <InfoIcon className="size-4 shrink-0" />
        Preview 가상 통계 (시험용 · 실제 이용 수치 아님)
      </summary>
      <div className="flex flex-col gap-3 border-t border-warning/40 px-4 py-3">
        <p className="text-xs leading-relaxed text-muted-foreground">
          운영 통계를 점검하려고 만든 가짜 집계값입니다. 서비스 시작 전의 고정된 과거 기간에만 들어가므로 실제 집계와 섞이지 않고, Production에서는 이 화면도 기능도 막혀 있습니다.
          게시글·계정은 만들지 않아(반환율·코호트·활성 회원은 비어 있음) 집계값만 다룹니다. 넣어 두는 동안은 &lsquo;…부터 집계&rsquo; 같은 시작일 표시가 가상 기간 기준으로 바뀔 수 있으니, 실제 Preview 수치를 볼 때는 모두 지우세요.
        </p>
        {applied === null && <p className="text-xs text-destructive">현재 넣어 둔 상태를 읽지 못했습니다.</p>}
        <PreviewSyntheticControls items={items} />
      </div>
    </details>
  );
}
