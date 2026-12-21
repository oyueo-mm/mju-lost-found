import { cache } from "react";

import { prisma } from "@/lib/db/prisma";

// 단계 5 N-4(소유자 요청으로 앞당김): 공유 안내·감사 쪽지 모음에 보이는
// "서비스 안에서 주인을 찾은 물건" 집계. 사람·글·날짜를 가리키지 않는 단일
// 숫자이고, 작을 때는 오히려 신뢰를 깎으므로 10건 미만이면 보이지 않는다.
// 정확한 값 대신 아래 단위로 내려 보여 개별 건을 추적할 수 없게 한다.
export const PUBLIC_RETURNED_MIN = 10;

export function displayReturnedCount(count: number): number | null {
  if (!Number.isFinite(count) || count < PUBLIC_RETURNED_MIN) return null;
  if (count < 100) return Math.floor(count / 10) * 10;
  return Math.floor(count / 50) * 50;
}

// 한 요청 안에서는 한 번만 읽고, 읽기 실패는 오류 화면이 아니라 "표시 안 함"이다.
export const publicReturnedCount = cache(async (): Promise<number | null> => {
  try {
    return displayReturnedCount(await prisma.postReturn.count({ where: { revokedAt: null } }));
  } catch (error) {
    console.error("Failed to count returned items", error);
    return null;
  }
});
