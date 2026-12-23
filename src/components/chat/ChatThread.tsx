"use client";

import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import Image from "next/image";

import { imageErrorKey, ImageProcessingError, uploadChatImage, validateImageFile } from "@/lib/images/client";
import { formatAbsoluteTime, formatRelativeTime } from "@/lib/time/relativeTime";
import { useI18n } from "@/lib/i18n/client";
import { MessageActionMenu } from "@/components/chat/MessageActionMenu";
import { useChatRoomRealtime } from "@/components/chat/useChatRoomRealtime";
import {boundedSignal,ChatAccessRevoked,SYNC_TIMEOUT_MS,validReadHint,type ReadCursor} from "./synchronizer";
import { chatPresenceAction } from "@/app/(main)/me/push/actions";
import { dispatchChatUnreadCount } from "@/components/layout/chatUnreadEvent";
import { CameraIcon, UserIcon } from "@/components/icons";
import { LOCALE_INTL_TAG } from "@/lib/i18n/config";
import { chatText } from "@/lib/i18n/chatPlaceholder";
import { isSameCalendarDay, isSameMessageGroup } from "./messageGrouping";
import { formatKstDate } from "@/lib/i18n/formatDate";

// Phase D-3: mirrors chat/service.ts's MessageReplyPreview -- no
// createdAt/etc, just enough to render an inline quote (sender + a short
// snippet), same "preview travels with the reply, no second round-trip"
// shape the server already sends.
type ReplyPreview = {
  id: number;
  senderNickname: string | null;
  content: string;
  hasImage: boolean;
};

// Phase D-4: mirrors chat/service.ts's ReactionSummary -- one entry per
// distinct emoji actually used, never one per individual reaction.
type ReactionSummary = { emoji: string; count: number; reactedByMe: boolean };

type MessageItem = {
  id: number;
  senderUserId: number;
  senderNickname: string | null;
  content: string;
  imageUrl: string | null;
  createdAt: string;
  // Phase P-6: null means never edited -- see chat/service.ts's
  // MessageDTO.editedAt for the full reasoning.
  editedAt: string | null;
  // Phase P-6: true once this message has been soft-deleted (by its
  // sender or an admin) -- content is already the server-masked
  // placeholder string when this is true, see chat/service.ts's
  // maskedContent().
  isDeleted: boolean;
  // Phase N: replaces the old `readAt: string | null` -- see chat/
  // service.ts's MessageDTO.readByCounterpart for the full reasoning.
  // Only meaningful for a message where isMine is true; combined at
  // render time with otherUserLastReadId (live updates from realtime
  // "read" events) via isReadByCounterpart() below.
  readByCounterpart: boolean;
  isMine: boolean;
  replyTo: ReplyPreview | null;
  reactions: ReactionSummary[];
};

function formatChatDay(date: Date, locale: keyof typeof LOCALE_INTL_TAG): string {
  return formatKstDate(date, locale);
}

// All message fetching/sending happens via our own server API (never a
// direct DB/AI call from this Client Component) -- see Phase 10 spec
// section 16. `isMine` comes pre-computed from the server (relative to
// the authenticated session), never derived from anything client-side.
// sendBlockedNotice (실명·학과 not entered yet): the conversation stays
// readable, and this notice takes the place of the message box -- the
// server refuses sending anyway (requireIdentityForApi).
// 상태 안내 줄 (찾음 완료 / 다시 진행 중): drawn from the post's status history
// between the messages by time. Not messages: they never count as anyone
// writing, as unread, or for a push.
export type ChatStatusEvent = { id: number; at: string; kind: "completed" | "reopened" };
// Phase 3-B: other system cards placed in the conversation by time the same
// way (the 반환 완료 card, sent / received 감사 후기) -- rendered by the page.
export type ChatTimelineCard = { key: string; at: string; node: ReactNode };

// A system line, never a speech bubble: centered, full width, its own
// surface and a leading rule so it is not mistaken for a message.
function StatusLine({ event, label, time }: { event: ChatStatusEvent; label: string; time: string }) {
  return (
    <div role="status" className="my-2 flex justify-center" data-status-event={event.kind}>
      <span className="max-w-[90%] rounded-lg bg-muted px-3 py-1.5 text-center text-xs break-keep [overflow-wrap:anywhere] text-muted-foreground">
        {label} <span className="whitespace-nowrap text-muted-foreground">· {time}</span>
      </span>
    </div>
  );
}

export function ChatThread(props:Parameters<typeof ChatThreadView>[0]){
  return <ChatThreadView key={`${props.currentUserId}:${props.chatRoomId}`} {...props}/>;
}

