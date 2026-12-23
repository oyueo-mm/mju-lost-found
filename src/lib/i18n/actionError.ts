// Server Action용: 한국어 오류 문장을 화면 언어로 바꿔 `{ error }`로 돌려준다.
import { getLocale } from "./server";
import { translateServerText } from "./serverText";

export async function actionError(message: string): Promise<{ error: string }> {
  // 요청 밖(단위 시험)에서는 cookies()/headers()가 없어 한국어로 둔다.
  const locale = await getLocale().catch(() => "ko" as const);
  return { error: translateServerText(locale, message) };
}
