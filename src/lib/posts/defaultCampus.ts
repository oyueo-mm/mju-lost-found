import { getOwnIdentityInfo } from "@/lib/identity/service";
import { campusForDepartment, type Campus } from "./departmentCampus";

// 새 글의 캠퍼스 기본값(본인 소속 기준). 비로그인·소속 없음·표에 없는 소속은
// null -- 폼이 DEFAULT_CAMPUS 를 쓴다.
export async function loadAffiliationCampus(userId: number | null): Promise<Campus | null> {
  if (userId === null) return null;
  return campusForDepartment((await getOwnIdentityInfo(userId))?.department);
}