function ChatThreadView({
  chatRoomId,
  currentUserId,
  sendBlockedNotice,
  statusEvents = [],
  timelineCards = [],
  trackPresence = false,
}: {
  chatRoomId: number;
  currentUserId: number;
  sendBlockedNotice?: ReactNode;
  statusEvents?: ChatStatusEvent[];
  timelineCards?: ChatTimelineCard[];
  // chat push is configured on this deployment: report the room on screen
  trackPresence?: boolean;
}) {
  const { t, locale } = useI18n();
  const router = useRouter();
  const statusLabel = (e: ChatStatusEvent) => (e.kind === "completed" ? t("chat.status.completed") : t("chat.status.reopened"));
  // status lines and the page's system cards, in time order
  const timeline: ChatTimelineCard[] = [
    ...statusEvents.map((e) => ({ key: `s${e.id}`, at: e.at, node: <StatusLine event={e} label={statusLabel(e)} time={formatAbsoluteTime(new Date(e.at), locale)} /> })),
    ...timelineCards,
  ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const statusLine = (item: ChatTimelineCard) => <Fragment key={item.key}>{item.node}</Fragment>;
  const eventsUpTo = (fromMs: number, toMs: number) => timeline.filter((e) => { const at = Date.parse(e.at); return at > fromMs && at <= toMs; });
  const [messages, setMessages] = useState<MessageItem[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [usingPolling, setUsingPolling] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [content, setContent] = useState("");
  const [sending, setSending] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [imageError, setImageError] = useState<string | null>(null);
  // Phase D-3: which message (if any) the compose bar is currently
  // replying to -- built directly from that message's own already-loaded
  // MessageItem (no extra fetch needed, same reasoning as
  // MessageActionMenu's own "no server round-trip for a client action"
  // design).
  const [replyingTo, setReplyingTo] = useState<ReplyPreview | null>(null);
  // Phase P-6: which message (if any) is currently showing inline edit UI
  // in place of its normal bubble -- lives here (not inside
  // MessageActionMenu) because saving needs to update this component's
  // own `messages` state, the same way handleSend/handleReactionChange
  // already do. editDraft is the textarea's own controlled value, seeded
  // from the message's current content when editing starts.
  const [editingMessageId, setEditingMessageId] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  // Phase N: the counterpart's read cursor, updated only by authorized API
  // read-state responses -- null means "no live update received yet this
  // session", in which case each message's own server-computed
  // readByCounterpart (accurate as of the last fetch) is all that's used;
  // see isReadByCounterpart() below. Never regresses (see the realtime
  // handler below), same one-way-forward guarantee markChatRoomRead()
  // itself has server-side.
  const [otherUserLastReadId, setOtherUserLastReadId] = useState<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const messageInputRef = useRef<HTMLInputElement>(null);
  const refocusInputAfterSendRef = useRef(false);
  const listRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  // Whether the view should follow along to the newest message -- starts
  // true (a freshly opened room should land on the latest message), kept
  // in sync by handleScroll below. A user who has scrolled up to read
  // history sets this to false, so a later re-render (e.g. loadOlder
  // prepending history, or a stray state update) never yanks their
  // position back down to the bottom.
  const stickToBottomRef = useRef(true);

  useEffect(() => {
    if (sending || !refocusInputAfterSendRef.current) return;
    refocusInputAfterSendRef.current = false;
    const frame = window.requestAnimationFrame(() => messageInputRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [sending]);

  // 다국어(i18n) Phase: 아래 "채팅방을 처음 열 때 한 번" 로딩 effect는
  // chatRoomId가 바뀔 때만 다시 돌아야 한다 -- 그런데 그 안에서 실패
  // 문구를 만들 때 t()를 쓰므로, t를 의존성 배열에 그대로 넣으면 사용자가
  // Footer에서 언어를 바꿀 때마다 메시지 목록 전체를 다시 불러오고
  // 스크롤 위치까지 초기화된다. ref에 최신 번역기를 담아두고 effect는
  // 그걸 읽게 해서, 재실행 조건은 예전 그대로 두면서도 에러 문구는 항상
  // 현재 언어로 나오게 한다.
  const tRef = useRef(t);
  useEffect(() => {
    tRef.current = t;
  }, [t]);

  const paginationAbort = useRef<AbortController | null>(null);
  const mutationEpoch = useRef(0);
  const postStatus = useRef<string | null | undefined>(undefined);
  useEffect(() => () => paginationAbort.current?.abort(), []);

  // From lg the room list (a Server Component: last message, unread count)
  // sits beside this thread. When a sync brings a message from the other
  // side that is newer than any seen so far, refresh it -- at most every
  // 10 s, never on the first load, never on phones (list is another page).
  const newestSeenId = useRef<number | null>(null);
  const lastListRefresh = useRef(0);
  const refreshListOnNewIncoming = useCallback((batch: MessageItem[]) => {
    const newest = batch.reduce((max, m) => Math.max(max, m.id), 0);
    const previous = newestSeenId.current;
    newestSeenId.current = Math.max(previous ?? 0, newest);
    if (previous === null || newest <= previous) return;
    if (!batch.some((m) => m.id > previous && m.senderUserId !== currentUserId)) return;
    if (!window.matchMedia("(min-width: 1024px)").matches) return;
    const now = Date.now();
    if (now - lastListRefresh.current < 10_000) return;
    lastListRefresh.current = now;
    router.refresh();
  }, [currentUserId, router]);

  // Read marking (P-3, 2026-11-21): GET .../messages no longer changes read
  // state, so after a sync shows a message newer than the last one marked,
  // POST .../read with that id. Same moments as before (first load, every
  // realtime/polling sync that brings something new), one extra request only
  // when there is something new to mark. A failure leaves lastMarked where it
  // was, so the next sync retries.
  const lastMarkedId = useRef(0);
  const wantedMarkId = useRef(0);
  const markedRoom = useRef(chatRoomId);
  const markingRoom = useRef<number | null>(null);
  const markRead = useCallback(async (upToMessageId: number) => {
    if (markedRoom.current !== chatRoomId) {
      // Same component instance reused for another room: start over.
      markedRoom.current = chatRoomId;
      lastMarkedId.current = 0;
      wantedMarkId.current = 0;
    }
    wantedMarkId.current = Math.max(wantedMarkId.current, upToMessageId);
    if (markingRoom.current === chatRoomId) return; // the running loop picks the newer id up
    markingRoom.current = chatRoomId;
    try {
      while (markedRoom.current === chatRoomId && wantedMarkId.current > lastMarkedId.current) {
        const target = wantedMarkId.current;
        // Bounded like every sync (synchronizer.ts): a hung call must not
        // block read marking for the rest of the visit. Marking is idempotent,
        // so a late success after the timeout does no harm.
        const wait = boundedSignal(undefined, SYNC_TIMEOUT_MS);
        let json: { data?: { unreadChatCount?: unknown } };
        try {
          const res = await fetch('/api/chat/'+chatRoomId+'/read', {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({upToMessageId:target}),cache:"no-store",signal:wait.signal});
          if(!res.ok||markedRoom.current!==chatRoomId)break;
          json = await res.json();
        } finally {
          wait.clear();
        }
        lastMarkedId.current=Math.max(lastMarkedId.current,target);
        if(typeof json.data?.unreadChatCount==="number")dispatchChatUnreadCount(json.data.unreadChatCount);
      }
    } catch {
      // best effort: the next sync tries again
    } finally {
      if (markingRoom.current === chatRoomId) {
        // A failed target is retried only by a later sync, never in a loop.
        if (markedRoom.current === chatRoomId) wantedMarkId.current = lastMarkedId.current;
        markingRoom.current = null;
      }
    }
  }, [chatRoomId]);

  // Initial load, realtime hints and fallback all use the hook's one-flight
  // scheduler. A read hint never becomes UI state without this API response.
  const syncLatest = useCallback(async (signal: AbortSignal): Promise<ReadCursor[]> => {
    const epoch=mutationEpoch.current;
    try {
      const res = await fetch('/api/chat/'+chatRoomId+'/messages', {signal,cache:"no-store"});
      if(res.status===401||res.status===403||res.status===404){
        if(!signal.aborted){setMessages([]);setError(tRef.current("chatThread.loadFailed"));}
        throw new ChatAccessRevoked();
      }
      if(!res.ok)throw new Error("Chat sync unavailable");
      const json = await res.json();if(signal.aborted)return [];
      setError(null);
      refreshListOnNewIncoming(json.data as MessageItem[]);
      setMessages(prev => {
        if(epoch!==mutationEpoch.current)return prev;
        const byId=new Map((prev??[]).map(m=>[m.id,m]));
        for(const m of json.data as MessageItem[])byId.set(m.id,m);
        return [...byId.values()].sort((a,b)=>a.id-b.id);
      });
      setHasMore(json.pagination.hasMore);
      const newest=(json.data as MessageItem[]).reduce((max,m)=>Math.max(max,m.id),0);
      if(newest>0)void markRead(newest);
      const cursors:ReadCursor[]=Array.isArray(json.readState?.cursors)?json.readState.cursors.filter(validReadHint):[];
      if(cursors.length)setOtherUserLastReadId(prev=>Math.max(prev??0,...cursors.map(c=>c.lastReadMessageId)));
      if(json.postStatus!==undefined){
        if(postStatus.current!==undefined&&postStatus.current!==json.postStatus)router.refresh();
        postStatus.current=json.postStatus;
      }
      return cursors;
    }catch(error){if(!signal.aborted&&!(error instanceof ChatAccessRevoked))setError(tRef.current("common.networkError"));throw error;}
  },[chatRoomId,router,refreshListOnNewIncoming,markRead]);

  // 채팅 웹 푸시: tell the server this room is on screen (visible tab only),
  // every 10 s, and that it no longer is when hidden or left. A push to this
  // user for this room is skipped only while that mark is fresh.
  useEffect(() => {
    if (!trackPresence) return;
    const ping = (visible: boolean) => void chatPresenceAction(chatRoomId, visible).catch(() => {});
    let timer: number | null = null;
    const update = () => {
      const visible = document.visibilityState === "visible";
      if (timer !== null) window.clearInterval(timer);
      timer = null;
      ping(visible);
      if (visible) timer = window.setInterval(() => ping(true), 10_000);
    };
    update();
    document.addEventListener("visibilitychange", update);
    const leave = () => ping(false);
    window.addEventListener("pagehide", leave);
    return () => {
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("pagehide", leave);
      if (timer !== null) window.clearInterval(timer);
      ping(false);
    };
  }, [chatRoomId, trackPresence]);

  const refreshChat=useChatRoomRealtime(chatRoomId,currentUserId, {
    sync: syncLatest,
    identityChanged: () => {setMessages([]);router.refresh();},
    pollingChanged: setUsingPolling,
  });

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
    // Cleanup only needs to run once, on unmount -- revoking on every
    // dependency change would invalidate a preview still on screen (same
    // pattern ImageUploader.tsx's own preview cleanup uses).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Auto-scroll to the newest message: on initial load (stickToBottomRef
  // starts true, so the very first non-null `messages` lands here), and
  // whenever the last message id changes (a new message was sent or
  // appended -- see handleSend). Deliberately keyed on the *last message's
  // id*, not `messages` itself/its length -- loadOlder() prepends older
  // messages onto the front of the array without changing what the last
  // one is, so this effect doesn't fire for that case at all (no
  // scroll-to-bottom needed while paging up through history, matching the
  // "이전 메시지 불러오기" flow's own intent). When it does fire, whether it
  // actually scrolls still depends on stickToBottomRef -- a new message
  // arriving while the user is reading old ones doesn't yank them down.
  const lastMessageId = messages && messages.length > 0 ? messages[messages.length - 1].id : null;
  useEffect(() => {
    if (lastMessageId === null) return;
    if (stickToBottomRef.current) {
      bottomRef.current?.scrollIntoView({ block: "end" });
    }
  }, [lastMessageId]);

  // Keeps stickToBottomRef in sync with where the user actually is --
  // within ~80px of the bottom counts as "following along". A small
  // threshold (not 0) so a smooth-scroll animation settling slightly
  // early/late, or the image onLoad re-scroll below, doesn't itself flip
  // this to false.
  function handleScroll() {
    const el = listRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickToBottomRef.current = distanceFromBottom < 80;
  }

  // A message image loads asynchronously and can grow the scroll
  // container's height *after* the id-keyed effect above already ran --
  // without this, a photo message would often land just short of fully
  // in view. Re-checking stickToBottomRef here (not scrolling
  // unconditionally) keeps this consistent with "don't yank a user who's
  // scrolled away from the bottom".
  function handleImageLoad() {
    if (stickToBottomRef.current) {
      bottomRef.current?.scrollIntoView({ block: "end" });
    }
  }

  async function loadOlder() {
    if (!messages || messages.length === 0 || loadingMore || paginationAbort.current) return;
    const controller=new AbortController();paginationAbort.current=controller;
    setLoadingMore(true);
    setError(null);
    try {
      const oldestId = messages[0].id;
      const wait=boundedSignal(controller.signal,SYNC_TIMEOUT_MS);
      let res:Response,json:{data?:unknown;error?:string;pagination?:{hasMore:boolean}};
      try{res = await fetch(`/api/chat/${chatRoomId}/messages?before=${oldestId}`,{signal:wait.signal,cache:"no-store"});json = await res.json();}finally{wait.clear();}
      if(controller.signal.aborted)return;
      if (!res.ok) {
        setError(json.error ?? t("chatThread.loadOlderFailed"));
        return;
      }
      setMessages(prev=>{const byId=new Map((json.data as MessageItem[]).map(m=>[m.id,m]));for(const m of prev??[])byId.set(m.id,m);return [...byId.values()].sort((a,b)=>a.id-b.id);});
      setHasMore(Boolean(json.pagination?.hasMore));
    } catch {
      if(!controller.signal.aborted)setError(t("common.networkError"));
    } finally {
      if(paginationAbort.current===controller){paginationAbort.current=null;if(!controller.signal.aborted)setLoadingMore(false);}
    }
  }

  function handleFileChange(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0] ?? null;
    setImageError(null);

    if (!file) {
      clearSelectedFile();
      return;
    }

    const validationError = validateImageFile(file);
    if (validationError) {
      setImageError(t(imageErrorKey(validationError)));
      event.target.value = "";
      return;
    }

    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setSelectedFile(file);
    setPreviewUrl(URL.createObjectURL(file));
  }

  function clearSelectedFile() {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setSelectedFile(null);
    setPreviewUrl(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  // Image-only, text-only, or both -- the only thing required to enable
  // sending is that at least one of the two is present (mirrors
  // sendMessageSchema's own .refine() server-side). Upload happens first
  // (POST /api/chat/[id]/upload -> direct-to-Storage), then the resulting
  // path is reported to POST /api/chat/[id]/messages alongside the text,
  // same two-step "upload, then attach" flow post images already use.
  async function handleSend(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = content.trim();
    if ((!trimmed && !selectedFile) || sending) return;
    setSending(true);
    setError(null);
    try {
      let imagePath: string | undefined;
      if (selectedFile) {
        try {
          const uploaded = await uploadChatImage(chatRoomId, selectedFile);
          imagePath = uploaded.path;
        } catch (uploadError) {
          setError(t(uploadError instanceof ImageProcessingError ? "image.processFailed" : "chatThread.uploadFailed"));
          return;
        }
      }

      const res = await fetch(`/api/chat/${chatRoomId}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: trimmed || undefined,
          imagePath,
          replyToMessageId: replyingTo?.id,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        setError(json.error ?? t("chatThread.sendFailed"));
        return;
      }
      mutationEpoch.current++;
      setMessages((prev) => [...(prev ?? []).filter(m=>m.id!==json.data.id),json.data].sort((a,b)=>a.id-b.id));
      refreshChat();
      setContent("");
      clearSelectedFile();
      setReplyingTo(null);
      refocusInputAfterSendRef.current = true;
    } catch {
      setError(t("common.networkError"));
    } finally {
      setSending(false);
    }
  }

  // Phase D-4: the server always returns that one message's *full*
  // reaction summary (never a delta) -- see toggleMessageReaction()'s own
  // comment on why counts are never incremented/decremented optimistically
  // on the client (another participant may have reacted concurrently).
  function handleReactionChange(messageId: number, reactions: ReactionSummary[]) {
    mutationEpoch.current++;
    setMessages((prev) => (prev ? prev.map((m) => (m.id === messageId ? { ...m, reactions } : m)) : prev));
    refreshChat();
  }

  // Single fetch reused by both MessageActionMenu's emoji picker and the
  // reaction badges' own click-to-toggle below -- same PATCH
  // /api/chat/[id]/messages route the GET/POST handlers already live on
  // (no new API route). Throws on failure so MessageActionMenu can show
  // the error inline in its picker; badge clicks fall back to the
  // existing top-level error banner instead of their own per-message UI.
  async function toggleReaction(messageId: number, emoji: string) {
    const res = await fetch(`/api/chat/${chatRoomId}/messages`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messageId, emoji }),
    });
    const json = await res.json();
    if (!res.ok) {
      throw new Error(json.error ?? t("chatThread.reactionFailed"));
    }
    handleReactionChange(messageId, json.data.reactions);
  }

  // Phase P-6: enters inline-editing mode for this message -- passed to
  // MessageActionMenu as onEdit. The actual save/cancel UI lives in the
  // render below (a textarea in place of the normal bubble), not here.
  function startEditing(m: MessageItem) {
    setEditingMessageId(m.id);
    setEditDraft(m.content);
    setEditError(null);
  }

  function cancelEditing() {
    setEditingMessageId(null);
    setEditDraft("");
    setEditError(null);
  }

  // Same PATCH route the reaction toggle above already uses -- a body
  // with `content` (not `emoji`) dispatches to editMessage server-side
  // instead (see the route's own comment). The response is this
  // message's full, fresh MessageDTO, so it replaces the local copy
  // directly -- no extra re-fetch needed, same pattern handleSend already
  // uses for a freshly-sent message.
  async function saveEdit(messageId: number) {
    const trimmed = editDraft.trim();
    if (!trimmed || editSaving) return;
    setEditSaving(true);
    setEditError(null);
    try {
      const res = await fetch(`/api/chat/${chatRoomId}/messages`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messageId, content: trimmed }),
      });
      const json = await res.json();
      if (!res.ok) {
        setEditError(json.error ?? t("chatThread.editFailed"));
        return;
      }
      mutationEpoch.current++;
      setMessages((prev) => (prev ? prev.map((m) => (m.id === messageId ? { ...m, ...json.data } : m)) : prev));
      refreshChat();
      cancelEditing();
    } catch {
      setEditError(t("common.networkError"));
    } finally {
      setEditSaving(false);
    }
  }

  // Passed to MessageActionMenu as onDelete. The DELETE response only
  // carries { messageId }, not the masked content string -- syncLatest()
  // re-fetches through the same authorized GET the initial load already
  // uses, picking up the server's own "삭제된 메시지입니다." placeholder
  // (chat/service.ts's maskedContent()) rather than duplicating that
  // string here. Throws on failure so MessageActionMenu shows the error
  // inline, same convention as toggleReaction above.
  async function deleteMessageById(messageId: number) {
    const res = await fetch(`/api/chat/${chatRoomId}/messages?messageId=${messageId}`, { method: "DELETE" });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(json.error ?? t("chatThread.deleteFailed"));
    }
    mutationEpoch.current++;
    refreshChat();
  }

  // Phase N: the server-computed flag (accurate as of the last fetch) is
  // the baseline; a live "read" broadcast received since then can only
  // ever push otherUserLastReadId forward, never backward, so `||` here
  // is safe -- once true, never flips back to false for this message.
  function isReadByCounterpart(m: MessageItem): boolean {
    return m.readByCounterpart || (otherUserLastReadId !== null && m.id <= otherUserLastReadId);
  }

  return (
    // min-h-0 on both this root and the message list below is what makes
    // the compose bar actually stay put as messages accumulate: a flex
    // child's default min-height is `auto` (its own content size), not
    // `0` -- without overriding that, `flex-1` on the message list can
    // grow past its parent's bounded height (set by the chat page's own
    // `h-[70dvh]` wrapper) instead of shrinking to fit and scrolling
    // internally, which is what was pushing the input off-screen as the
    // thread grew. No `position: fixed` needed -- the page's own bounded-
    // height flex column already gives every descendant a real height to
    // fill, this was just missing the one declaration that lets a flex
    // item respect it.
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <div role="status" data-testid="chat-connection-status" className={usingPolling ? "text-sm text-muted-foreground" : "sr-only"}>
        {usingPolling ? t("chatThread.pollingStatus") : ""}
      </div>
      {error && (
        <p className="rounded-lg bg-destructive-muted px-4 py-2 text-sm text-destructive">
          {error}
        </p>
      )}

      <div ref={listRef} onScroll={handleScroll} data-testid="chat-message-list" className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
        {hasMore && (
          <button
            type="button"
            onClick={loadOlder}
            disabled={loadingMore}
            className="self-center rounded-full border border-border px-4 py-1 text-xs text-foreground disabled:opacity-60"
          >
            {loadingMore ? t("common.loading") : t("chatThread.loadOlder")}
          </button>
        )}

        {messages === null ? (
          <p className="text-center text-sm text-muted-foreground">{t("chatThread.loading")}</p>
        ) : messages.length === 0 ? (
          <p className="text-center text-sm text-muted-foreground">
            {t("chatThread.empty")}
          </p>
        ) : (
          messages.map((m, index) => {
            const previousMessage = messages[index - 1];
            const nextMessage = messages[index + 1];
            const groupStart = !isSameMessageGroup(previousMessage, m);
            const groupEnd = !isSameMessageGroup(m, nextMessage);
            const dateChanged = !isSameCalendarDay(previousMessage, m);

            const beforeThis = eventsUpTo(previousMessage ? Date.parse(String(previousMessage.createdAt)) : -Infinity, Date.parse(String(m.createdAt)));
            const afterLast = nextMessage ? [] : eventsUpTo(Date.parse(String(m.createdAt)), Infinity);
            return (
            <div key={m.id} className="flex flex-col">
              {beforeThis.map(statusLine)}
              {dateChanged && (
                <div className="my-2 flex items-center gap-3 text-xs text-muted-foreground" role="separator">
                  <span className="h-px flex-1 bg-border" />
                  <span>{formatChatDay(new Date(m.createdAt), locale)}</span>
                  <span className="h-px flex-1 bg-border" />
                </div>
              )}
              <div className={`flex flex-col ${m.isMine ? "items-end" : "items-start"} ${groupStart ? "mt-1" : "mt-0.5"}`}>
              {groupStart && !m.isMine && (
                <div className="mb-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span className="flex size-5 items-center justify-center rounded-full bg-muted" aria-hidden="true">
                    <UserIcon className="size-3" />
                  </span>
                  <span>{m.senderNickname ?? t("common.unknown")}</span>
                </div>
              )}
              {editingMessageId === m.id ? (
                // Phase P-6: inline editing replaces the normal bubble in
                // place (no separate modal/screen) -- sized/aligned like
                // the bubble it stands in for, so the layout doesn't jump.
                <div className="flex w-full max-w-[75%] flex-col gap-1.5">
                  <textarea
                    value={editDraft}
                    onChange={(e) => setEditDraft(e.target.value)}
                    maxLength={2000}
                    rows={2}
                    autoFocus
                    disabled={editSaving}
                    className="w-full rounded-lg border border-border bg-transparent px-3 py-2 text-sm text-foreground disabled:opacity-60"
                  />
                  {editError && <p className="text-xs text-destructive">{editError}</p>}
                  <div className={`flex gap-2 ${m.isMine ? "justify-end" : "justify-start"}`}>
                    <button
                      type="button"
                      onClick={cancelEditing}
                      disabled={editSaving}
                      className="rounded-full border border-border px-3 py-1 text-xs text-foreground disabled:opacity-60"
                    >
                      {t("common.cancel")}
                    </button>
                    <button
                      type="button"
                      onClick={() => saveEdit(m.id)}
                      disabled={editSaving || !editDraft.trim()}
                      className="rounded-full bg-primary px-3 py-1 text-xs font-medium text-primary-foreground disabled:opacity-60"
                    >
                      {editSaving ? t("common.saving") : t("common.save")}
                    </button>
                  </div>
                </div>
              ) : (
                // Phase D-2: replaces the always-visible "신고" link with an
                // action menu (desktop hover "⋯", mobile long-press) --
                // wraps just the image/bubble (not the sender label or
                // timestamp below), so the press target is the message
                // content itself. createReport() itself still rejects
                // reporting your own message, so this isn't hidden for
                // m.isMine either -- same "validate at submit, not in the
                // UI" rule the old always-visible button used.
                <MessageActionMenu
                  messageId={m.id}
                  align={m.isMine ? "end" : "start"}
                  content={m.content}
                  isMine={m.isMine}
                  isDeleted={m.isDeleted}
                  onReply={() =>
                    setReplyingTo({
                      id: m.id,
                      senderNickname: m.senderNickname,
                      content: m.content,
                      hasImage: Boolean(m.imageUrl),
                    })
                  }
                  onReact={(emoji) => toggleReaction(m.id, emoji)}
                  onEdit={() => startEditing(m)}
                  onDelete={() => deleteMessageById(m.id)}
                >
                  {m.replyTo && (
                    <div
                      className={`mb-1 max-w-full truncate rounded-lg border-l-2 border-border bg-muted/60 px-2 py-1 text-xs text-muted-foreground`}
                    >
                      <span className="font-medium">{m.replyTo.senderNickname ?? t("common.unknown")}</span>
                      {": "}
                      {chatText(t, m.replyTo.content) || (m.replyTo.hasImage ? t("chatThread.photo") : "")}
                    </div>
                  )}
                  {m.imageUrl && (
                    <div className="mb-1 max-w-[240px] overflow-hidden rounded-2xl border border-border">
                      {/* m.imageUrl is our own /api/chat/.../image endpoint
                          (access-checked, redirects to a short-lived signed
                          URL for the private chat-images bucket).
                          unoptimized: the browser fetches it directly with
                          the viewer's own session -- never through the
                          shared /_next/image cache, which can't be
                          invalidated and would outlive a deleted image. */}
                      <Image
                        unoptimized
                        src={m.imageUrl}
                        alt={t("chatThread.sentImageAlt")}
                        width={480}
                        height={480}
                        className="h-auto w-full"
                        onLoad={handleImageLoad}
                      />
                    </div>
                  )}
                  {m.content && (
                    <div
                      // Soft Card: mine light blue, theirs light grey -- both
                      // dark text; long words and line breaks stay inside
                      className={`rounded-2xl px-3.5 py-2 text-sm leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] text-foreground ${
                        m.isMine ? "rounded-br-sm bg-primary-muted" : "rounded-bl-sm bg-muted"
                      } ${m.isDeleted ? "italic opacity-70" : ""}`}
                    >
                      {chatText(t, m.content)}
                    </div>
                  )}
                </MessageActionMenu>
              )}
              {/* Phase D-4: existing badges are themselves clickable (not
                  just the picker) -- tapping your own already-picked emoji
                  again removes it, same toggle semantics as picking it
                  fresh from the menu, just faster than opening the menu
                  again. reactedByMe gets a filled/tinted style so it's
                  visually distinct from a badge you haven't picked. */}
              {m.reactions.length > 0 && (
                <div className={`mt-1 flex flex-wrap gap-1 ${m.isMine ? "justify-end" : "justify-start"}`}>
                  {m.reactions.map((r) => (
                    <button
                      key={r.emoji}
                      type="button"
                      onClick={() => toggleReaction(m.id, r.emoji).catch(() => setError(t("chatThread.reactionFailed")))}
                      className={`flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs ${
                        r.reactedByMe
                          ? "border-primary bg-primary-muted text-primary"
                          : "border-border bg-card text-muted-foreground hover:border-foreground/30"
                      }`}
                    >
                      <span>{r.emoji}</span>
                      <span>{r.count}</span>
                    </button>
                  ))}
                </div>
              )}
              {/* title: the exact date/time on hover/long-press -- this
                  phase's own "필요한 경우 오래된 메시지는 정확한 날짜/시간을
                  확인할 수 있게 한다". */}
              {groupEnd && <span className="mt-0.5 text-xs text-muted-foreground" title={formatAbsoluteTime(new Date(m.createdAt), locale)}>
                {index === messages.length - 1
                  ? formatRelativeTime(new Date(m.createdAt), t)
                  : formatAbsoluteTime(new Date(m.createdAt), locale)}
                {/* Phase P-6: never shown for a hidden/deleted message --
                    m.editedAt is already forced to null for those server-
                    side (see chat/service.ts's listMessages own comment). */}
                {m.editedAt ? t("comment.edited") : ""}
                {m.isMine ? ` · ${isReadByCounterpart(m) ? t("chatThread.read") : t("chatThread.unread")}` : ""}
              </span>}
              </div>
              {afterLast.map(statusLine)}
            </div>
          )})
        )}
        {messages !== null && messages.length === 0 && timeline.map(statusLine)}
        {/* Bottom sentinel -- scrollIntoView({ block: "end" }) targets this
            empty marker rather than the list container itself, so the
            scroll lands exactly past the last message regardless of its
            height (including a photo's, once it finishes loading -- see
            handleImageLoad). */}
        <div ref={bottomRef} />
      </div>

      {/* shrink-0: the compose area's own natural height is never
          compressed by flex-shrink, so it stays fully visible at the
          bottom regardless of how tall the (already min-h-0-capped)
          message list above gets. */}
      <div className="flex shrink-0 flex-col gap-2">
        {imageError && <p className="text-xs text-destructive">{imageError}</p>}

        {previewUrl && (
          <div className="relative w-fit">
            {/* eslint-disable-next-line @next/next/no-img-element -- local blob: object URL preview, not a remote/optimizable image. */}
            <img src={previewUrl} alt={t("chatThread.previewAlt")} className="h-20 w-20 rounded-lg object-cover" />
            <button
              type="button"
              onClick={clearSelectedFile}
              disabled={sending}
              className="absolute -top-1.5 -right-1.5 rounded-full bg-card px-1.5 py-0.5 text-xs text-destructive shadow-sm disabled:opacity-60"
            >
              ×
            </button>
          </div>
        )}

        {replyingTo && (
          <div className="flex items-center gap-2 rounded-lg border-l-2 border-primary bg-muted/60 px-3 py-1.5 text-xs">
            <div className="min-w-0 flex-1 truncate">
              <span className="font-medium text-foreground">{replyingTo.senderNickname ?? t("common.unknown")}</span>
              <span className="text-muted-foreground">
                {": "}
                {chatText(t, replyingTo.content) || (replyingTo.hasImage ? t("chatThread.photo") : "")}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setReplyingTo(null)}
              aria-label={t("chatThread.cancelReply")}
              className="shrink-0 text-muted-foreground hover:text-foreground"
            >
              ×
            </button>
          </div>
        )}

        {sendBlockedNotice ?? (
          <form onSubmit={handleSend} className="flex gap-2">
            <label
              aria-label={t("chatThread.photo")}
              className="flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-full border border-border text-foreground hover:border-primary hover:bg-primary-muted has-[:disabled]:pointer-events-none has-[:disabled]:opacity-50"
            >
              <CameraIcon className="size-4.5" />
              <span className="sr-only">{t("chatThread.photo")}</span>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                disabled={sending}
                onChange={handleFileChange}
                className="sr-only"
              />
            </label>
            <input
              ref={messageInputRef}
              type="text"
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder={t("chatThread.placeholder")}
              maxLength={2000}
              disabled={sending}
              // min-w-0: a text input's default min-width is its intrinsic
              // width (size=20, ~226px), so flex-1 alone could not shrink it
              // and on a 320px screen it pushed 전송 past the edge (page 352px).
              className="min-w-0 flex-1 rounded-full border border-border bg-transparent px-4 py-2 text-sm text-foreground disabled:opacity-60"
            />
            <button
              type="submit"
              disabled={sending || (!content.trim() && !selectedFile)}
              className="shrink-0 whitespace-nowrap rounded-full bg-primary px-5 py-2 text-sm font-medium text-primary-foreground disabled:opacity-60"
            >
              {sending ? t("chatThread.sending") : t("chatThread.send")}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
