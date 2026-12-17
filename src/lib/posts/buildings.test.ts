import { describe, expect, it } from "vitest";

import { matchBuilding, suggestBuildings, withBuilding } from "./buildings";
import { CAMPUS_LOCATIONS } from "./campusLocations";

describe("N-3 matchBuilding", () => {
  it("reads every official place name as itself", () => {
    for (const campus of ["인문캠퍼스", "자연캠퍼스"] as const)
      for (const place of CAMPUS_LOCATIONS[campus]) expect(matchBuilding(campus, place)).toBe(place);
  });

  it("reads free text with floors and rooms as the building", () => {
    expect(matchBuilding("인문캠퍼스", "종합관 4층 강의실")).toBe("종합관(S1)");
    expect(matchBuilding("인문캠퍼스", "종합관 대강당 앞")).toBe("종합관 대강당(채플관, S11001)");
    expect(matchBuilding("인문캠퍼스", "S1 3층")).toBe("종합관(S1)");
    expect(matchBuilding("인문캠퍼스", "S10 로비")).toBe("MCC관(S10)");
    expect(matchBuilding("인문캠퍼스", "도서관 2층 열람실")).toBe("방목학술정보관(도서관, S9)");
    expect(matchBuilding("자연캠퍼스", "도서관 2층 열람실")).toBe("자연도서관");
    expect(matchBuilding("자연캠퍼스", "3공 실습실")).toBe("제3공학관(Y19)");
    expect(matchBuilding("자연캠퍼스", "제5공학관 실습실")).toBe("제5공학관(Y5)");
    expect(matchBuilding("자연캠퍼스", "대운동장 스탠드")).toBe("대운동장");
    expect(matchBuilding("자연캠퍼스", "기숙사 1층")).toBe("생활관(Y30~35)");
  });

  it("keeps the campus separate and returns null for unknown text", () => {
    expect(matchBuilding("인문캠퍼스", "명진당 열람실")).toBeNull();
    expect(matchBuilding("자연캠퍼스", "명진당 열람실")).toBe("명진당(Y3)");
    expect(matchBuilding("인문캠퍼스", "버스 안")).toBeNull();
    expect(matchBuilding("인문캠퍼스", null)).toBeNull();
    expect(matchBuilding("없는캠퍼스", "정문")).toBeNull();
  });

  it("does not read a code inside a longer code", () => {
    expect(matchBuilding("인문캠퍼스", "S11001호")).toBe("종합관 대강당(채플관, S11001)");
    expect(matchBuilding("인문캠퍼스", "S100")).toBeNull();
  });
});

describe("N-3 suggestBuildings", () => {
  it("suggests buildings while typing and stops once an official name is chosen", () => {
    expect(suggestBuildings("인문캠퍼스", "도서")).toContain("방목학술정보관(도서관, S9)");
    expect(suggestBuildings("자연캠퍼스", "공학")).toEqual(["제1공학관(Y_)", "제2공학관(Y8)", "제3공학관(Y19)", "제4공학관(Y13)"]);
    expect(suggestBuildings("인문캠퍼스", "종합관 3층")[0]).toBe("종합관(S1)");
    expect(suggestBuildings("인문캠퍼스", "종합관(S1)")).toEqual([]);
    expect(suggestBuildings("인문캠퍼스", "")).toEqual([]);
  });
});

describe("N-3 withBuilding", () => {
  it("swaps only the building part and keeps floors and rooms", () => {
    expect(withBuilding("도서관 2층 열람실", "방목학술정보관(도서관, S9)")).toBe("방목학술정보관(도서관, S9) 2층 열람실");
    expect(withBuilding("종합관 3층", "종합관(S1)")).toBe("종합관(S1) 3층");
    expect(withBuilding("도서", "자연도서관")).toBe("자연도서관");
  });

  it("stops suggesting a building once its official name is in the text", () => {
    expect(suggestBuildings("인문캠퍼스", "종합관(S1) 3층")).toEqual([]);
  });
});

describe("N-3 #125 review regressions", () => {
  it("does not join a code with the floor number that follows it", () => {
    expect(matchBuilding("자연캠퍼스", "Y1 3층")).toBe("학생회관(Y1)");
    expect(matchBuilding("자연캠퍼스", "Y2 3층")).toBe("창조예술관(Y2)");
    expect(matchBuilding("인문캠퍼스", "S1 3층")).toBe("종합관(S1)");
    expect(suggestBuildings("자연캠퍼스", "Y1 3층")[0]).toBe("학생회관(Y1)");
  });

  it("keeps the floor when a typed building code is replaced", () => {
    expect(withBuilding("S1 3층", "종합관(S1)")).toBe("종합관(S1) 3층");
    expect(withBuilding("Y19 302호", "제3공학관(Y19)")).toBe("제3공학관(Y19) 302호");
    expect(withBuilding("1층 S10 로비", "MCC관(S10)")).toBe("1층 MCC관(S10) 로비");
  });
});
