import { describe, expect, it } from "vitest";
import { CAMPUSES } from "./schema";
import { COLLEGE_CAMPUS, DEPARTMENT_CAMPUS, campusForDepartment } from "./departmentCampus";

describe("departmentCampus", () => {
  it("uses only real campuses and unique departments", () => {
    const all = [...DEPARTMENT_CAMPUS, ...COLLEGE_CAMPUS];
    for (const [, campus] of all) expect(CAMPUSES).toContain(campus);
    expect(new Set(all.map(([name]) => name)).size).toBe(all.length);
  });

  it("maps known departments and ignores unknown or empty ones", () => {
    expect(campusForDepartment("컴퓨터공학과")).toBe("자연캠퍼스");
    expect(campusForDepartment("법학과")).toBe("인문캠퍼스");
    expect(campusForDepartment("없는학과")).toBeNull();
    expect(campusForDepartment(null)).toBeNull();
    expect(campusForDepartment("")).toBeNull();
  });

  it("accepts a college name and spacing or suffix differences", () => {
    expect(campusForDepartment("공과대학")).toBe("자연캠퍼스");
    expect(campusForDepartment("경영대학")).toBe("인문캠퍼스");
    expect(campusForDepartment("컴퓨터 공학과")).toBe("자연캠퍼스");
    expect(campusForDepartment("컴퓨터공학전공")).toBe("자연캠퍼스");
    expect(campusForDepartment("학생지원팀")).toBeNull();
  });
});
