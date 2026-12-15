"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import type { PostType } from "@/lib/posts/schema";
import { MoreIcon } from "@/components/icons";
import { useI18n } from "@/lib/i18n/client";
import { statusLabelKeyOrNull } from "@/lib/i18n/labels";
import { recordReturnRouteAction } from "@/app/returnRouteActions";
import { RETURN_ROUTES, type ReturnRoute } from "@/lib/posts/returnRouteCodes";

type PostManageMenuProps = {
  id: number;
  type: PostType;
  currentStatus: string;
  // The two possible values for this post's board, in order (e.g.
  // ["찾는 중", "찾음"]) -- same shape StatusChangeControl already took,
  // passed in by the page rather than imported here.
  statuses: readonly [string, string];
};

// Phase H-6: consolidates what used to be three separate always-visible
// controls (수정 link, StatusChangeControl's button, DeletePostButton) into
// one "⋯" trigger -- same underlying API calls (PATCH/DELETE
// /api/posts/[id]), same confirm() gate before delete, same forward-only
// status transition, same ownership gate (this component is only ever
// rendered by /post/[id]/page.tsx when isOwner is true; a non-owner never
// even receives this component in their render tree, and the API itself
// re-checks ownership regardless of what the UI shows or hides -- this is
// UI-only consolidation, no permission logic changed or duplicated here).
export function PostManageMenu({ id, type, currentStatus, statuses }: PostManageMenuProps) {
  const router = useRouter();
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<"status" | "delete" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ask, setAsk] = useState<"asking" | "thanks" | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const [initial, final] = statuses;
  const isFinal = currentStatus === final;
  // 다국어(i18n) Phase: PATCH로 서버에 보내는 값(`final`)은 언제나 DB의
  // 한국어 원문 그대로다 -- 메뉴에 보이는 글자만 번역한다.
  const finalKey = statusLabelKeyOrNull(final);
  const finalLabel = finalKey ? t(finalKey) : final;
  const initialKey = statusLabelKeyOrNull(initial);
  const initialLabel = initialKey ? t(initialKey) : initial;

  // No dropdown/popover library in this project (see icons.tsx's own
  // "no new dependency" convention) -- a plain outside-click listener is
  // the whole mechanism for closing the menu when you click away from it.
  useEffect(() => {
    if (!open) return;
    function handleClickOutside(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [open]);

  // 상태 변경: forward to the final status, or -- e.g. 완료 set by mistake --
  // back to the initial one (asks first). Either way the server records
  // the change in PostStatusChange; only the author can do it.
  async function handleStatusChange() {
    if (pending !== null) return;
    const target = isFinal ? initial : final;
    if (isFinal && !confirm(t("post.revertStatusConfirm", { status: initialLabel }))) return;
    setPending("status");
    setError(null);
    try {
      const res = await fetch(`/api/posts/${id}?type=${type}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: target }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error ?? t("post.statusChangeFailed"));
        return;
      }
      setOpen(false);
      // 반환 경로 (R-2): ask once, optionally, right after marking it done here
      setAsk(isFinal ? null : "asking");
      router.refresh();
    } catch {
      setError(t("common.networkError"));
    } finally {
      setPending(null);
    }
  }

  function answerRoute(route: ReturnRoute | null) {
    if (route) void recordReturnRouteAction({ type, id, route }).catch(() => {});
    setAsk(route ? "thanks" : null);
  }

  useEffect(() => {
    if (ask !== "thanks") return;
    const timer = setTimeout(() => setAsk(null), 2000);
    return () => clearTimeout(timer);
  }, [ask]);

  async function handleDelete() {
    if (pending !== null) return;
    if (!confirm(t("post.deleteConfirm"))) return;

    setPending("delete");
    setError(null);
    try {
      const res = await fetch(`/api/posts/${id}?type=${type}`, { method: "DELETE" });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error ?? t("post.deleteFailed"));
        setPending(null);
        return;
      }
      router.push(type === "lost" ? "/lost" : "/found");
      router.refresh();
    } catch {
      setError(t("common.networkError"));
      setPending(null);
    }
  }

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t("post.manageMenu")}
        className="flex size-9 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
      >
        <MoreIcon className="size-5" />
      </button>

      {open && (
        <div
          role="menu"
          className="absolute right-0 top-full z-10 mt-1 w-52 overflow-hidden rounded-card border border-border bg-card py-1 shadow-lg"
        >
          <Link
            href={`/post/${id}/edit?type=${type}`}
            role="menuitem"
            className="block px-4 py-2.5 text-sm text-foreground hover:bg-muted"
            onClick={() => setOpen(false)}
          >
            {t("common.edit")}
          </Link>
          <button
            type="button"
            role="menuitem"
            onClick={handleStatusChange}
            disabled={pending !== null}
            className="block w-full px-4 py-2.5 text-left text-sm text-foreground hover:bg-muted disabled:opacity-60"
          >
            {pending === "status"
              ? t("post.changingStatus")
              : isFinal
                ? t("post.revertStatusTo", { status: initialLabel })
                : t("post.changeStatusTo", { status: finalLabel })}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={handleDelete}
            disabled={pending !== null}
            className="block w-full px-4 py-2.5 text-left text-sm text-destructive hover:bg-destructive-muted disabled:opacity-60"
          >
            {pending === "delete" ? t("common.deleting") : t("common.delete")}
          </button>
        </div>
      )}

      {ask && (
        <div
          role="dialog"
          aria-labelledby={`return-route-${id}`}
          className="absolute right-0 top-full z-10 mt-1 w-[min(18rem,calc(100vw-2rem))] rounded-card border border-border bg-card p-3 shadow-lg"
        >
          {ask === "thanks" ? (
            <p className="text-sm text-foreground" role="status">
              {t("post.returnRoute.thanks")}
            </p>
          ) : (
            <>
              <p id={`return-route-${id}`} className="text-sm font-semibold text-foreground">
                {t(type === "lost" ? "post.returnRoute.title.lost" : "post.returnRoute.title.found")}
              </p>
              <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{t("post.returnRoute.help")}</p>
              <div className="mt-2 flex flex-col gap-1">
                {RETURN_ROUTES.map((route) => (
                  <button
                    key={route}
                    type="button"
                    onClick={() => answerRoute(route)}
                    className="min-h-11 rounded-lg border border-border px-3 text-left text-sm text-foreground transition-colors hover:bg-muted"
                  >
                    {t(`post.returnRoute.${route}`)}
                  </button>
                ))}
                <button type="button" onClick={() => answerRoute(null)} className="min-h-11 px-3 text-left text-sm text-muted-foreground hover:text-foreground">
                  {t("post.returnRoute.skip")}
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {error && (
        <p className="absolute right-0 top-full z-10 mt-1 w-56 rounded-card border border-destructive/30 bg-destructive-muted px-3 py-2 text-xs text-destructive shadow-lg">
          {error}
        </p>
      )}

      {/* isFinal-only informational line -- StatusChangeControl used to
          show this in place of its (now absent) button; kept here as
          plain text under the trigger only in the rare final-state
          all-actions-done case, not inside the menu itself. */}
      {isFinal && open === false && (
        <span className="sr-only">
          {t("post.currentStatus", { status: initial === final ? initial : finalLabel })}
        </span>
      )}
    </div>
  );
}
