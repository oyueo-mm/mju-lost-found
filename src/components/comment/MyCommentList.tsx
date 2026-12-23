"use client";

import { useState } from "react";
import Link from "next/link";

import type { PostType } from "@/lib/posts/schema";
import { formatRelativeTime } from "./CommentSection";
import { useI18n } from "@/lib/i18n/client";
import { EmptyState } from "@/components/ui/EmptyState";

type MyCommentDTO = {
  id: number;
  content: string;
  // Passed straight from the Server Component as a real Date -- same
  // convention CommentSection's own initialComments prop already uses,
  // not a serialized string (only a client-side fetch() response needs
  // `new Date(...)`, see CommentSection's own handleSubmit).
  createdAt: Date;
  parentId: number | null;
  replyToNickname: string | null;
  post: { id: number; type: PostType; title: string; hidden?: boolean };
};

// Phase H-8: "내가 쓴 댓글" (/me/comments). Deletion reuses the exact same
// endpoint CommentSection's own handleDelete already calls
// (DELETE /api/posts/[id]/comments/[commentId]?type=...) -- no new/
// duplicate delete route or logic, per this phase's own spec. The [id]
// segment is accepted but unused by that route (a commentId alone is
// enough to find and authorize the row, see comment/service.ts's
// deleteComment) -- this just passes comment.post.id the same way every
// other caller passes *some* post id there.
export function MyCommentList({ comments: initialComments }: { comments: MyCommentDTO[] }) {
  const { t, locale } = useI18n();
  const [comments, setComments] = useState(initialComments);
  const [pendingId, setPendingId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleDelete(comment: MyCommentDTO) {
    if (pendingId !== null) return;
    // Same confirmation copy as CommentSection's own delete button --
    // deleting a top-level comment here cascades its replies exactly the
    // same way (Comment.parentId's onDelete: Cascade), regardless of
    // which UI triggered it.
    if (!confirm(t("comment.deleteConfirm"))) return;

    setPendingId(comment.id);
    setError(null);
    try {
      const res = await fetch(`/api/posts/${comment.post.id}/comments/${comment.id}?type=${comment.post.type}`, {
        method: "DELETE",
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error ?? t("comment.deleteFailed"));
        return;
      }
      setComments((prev) => prev.filter((c) => c.id !== comment.id));
    } catch {
      setError(t("common.networkError"));
    } finally {
      setPendingId(null);
    }
  }

  if (comments.length === 0) {
    return <EmptyState title={t("myComments.empty")} />;
  }

  return (
    <div className="flex flex-col gap-3">
      {error && <p className="text-sm text-destructive">{error}</p>}
      {comments.map((comment) => (
        <div key={comment.id} className="flex flex-col gap-2 rounded-card border border-border bg-card p-4 text-sm">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <span className="rounded-full bg-muted px-2 py-0.5 font-medium text-foreground">
              {t(comment.post.type === "lost" ? "post.type.lost" : "post.type.found")}
            </span>
            {comment.post.hidden ? (
              <span className="truncate font-medium">{t("myComments.hiddenPost")}</span>
            ) : (
              <Link
                href={`/post/${comment.post.id}?type=${comment.post.type}#comment-${comment.id}`}
                className="truncate font-medium text-foreground hover:underline"
              >
                {comment.post.title}
              </Link>
            )}
          </div>

          {comment.replyToNickname && (
            <span className="text-xs text-muted-foreground">
              {t("myComments.replyBefore")}{t("myComments.replyBefore") && " "}<span className="font-medium text-primary">@{comment.replyToNickname}</span>{t("myComments.replyAfter")}
            </span>
          )}

          <p className="whitespace-pre-wrap text-foreground">{comment.content}</p>

          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>{formatRelativeTime(comment.createdAt, t, locale)}</span>
            <div className="flex items-center gap-3">
              {!comment.post.hidden && (
                <Link
                  href={`/post/${comment.post.id}?type=${comment.post.type}#comment-${comment.id}`}
                  className="underline hover:text-foreground"
                >
                  {t("myComments.viewInPost")}
                </Link>
              )}
              <button
                type="button"
                onClick={() => handleDelete(comment)}
                disabled={pendingId !== null}
                className="text-destructive underline disabled:opacity-60"
              >
                {t(pendingId === comment.id ? "common.deleting" : "common.delete")}
              </button>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}
