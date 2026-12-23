"use client";

import { Button } from "@/components/ui/Button";
import { useI18n } from "@/lib/i18n/client";
import type { CategoryCode } from "@/lib/posts/categoryTaxonomy";
import { DETAIL_GROUPS, detailLabel, detailOptions, parseDetailLine, toggleDetail, type DetailGroup } from "@/lib/posts/detailQuestions";

const GROUP_LABEL_KEY = {
  color: "form.details.color",
  brand: "form.details.brand",
  feature: "form.details.feature",
} as const satisfies Record<DetailGroup, string>;

type DetailChipsProps = {
  categoryCode: CategoryCode | null;
  description: string;
  maxLength: number;
  disabled?: boolean;
  // 바뀐 설명 전체. 부모가 textarea 값과 상태를 함께 바꾼다.
  onChange: (description: string) => void;
};

// N-2 분실글 질문지: 분류에 맞는 색·브랜드·특징 칩. 누르면 설명 끝의 한 줄
// (`색상: 검정 · 특징: 케이스 있음`)이 바뀐다. 선택 상태는 설명 글에서 다시
// 읽으므로 따로 저장하지 않는다(lib/posts/detailQuestions.ts).
export function DetailChips({ categoryCode, description, maxLength, disabled, onChange }: DetailChipsProps) {
  const { t, locale } = useI18n();
  const options = detailOptions(categoryCode);
  const { selection } = parseDetailLine(description);

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-dashed border-border p-3" data-detail-chips>
      <div className="flex flex-col gap-0.5">
        <span className="text-sm font-medium text-foreground">{t("form.details.title")}</span>
        <span className="text-xs text-muted-foreground">{t("form.details.hint")}</span>
      </div>
      {DETAIL_GROUPS.filter((group) => options[group].length).map((group) => (
        <div key={group} className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">{t(GROUP_LABEL_KEY[group])}</span>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label={t(GROUP_LABEL_KEY[group])}>
            {options[group].map((value) => {
              const pressed = selection[group].includes(value);
              return (
                <Button
                  key={value}
                  type="button"
                  size="sm"
                  variant={pressed ? "primary" : "secondary"}
                  aria-pressed={pressed}
                  disabled={disabled}
                  onClick={() => onChange(toggleDetail(description, group, value, maxLength))}
                  className="h-auto min-h-11 max-w-full px-3 py-1.5 text-xs leading-tight whitespace-normal"
                >
                  {detailLabel(value, locale)}
                </Button>
              );
            })}
          </div>
        </div>
      ))}
      <span className="text-xs text-muted-foreground">{t("form.details.privateHint")}</span>
    </div>
  );
}
