// R-5·N-7 codes and view type, safe for client components (no DB import).
// The logic lives in returnFeedback.ts.

export const RETURN_RATINGS = ["good", "okay", "bad"] as const;
export type ReturnRating = (typeof RETURN_RATINGS)[number];
export const isReturnRating = (v: unknown): v is ReturnRating => (RETURN_RATINGS as readonly unknown[]).includes(v);

export type ReturnFeedbackView = {
  returnId: number;
  role: "owner" | "finder";
  // the viewer is the partner (did not press 찾음 완료) and has not confirmed yet
  canConfirm: boolean;
  confirmed: boolean;
  // the viewer pressed 찾음 완료 (so a confirmation came from the partner)
  completedByMe: boolean;
  myRating: ReturnRating | null;
};
