import { prisma } from "@/lib/db/prisma";
import { readCustody, type CustodyInput } from "./custodySchema";
import type { PostType } from "./schema";

// 연속 등록 ("다음 습득물 등록"): after a post is created, the next one can
// start from the same campus and 게시 주체 -- the parts that stay the same
// when one office registers a batch of items. A found post also keeps its
// 보관 상태 when it is 직접 보관 or 기관에 맡김 with the place typed for it
// (단계 4 O-1: the office keeps every item of the batch in the same place).
// 기타 is not carried: its text is the finder's own words about one item.
// Nothing about the item itself (title, description, category, place found,
// date, photos) is carried over, so two items' details can't run into each
// other. `afterId` is the previous post, so the form can drop a draft or a
// receipt that still belongs to it.
export type NextPostDefaults = { campus: string; organizationId: number | null; custody?: CustodyInput; afterId?: number };

// `afterParam` is the ?after=<post id> the post page's "다음 등록" link
// adds. Only the poster's own post counts, and its organization only if the
// poster can still post as it (one of `myOrganizations`, the same ACTIVE
// memberships the form offers) -- anything else falls back to the form's
// normal defaults.
export async function loadNextPostDefaults(
  type: PostType,
  afterParam: string | undefined,
  userId: number,
  myOrganizations: readonly { organizationId: number }[],
): Promise<NextPostDefaults | null> {
  const id = Number(afterParam);
  if (!afterParam || !Number.isSafeInteger(id) || id <= 0) return null;

  const where = { id, userId };
  const previous =
    type === "lost"
      ? await prisma.lostPost.findFirst({ where, select: { campus: true, organizationId: true } })
      : await prisma.foundPost.findFirst({ where, select: { campus: true, organizationId: true, custody: true } });
  if (!previous) return null;

  const organizationId =
    previous.organizationId != null && myOrganizations.some((m) => m.organizationId === previous.organizationId)
      ? previous.organizationId
      : null;
  const custody = "custody" in previous ? carriedCustody(previous.custody) : null;
  return { campus: previous.campus, organizationId, ...(custody && { custody }), afterId: id };
}

// Only the two answers that describe where the office keeps things.
export function carriedCustody(raw: unknown): CustodyInput | null {
  const info = readCustody(raw);
  if (info?.state === "SELF") return { state: "SELF", place: "" };
  if (info?.state === "REPORTED") return { state: "REPORTED", place: info.place };
  return null;
}
