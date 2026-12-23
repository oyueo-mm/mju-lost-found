import { z } from "zod";

import { postTypeSchema } from "@/lib/posts/schema";

// Matches the legacy MESSAGE_PAGE_SIZE constant exactly.
export const MESSAGE_PAGE_SIZE = 50;

// The legacy app has no content length cap at all (Message.content is
// unbounded TEXT, and its Streamlit st.chat_input() passes no max_chars).
// This is a new, API-layer-only bound -- same reasoning as the post
// field caps in posts/schema.ts: a public write endpoint needs its own
// sane upper limit regardless of what the column allows.
export const MAX_MESSAGE_LENGTH = 2000;

// POST /api/chat -- a Phase 10 "direct" room: a viewer messaging a post's
// author straight from the board (mirrors legacy
// get_or_create_direct_chat_room). postType/postId reuse posts/schema.ts's
// own postTypeSchema rather than redeclaring "lost"/"found" here.
//
// Phase J-2: this used to be a union with a Match-based `{ matchId }`
// shape; the Match domain is gone, so only the direct shape remains.
export const createDirectChatRoomSchema = z.object({
  postType: postTypeSchema,
  postId: z.coerce.number().int().positive("postId가 올바르지 않습니다."),
  // Phase 12-9 §3/§4: omitted -- chat with the post's own author (unchanged
  // existing behavior). Present -- chat with *that comment's* actual
  // author instead. Only ever a comment id, never a raw userId: the
  // server resolves and re-validates the real author itself (see
  // getOrCreateDirectChatRoom's own comment) -- a client can't just claim
  // "chat with user 123".
  commentId: z.coerce.number().int().positive("commentId가 올바르지 않습니다.").optional(),
  // 단계 5 N-7 분석: opened from an AI recommendation card (a room fact only)
  viaRecommendation: z.literal(true).optional(),
});

export const createChatRoomSchema = createDirectChatRoomSchema;

// Phase 28-3: `content` alone used to always be required (min(1)); an
// image-only message has nothing to put there, so it's now optional at
// the schema level -- the "at least one of content/imagePath" rule is
// enforced by the .refine() below instead, and chat/service.ts::
// sendMessage() re-derives/re-validates imagePath server-side regardless
// (never trusts this shape alone -- same "the API schema is the first
// gate, the service function is the real one" convention every other
// mutation in this app follows).
// Phase D-3: replyToMessageId is optional -- omitted means a normal,
// non-reply message, exactly as before. Whether the referenced message
// actually exists and belongs to *this* chat room is re-validated
// server-side in chat/service.ts::sendMessage(), same "schema checks
// shape only" convention as every other optional id in this app's
// mutation schemas (e.g. comment/schema.ts's parentId).
export const sendMessageSchema = z
  .object({
    content: z.string().trim().max(MAX_MESSAGE_LENGTH, "메시지가 너무 깁니다.").optional(),
    imagePath: z.string().min(1).optional(),
    replyToMessageId: z.coerce.number().int().positive().optional(),
  })
  .refine((data) => Boolean(data.content) || Boolean(data.imagePath), {
    message: "메시지 또는 이미지를 입력해주세요.",
  });

// Cursor pagination (message id), not page/limit -- see
// idx_message_chat_room_created_id in schema.prisma, which this queries
// against directly. `before` is the smallest id already loaded; omitting
// it returns the most recent page.
export const listMessagesQuerySchema = z.object({
  before: z.coerce.number().int().positive().optional(),
});

// Phase D-4: a small, fixed set -- "고정된 소수의 emoji만 제공" -- enforced
// server-side (not just a UI picker limit) via z.enum below, same
// defense-in-depth convention this app's other write endpoints follow
// (e.g. postTypeSchema): the API is the real gate, never just the form.
export const ALLOWED_REACTION_EMOJIS = ["👍", "❤️", "😂", "😢", "😮"] as const;
export type ReactionEmoji = (typeof ALLOWED_REACTION_EMOJIS)[number];

// PATCH /api/chat/[id]/messages { messageId, emoji } -- reuses the same
// route file as GET (list)/POST (send) rather than adding a new one (see
// this phase's own function-count constraint). Toggle semantics (same
// emoji again removes it) live in chat/service.ts::toggleMessageReaction,
// not here -- this schema only checks shape.
export const toggleReactionSchema = z.object({
  messageId: z.coerce.number().int().positive("messageId가 올바르지 않습니다."),
  emoji: z.enum(ALLOWED_REACTION_EMOJIS),
});

// Phase P-6: PATCH /api/chat/[id]/messages { messageId, content } -- edits
// the sender's own message text. Same route/file as the reaction PATCH
// above (see that schema's own comment on why); the two request bodies
// are told apart by shape (`emoji` vs `content`) in the route handler
// itself, never a new endpoint. Image-only messages have nothing to edit
// via this -- `content` is required non-empty here, matching the compose
// bar's own text input (an edit never turns a message image-only, and
// never removes its image -- see chat/service.ts::editMessage).
export const editMessageSchema = z.object({
  messageId: z.coerce.number().int().positive("messageId가 올바르지 않습니다."),
  content: z.string().trim().min(1, "메시지를 입력해주세요.").max(MAX_MESSAGE_LENGTH, "메시지가 너무 깁니다."),
});

// Phase P-6: DELETE /api/chat/[id]/messages?messageId= -- soft-deletes
// (hides) the sender's own message, reusing Message.hiddenAt/
// hiddenByUserId (see schema.prisma's own comment) rather than a new
// column. A query param, not a body, matching this app's other DELETE
// endpoints that need one extra identifier (e.g. /api/posts/[id]/image's
// `?type=`).
export const deleteMessageQuerySchema = z.object({
  messageId: z.coerce.number().int().positive("messageId가 올바르지 않습니다."),
});

// POST /api/chat/[id]/read: the newest message id the client has shown.
// The server caps the read cursor there (markChatRoomRead's upToMessageId).
export const markReadSchema = z.object({
  upToMessageId: z.number().int().positive().max(2147483647),
});
