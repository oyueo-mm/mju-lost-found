"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import type { PostType } from "@/lib/posts/schema";
import { useI18n } from "@/lib/i18n/client";
import { identityFormHref, isIdentityRequired } from "@/lib/identity/client";

type DirectChatButtonProps = {
  postType: PostType;
  postId: number;
  // Phase 12-11 §1/§18: purely a label switch -- the POST body is
  // identical either way ({postType, postId}); getOrCreateDirectChatRoom
  // itself decides server-side whether this is a personal or organization
  // inquiry, based on the post's own organizationId (never trusts this
  // prop for anything but which words to show).
  isOrganizationPost?: boolean;
  // the post page's main action: full width on a phone, taller
  wide?: boolean;
};

// Client-side port of legacy pages/1,2's "💬 작성자와 채팅하기" button --
// the single way a chat ever starts (Phase J-2 removed the Match-mediated
// alternative). Only ever rendered for a logged-in, non-owner
// viewer (see /post/[id]/page.tsx) -- POST /api/chat -> getOrCreateDirectChatRoom
// re-checks ownership/suspension itself regardless, this is just the UI
// entry point. Idempotent: clicking it again for the same post just
// re-opens the same room (backed by ChatRoom's own unique constraint),
// never creates a second one.
//
// Phase 12-11 §1: on an organization-attributed post, this renders as
// "단체에 문의하기" instead of "채팅하기" -- the underlying request is
// unchanged, only the label communicates that the counterpart is the
// organization, not the post's own (hidden) real author.
export function DirectChatButton({ postType, postId, isOrganizationPost = false, wide = false }: DirectChatButtonProps) {
  const router = useRouter();
  const { t } = useI18n();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleClick() {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // 단계 5 N-7 분석: this post was opened from an AI recommendation card
        // (SimilarPostsSection adds via=rec to its links)
        body: JSON.stringify({ postType, postId, ...(new URLSearchParams(window.location.search).get("via") === "rec" && { viaRecommendation: true }) }),
      });
      const json = await res.json();
      if (!res.ok) {
        // 실명·학과 not entered yet: to the form, then back here.
        if (isIdentityRequired(json)) {
          router.push(identityFormHref(window.location.pathname + window.location.search));
          return;
        }
        setError(json.error ?? t("common.networkError"));
        setPending(false);
        return;
      }
      router.push(`/chat/${json.data.id}`);
    } catch {
      setError(t("common.networkError"));
      setPending(false);
    }
  }

  return (
    <div className={`flex flex-col gap-1 ${wide ? "items-stretch sm:items-start" : "items-start"}`}>
      {error && <p className="text-sm text-destructive">{error}</p>}
      <button
        type="button"
        onClick={handleClick}
        disabled={pending}
        className={`${wide ? "min-h-11 px-6" : "px-4 py-2"} rounded-full bg-primary text-sm font-semibold text-primary-foreground shadow-sm transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 disabled:opacity-60`}
      >
        {pending ? t("common.loading") : isOrganizationPost ? t("post.contactOrganization") : t("post.startChat")}
      </button>
    </div>
  );
}
