import { prisma } from "@/lib/db/prisma";
import { looksPersonal } from "@/lib/thanks/eligibility";

// N-1 소유 확인 질문.
//
// 습득자가 공개 글에 쓰지 않은 특징 하나를 *고정 질문*으로 고르고, 예상 답을
// 자기만 보는 메모로 남긴다. 연락한 사람에게는 질문만 보이고(게시글·채팅방),
// 답은 채팅으로 한다. 판정은 습득자가 한다:
//   - 시스템은 답을 받아 채점하지 않는다. 오답·무응답이라도 채팅·반환은 막히지
//     않는다(정당한 주인이 기억이 흐리거나 표현이 달라도 돌려받을 수 있게).
//   - 질문은 물건의 특징만 묻는다. 이름·학번·연락처 같은 개인정보를 답으로
//     요구하는 질문은 목록에 없고, 메모에 그런 값이 보이면 저장하지 않는다.
//   - 메모는 작성자 본인만 화면에서 본다. 게시글이 지워지면 함께 지워진다.
//   - 반환 완료(status 완료) 뒤에는 게시글·채팅방 어디에도 보이지 않는다.

export const OWNERSHIP_QUESTIONS = ["inside", "mark", "accessory", "damage", "detail"] as const;
export type OwnershipQuestion = (typeof OWNERSHIP_QUESTIONS)[number];
export const OWNERSHIP_NOTE_MAX = 100;

export const isOwnershipQuestion = (v: unknown): v is OwnershipQuestion => (OWNERSHIP_QUESTIONS as readonly unknown[]).includes(v);

export type OwnershipCheckInput = { question: OwnershipQuestion; note: string | null };

export type OwnershipInputError = "invalid_question" | "note_too_long" | "note_personal";

// 메모 검증. 빈 메모는 null(질문만 두기). 개인정보처럼 보이는 메모(전화번호·
// 학번·이메일 모양)는 거부한다 -- 물건 특징만 적도록.
export function parseOwnershipInput(raw: { question?: unknown; note?: unknown }): { ok: true; value: OwnershipCheckInput } | { ok: false; error: OwnershipInputError } {
  if (!isOwnershipQuestion(raw.question)) return { ok: false, error: "invalid_question" };
  const note = typeof raw.note === "string" ? raw.note.normalize("NFC").replace(/\s+/gu, " ").trim() : "";
  if (note.length > OWNERSHIP_NOTE_MAX) return { ok: false, error: "note_too_long" };
  if (note && looksPersonal(note)) return { ok: false, error: "note_personal" };
  return { ok: true, value: { question: raw.question, note: note || null } };
}

// 게시글을 보는 사람에게 보일 것: 작성자는 질문+메모, 다른 사람은 질문만.
export type OwnershipCheckView = { question: OwnershipQuestion; note: string | null } | null;

export async function ownershipCheckFor(foundPostId: number, viewer: { isAuthor: boolean }): Promise<OwnershipCheckView> {
  const row = await prisma.ownershipCheck.findUnique({ where: { foundPostId }, select: { question: true, note: true } });
  if (!row || !isOwnershipQuestion(row.question)) return null;
  return { question: row.question, note: viewer.isAuthor ? row.note : null };
}

export type OwnershipSaveResult = "ok" | "not_found" | "forbidden" | OwnershipInputError;

// 작성자만 설정·변경·삭제한다(input null = 삭제). 삭제된·탈퇴한 글은 바꿀 수 없다.
export async function saveOwnershipCheck(userId: number, foundPostId: number, input: { question?: unknown; note?: unknown } | null): Promise<OwnershipSaveResult> {
  const post = await prisma.foundPost.findUnique({ where: { id: foundPostId }, select: { userId: true, removedAt: true } });
  if (!post || post.removedAt) return "not_found";
  if (post.userId !== userId) return "forbidden";
  if (input === null) {
    await prisma.ownershipCheck.deleteMany({ where: { foundPostId } });
    return "ok";
  }
  const parsed = parseOwnershipInput(input);
  if (!parsed.ok) return parsed.error;
  await prisma.ownershipCheck.upsert({
    where: { foundPostId },
    create: { foundPostId, question: parsed.value.question, note: parsed.value.note },
    update: { question: parsed.value.question, note: parsed.value.note },
  });
  return "ok";
}
