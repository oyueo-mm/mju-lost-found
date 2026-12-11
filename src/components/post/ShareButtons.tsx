"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { useI18n } from "@/lib/i18n/client";
import { postSharePath } from "@/lib/share/postShare";
import type { PostType } from "@/lib/posts/schema";

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

const BUTTON =
  "inline-flex min-h-9 items-center rounded-full border border-border px-3.5 text-xs font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary";

// 게시글 공유: 기기 공유창(Web Share)이 있으면 쓰고, 링크 복사와 에브리타임용
// 링크 복사를 함께 둔다. 링크에는 유입 출처만 붙고 개인정보는 담지 않는다.
export function ShareButtons({ type, id, title }: { type: PostType; id: number; title: string }) {
  const { t } = useI18n();
  const canShare = useSyncExternalStore(
    () => () => {},
    () => typeof navigator.share === "function",
    () => false,
  );
  const [notice, setNotice] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  const say = (message: string) => {
    setNotice(message);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setNotice(null), 2500);
  };

  const urlFor = (source: "everytime" | "share") => new URL(postSharePath(type, id, source), window.location.origin).toString();

  const copy = async (source: "everytime" | "share") => {
    say((await copyText(urlFor(source))) ? t("post.share.copied") : t("post.share.failed"));
  };

  const share = async () => {
    try {
      await navigator.share({ title, url: urlFor("share") });
    } catch (error) {
      // 사용자가 공유창을 닫은 경우는 오류가 아니다.
      if (error instanceof DOMException && error.name === "AbortError") return;
      await copy("share");
    }
  };

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        {canShare && (
          <button type="button" onClick={share} className={BUTTON}>
            {t("post.share.native")}
          </button>
        )}
        <button type="button" onClick={() => copy("share")} className={BUTTON}>
          {t("post.share.copy")}
        </button>
        <button type="button" onClick={() => copy("everytime")} className={BUTTON}>
          {t("post.share.everytime")}
        </button>
      </div>
      <p role="status" aria-live="polite" className="min-h-4 text-xs text-muted-foreground">
        {notice}
      </p>
    </div>
  );
}
