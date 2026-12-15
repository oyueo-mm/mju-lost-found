import { describe, expect, it } from "vitest";

import { channelOf, siteOf } from "@/lib/metrics/visits";
import { everytimeShareText, postShareDescription, postSharePath } from "./postShare";

describe("postSharePath", () => {
  it("게시글 경로와 유입 출처만 담는다", () => {
    expect(postSharePath("lost", 12, "everytime")).toBe("/post/12?type=lost&utm_source=everytime&utm_medium=share");
    expect(postSharePath("found", 3)).toBe("/post/3?type=found&utm_source=share&utm_medium=share");
  });

  it("에브리타임 링크는 기존 유입 집계에서 에브리타임으로 판별된다", () => {
    expect(siteOf(channelOf("direct", "everytime"))).toBe("everytime");
  });
});

describe("everytimeShareText (E-1)", () => {
  const url = "https://example.test/post/3?type=found&utm_source=everytime&utm_medium=share";
  const base = { type: "found" as const, title: "검은색 반지갑", category: "지갑 · 반지갑", campus: "인문캠퍼스", place: "본관 3층 복도", custody: null };

  it("공개된 값과 링크로 짧은 글을 만든다", () => {
    expect(everytimeShareText(base, url)).toBe(["[습득] 검은색 반지갑", "지갑 · 반지갑 · 인문캠퍼스 본관 3층 복도", url].join("\n"));
    expect(everytimeShareText({ ...base, type: "lost", place: null }, url).split("\n").slice(0, 2)).toEqual([
      "[분실] 검은색 반지갑",
      "지갑 · 반지갑 · 인문캠퍼스",
    ]);
  });

  it("기관에 맡긴 곳은 담당자 확인 여부에 따라 이름을 달리 붙인다", () => {
    expect(everytimeShareText({ ...base, custody: { kind: "confirmed", place: "학생지원팀" } }, url)).toContain("\n보관 장소: 학생지원팀\n");
    expect(everytimeShareText({ ...base, custody: { kind: "reported", place: "종합관 경비실" } }, url)).toContain("\n맡긴 곳: 종합관 경비실\n");
  });

  it("제목의 줄바꿈을 한 줄로 펴고 길면 자른다", () => {
    const text = everytimeShareText({ ...base, title: `가\n나 ${"다".repeat(80)}` }, url);
    const head = text.split("\n")[0];
    expect(head.startsWith("[습득] 가 나 ")).toBe(true);
    expect(head.endsWith("…")).toBe(true);
    expect(head.length).toBe("[습득] ".length + 60);
  });
});

describe("postShareDescription", () => {
  it("빈 값을 빼고 가운뎃점으로 잇는다", () => {
    expect(postShareDescription(["분실물", null, " 인문캠퍼스 ", ""])).toBe("분실물 · 인문캠퍼스");
  });
});
