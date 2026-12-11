import { describe, expect, it } from "vitest";
import { CAMPUSES } from "./schema";
import {
  DEPARTMENT_CAMPUS,
  DEPARTMENT_OPTIONS,
  DEPARTMENT_PREF_KEY,
  campusForDepartment,
  readDepartmentPref,
  writeDepartmentPref,
} from "./departmentCampus";

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
}

describe("departmentCampus", () => {
  it("uses only real campuses and unique departments", () => {
    for (const [, campus] of DEPARTMENT_CAMPUS) expect(CAMPUSES).toContain(campus);
    expect(new Set(DEPARTMENT_OPTIONS).size).toBe(DEPARTMENT_OPTIONS.length);
  });

  it("maps known departments and ignores unknown or empty ones", () => {
    expect(campusForDepartment("컴퓨터공학과")).toBe("자연캠퍼스");
    expect(campusForDepartment("법학과")).toBe("인문캠퍼스");
    expect(campusForDepartment("없는학과")).toBeNull();
    expect(campusForDepartment(null)).toBeNull();
    expect(campusForDepartment("")).toBeNull();
  });

  it("stores the choice only for known departments and clears it", () => {
    const s = memoryStorage();
    writeDepartmentPref(s, "법학과");
    expect(readDepartmentPref(s)).toBe("법학과");
    writeDepartmentPref(s, "가짜학과");
    expect(readDepartmentPref(s)).toBeNull();
    writeDepartmentPref(s, "법학과");
    writeDepartmentPref(s, null);
    expect(s.getItem(DEPARTMENT_PREF_KEY)).toBeNull();
  });

  it("treats a tampered stored value and a throwing storage as no preference", () => {
    expect(readDepartmentPref(memoryStorage({ [DEPARTMENT_PREF_KEY]: "<script>" }))).toBeNull();
    const broken = { getItem: () => { throw new Error("x"); }, setItem: () => { throw new Error("x"); }, removeItem: () => { throw new Error("x"); } };
    expect(readDepartmentPref(broken)).toBeNull();
    expect(() => writeDepartmentPref(broken, "법학과")).not.toThrow();
    expect(readDepartmentPref(null)).toBeNull();
  });
});
