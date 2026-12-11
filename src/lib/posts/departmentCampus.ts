import { CAMPUSES } from "./schema";

// 학과별 기본 캠퍼스 추천. 학교가 공개한 학과 소재지를 정적 표로 둔 것이며
// 서버·DB와 무관하다. 사용자의 실명·학과(UserIdentityInfo, 신고 처리 목적)는
// 읽지 않는다: 학과는 사용자가 등록 화면에서 직접 고르고, 선택값은 이 기기의
// localStorage에만 남는다(서버로 전송·집계하지 않음). 게시글의 campus는
// 제출 전에 언제든 직접 바꿀 수 있다.
//
// 소재지는 학교 사정으로 바뀔 수 있다. 틀리면 이 표만 고치면 된다.
export type Campus = (typeof CAMPUSES)[number];

const HUMAN: Campus = "인문캠퍼스";
const NATURAL: Campus = "자연캠퍼스";

export const DEPARTMENT_CAMPUS: ReadonlyArray<readonly [department: string, campus: Campus]> = [
  // 인문캠퍼스(서울)
  ["국어국문학과", HUMAN], ["영어영문학과", HUMAN], ["중어중문학과", HUMAN], ["일어일문학과", HUMAN],
  ["아랍지역학과", HUMAN], ["사학과", HUMAN], ["문헌정보학과", HUMAN], ["철학과", HUMAN], ["문예창작학과", HUMAN],
  ["행정학과", HUMAN], ["경제학과", HUMAN], ["정치외교학과", HUMAN], ["디지털미디어학부", HUMAN],
  ["법학과", HUMAN], ["경영학과", HUMAN], ["국제통상학과", HUMAN], ["경영정보학과", HUMAN],
  ["청소년지도학과", HUMAN], ["아동학과", HUMAN],
  ["디지털콘텐츠디자인학과", HUMAN], ["데이터테크놀로지전공", HUMAN], ["응용소프트웨어전공", HUMAN],
  // 자연캠퍼스(용인)
  ["전기공학과", NATURAL], ["전자공학과", NATURAL], ["화학공학과", NATURAL], ["신소재공학과", NATURAL],
  ["환경에너지공학과", NATURAL], ["토목환경공학과", NATURAL], ["기계공학과", NATURAL], ["산업경영공학과", NATURAL],
  ["컴퓨터공학과", NATURAL], ["정보통신공학과", NATURAL], ["건축학부", NATURAL], ["교통공학과", NATURAL],
  ["수학과", NATURAL], ["물리학과", NATURAL], ["화학과", NATURAL], ["식품영양학과", NATURAL], ["생명과학정보학과", NATURAL],
  ["디자인학부", NATURAL], ["바둑학과", NATURAL], ["음악학부", NATURAL], ["스포츠학부", NATURAL], ["영상애니메이션학과", NATURAL],
];

export const DEPARTMENT_OPTIONS: readonly string[] = DEPARTMENT_CAMPUS.map(([d]) => d);

export function campusForDepartment(department: string | null | undefined): Campus | null {
  if (!department) return null;
  return DEPARTMENT_CAMPUS.find(([d]) => d === department)?.[1] ?? null;
}

// 이 기기에만 저장하는 선택값. 비어 있거나 표에 없는 값은 없는 것으로 본다.
export const DEPARTMENT_PREF_KEY = "mju.departmentPref";

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function readDepartmentPref(storage: StorageLike | null): string | null {
  try {
    const value = storage?.getItem(DEPARTMENT_PREF_KEY) ?? null;
    return value && campusForDepartment(value) ? value : null;
  } catch {
    return null;
  }
}

export function writeDepartmentPref(storage: StorageLike | null, department: string | null): void {
  try {
    if (!storage) return;
    if (department && campusForDepartment(department)) storage.setItem(DEPARTMENT_PREF_KEY, department);
    else storage.removeItem(DEPARTMENT_PREF_KEY);
  } catch {
    // 저장소를 못 쓰면(사생활 보호 모드 등) 추천만 없을 뿐이다.
  }
}
