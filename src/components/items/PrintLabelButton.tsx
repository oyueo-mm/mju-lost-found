"use client";

// O-4: 보관 라벨 화면의 인쇄 버튼. 인쇄 자체는 브라우저 대화상자가 맡는다.
export function PrintLabelButton() {
  return (
    <button type="button" onClick={() => window.print()} className="rounded-lg bg-primary px-4 py-2 text-sm text-primary-foreground">
      라벨 인쇄
    </button>
  );
}
