// N-1 소유 확인 질문의 고정 목록과 한도. 클라이언트 컴포넌트가 가져가도 되도록
// DB를 가져오지 않는다(저장·조회는 ownershipCheck.ts).

export const OWNERSHIP_QUESTIONS = ["inside", "mark", "accessory", "damage", "detail"] as const;
export type OwnershipQuestion = (typeof OWNERSHIP_QUESTIONS)[number];
export const OWNERSHIP_NOTE_MAX = 100;

export const isOwnershipQuestion = (v: unknown): v is OwnershipQuestion => (OWNERSHIP_QUESTIONS as readonly unknown[]).includes(v);
