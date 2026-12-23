import { CAMPUSES } from "./schema";

// 글쓰기 화면의 캠퍼스 기본값을 회원의 소속(학과·단과대학)으로 정한다. 이용자가
// 고르는 칸은 없고, 표에 없는 소속이면 기본 캠퍼스를 그대로 쓴다.
//
// 소속은 이미 동의받아 저장한 값(UserIdentityInfo.department)을 본인 화면의
// 기본값에만 쓴다(처리방침 2항의 추가 이용: 게시와 관련 있고, 불이익이 없으며,
// 새로 저장·공개하는 값이 없다). 브라우저에는 소속이 아니라 캠퍼스만 내려간다.
// 게시글의 campus 는 제출 전에 언제든 바꿀 수 있다.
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

// Google 계정 이름의 소속은 학과가 아니라 단과대학일 수 있다.
export const COLLEGE_CAMPUS: ReadonlyArray<readonly [college: string, campus: Campus]> = [
  ["인문대학", HUMAN], ["사회과학대학", HUMAN], ["경영대학", HUMAN], ["법과대학", HUMAN], ["ICT융합대학", HUMAN],
  ["자연과학대학", NATURAL], ["공과대학", NATURAL], ["건축대학", NATURAL], ["예술체육대학", NATURAL],
];

// 띄어쓰기와 끝의 과·학과·학부·전공 차이는 같은 소속으로 본다.
function key(name: string): string {
  return name.replace(/\s+/g, "").replace(/(과|학부|전공)$/, "");
}

const BY_KEY = new Map([...DEPARTMENT_CAMPUS, ...COLLEGE_CAMPUS].map(([name, campus]) => [key(name), campus]));

export function campusForDepartment(department: string | null | undefined): Campus | null {
  if (!department) return null;
  return BY_KEY.get(key(department)) ?? null;
}
