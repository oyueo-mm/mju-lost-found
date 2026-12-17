"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { saveOwnershipCheckAction } from "@/app/(main)/post/ownershipActions";
import { Button } from "@/components/ui/Button";
import { useI18n } from "@/lib/i18n/client";
import type { TranslationKey } from "@/lib/i18n/translate";
import { OWNERSHIP_NOTE_MAX, OWNERSHIP_QUESTIONS, type OwnershipQuestion } from "@/lib/posts/ownershipCheckCodes";

export const ownershipQuestionKey = (q: OwnershipQuestion) => `ownership.question.${q}` as TranslationKey;

const ERROR_KEY: Record<string, TranslationKey> = {
  note_personal: "ownership.error.personal",
  note_too_long: "ownership.error.tooLong",
};

// N-1. 작성자(습득자): 질문 고르기 + 나만 보는 예상 답 메모. 다른 사람: 질문만.
export function OwnershipCheckCard({ postId, isAuthor, value }: { postId: number; isAuthor: boolean; value: { question: OwnershipQuestion; note: string | null } | null }) {
  const { t } = useI18n();
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [question, setQuestion] = useState<OwnershipQuestion>(value?.question ?? "inside");
  const [note, setNote] = useState(value?.note ?? "");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  if (!isAuthor) {
    if (!value) return null;
    return (
      <section aria-labelledby={`ownership-${postId}`} className="flex flex-col gap-1 rounded-lg bg-muted/70 px-3.5 py-2.5 text-sm" data-ownership-question>
        <h2 id={`ownership-${postId}`} className="font-semibold text-foreground">{t("ownership.public.title")}</h2>
        <p className="text-foreground">{t(ownershipQuestionKey(value.question))}</p>
        <p className="text-xs text-muted-foreground">{t("ownership.public.hint")}</p>
      </section>
    );
  }

  const save = (input: { question: string; note: string } | null) =>
    startTransition(async () => {
      setError(null);
      try {
        const r = await saveOwnershipCheckAction(postId, input);
        if (r === "ok") {
          setEditing(false);
          router.refresh();
        } else setError(t(ERROR_KEY[r] ?? "ownership.error.failed"));
      } catch {
        setError(t("ownership.error.failed"));
      }
    });

  return (
    <section aria-labelledby={`ownership-${postId}`} className="flex flex-col gap-2 rounded-lg border border-dashed border-border px-3.5 py-3 text-sm" data-ownership-author>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={`ownership-${postId}`} className="font-semibold text-foreground">{t("ownership.author.title")}</h2>
        {!editing && (
          <Button type="button" size="sm" variant="secondary" onClick={() => setEditing(true)} className="min-h-11">
            {value ? t("ownership.author.edit") : t("ownership.author.add")}
          </Button>
        )}
      </div>
      {!editing && value && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
          <dt className="text-muted-foreground">{t("ownership.author.questionLabel")}</dt>
          <dd className="text-foreground">{t(ownershipQuestionKey(value.question))}</dd>
          <dt className="text-muted-foreground">{t("ownership.author.noteLabel")}</dt>
          <dd className="text-foreground [overflow-wrap:anywhere]">{value.note ?? t("ownership.author.noNote")}</dd>
        </dl>
      )}
      {!editing && !value && <p className="text-xs text-muted-foreground">{t("ownership.author.intro")}</p>}
      {editing && (
        <div className="flex flex-col gap-2">
          <label className="flex flex-col gap-1 text-xs">
            <span className="font-medium text-foreground">{t("ownership.author.questionLabel")}</span>
            <select value={question} onChange={(e) => setQuestion(e.target.value as OwnershipQuestion)} disabled={pending} className="min-h-11 rounded-lg border border-border bg-background px-2 text-sm text-foreground">
              {OWNERSHIP_QUESTIONS.map((q) => (
                <option key={q} value={q}>{t(ownershipQuestionKey(q))}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs">
            <span className="font-medium text-foreground">{t("ownership.author.noteLabel")}</span>
            <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={OWNERSHIP_NOTE_MAX} disabled={pending} placeholder={t("ownership.author.notePlaceholder")} className="min-h-11 rounded-lg border border-border bg-transparent px-3 text-sm text-foreground" />
            <span className="text-muted-foreground">{t("ownership.author.noteHint")}</span>
          </label>
          <div className="flex flex-wrap justify-end gap-2">
            {value && (
              <Button type="button" size="sm" variant="secondary" disabled={pending} onClick={() => save(null)} className="min-h-11">{t("ownership.author.remove")}</Button>
            )}
            <Button type="button" size="sm" variant="secondary" disabled={pending} onClick={() => setEditing(false)} className="min-h-11">{t("common.cancel")}</Button>
            <Button type="button" size="sm" disabled={pending} onClick={() => save({ question, note })} className="min-h-11">{t("ownership.author.save")}</Button>
          </div>
        </div>
      )}
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    </section>
  );
}
