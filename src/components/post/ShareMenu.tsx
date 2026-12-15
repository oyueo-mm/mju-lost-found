"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { LinkIcon, ShareIcon } from "@/components/icons";
import { useI18n } from "@/lib/i18n/client";
import { everytimeShareText, postSharePath, type EverytimeShareFields, type ShareSource } from "@/lib/share/postShare";
import type { PostType } from "@/lib/posts/schema";

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

const ITEM =
  "flex min-h-11 w-full items-center gap-3 px-4 text-left text-sm text-foreground transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary sm:min-h-10";

// 게시글 공유 메뉴: 상세 상단에 아이콘 버튼 하나만 두고, 기기 공유창(Web Share)·
// 링크 복사·에브리타임용 공유를 한 메뉴에서 고른다. 넓은 화면은 팝오버, 좁은
// 화면은 하단 시트로 같은 요소를 다르게 배치한다. 링크에는 유입 출처(UTM)만
// 붙고 개인정보·본문은 담지 않는다. 에브리타임용 공유는 링크만이 아니라 공개된
// 값으로 만든 짧은 글(+링크)을 복사한다(단계 4 E-1, lib/share/postShare.ts).
export function ShareMenu({
  type,
  id,
  title,
  everytime,
}: {
  type: PostType;
  id: number;
  title: string;
  everytime?: EverytimeShareFields;
}) {
  const { t } = useI18n();
  const canShare = useSyncExternalStore(
    () => () => {},
    () => typeof navigator.share === "function",
    () => false,
  );
  const [open, setOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 열면 첫 항목에 포커스를 둬 키보드로 바로 고를 수 있게 한다.
  useEffect(() => {
    if (open) menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [open]);

  useEffect(() => {
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) setOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
        return;
      }
      // 메뉴 패턴: Tab은 메뉴를 닫고 다음 요소로 넘어간다.
      if (event.key === "Tab") {
        setOpen(false);
        return;
      }
      const items = Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
      if (items.length === 0) return;
      const index = items.indexOf(document.activeElement as HTMLElement);
      let next: number | null = null;
      if (event.key === "ArrowDown") next = (index + 1) % items.length;
      else if (event.key === "ArrowUp") next = index <= 0 ? items.length - 1 : index - 1;
      else if (event.key === "Home") next = 0;
      else if (event.key === "End") next = items.length - 1;
      if (next !== null) {
        event.preventDefault();
        items[next].focus();
      }
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const say = (message: string) => {
    setToast(message);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(null), 2500);
  };

  const urlFor = (source: ShareSource) => new URL(postSharePath(type, id, source), window.location.origin).toString();

  const copy = async (source: ShareSource) => {
    setOpen(false);
    say((await copyText(urlFor(source))) ? t("post.share.copied") : t("post.share.failed"));
  };

  const copyForEverytime = async () => {
    if (!everytime) return copy("everytime");
    setOpen(false);
    const ok = await copyText(everytimeShareText(everytime, urlFor("everytime")));
    say(ok ? t("post.share.everytimeCopied") : t("post.share.failed"));
  };

  const share = async () => {
    setOpen(false);
    try {
      await navigator.share({ title, url: urlFor("share") });
    } catch (error) {
      // 사용자가 공유창을 닫은 경우는 오류가 아니다.
      if (error instanceof DOMException && error.name === "AbortError") return;
      say((await copyText(urlFor("share"))) ? t("post.share.copied") : t("post.share.failed"));
    }
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t("post.share.menu")}
        className="flex size-9 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary"
      >
        <ShareIcon className="size-5" />
      </button>

      {open && (
        <>
          {/* 좁은 화면에서만 보이는 배경. 누르면 시트가 닫힌다. */}
          {/* 모바일 하단 탭바(z-40)보다 위에 둬 시트가 가려지지 않게 한다. */}
          <div className="fixed inset-0 z-50 bg-black/40 sm:hidden" aria-hidden onClick={() => setOpen(false)} />
          <div
            ref={menuRef}
            role="menu"
            aria-label={t("post.share.menu")}
            className="fixed inset-x-0 bottom-0 z-[60] rounded-t-2xl border-t border-border bg-card pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] shadow-xl sm:absolute sm:inset-x-auto sm:right-0 sm:bottom-auto sm:top-full sm:mt-1 sm:w-56 sm:rounded-card sm:border sm:py-1 sm:shadow-lg"
          >
            <div className="mx-auto mb-1 h-1 w-9 rounded-full bg-border sm:hidden" aria-hidden />
            {canShare && (
              <button type="button" role="menuitem" onClick={share} className={ITEM}>
                <ShareIcon className="size-4.5 shrink-0 text-muted-foreground" />
                {t("post.share.native")}
              </button>
            )}
            <button type="button" role="menuitem" onClick={() => copy("share")} className={ITEM}>
              <LinkIcon className="size-4.5 shrink-0 text-muted-foreground" />
              {t("post.share.copy")}
            </button>
            <button type="button" role="menuitem" onClick={copyForEverytime} className={ITEM} data-share-everytime>
              <LinkIcon className="size-4.5 shrink-0 text-muted-foreground" />
              {t("post.share.everytime")}
            </button>
          </div>
        </>
      )}

      <p
        role="status"
        aria-live="polite"
        className={
          toast
            ? "fixed inset-x-4 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-[70] mx-auto md:bottom-6 w-fit max-w-full rounded-full bg-foreground px-4 py-2.5 text-center text-sm text-background shadow-lg"
            : "sr-only"
        }
      >
        {toast}
      </p>
    </div>
  );
}
