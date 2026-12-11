import { describe, expect, it } from "vitest";

import { channelOf, siteOf } from "@/lib/metrics/visits";
import { postShareDescription, postSharePath } from "./postShare";

describe("postSharePath", () => {
  it("게시글 경로와 유입 출처만 담는다", () => {
    expect(postSharePath("lost", 12, "everytime")).toBe("/post/12?type=lost&utm_source=everytime&utm_medium=share");
    expect(postSharePath("found", 3)).toBe("/post/3?type=found&utm_source=share&utm_medium=share");
  });

  it("에브리타임 링크는 기존 유입 집계에서 에브리타임으로 판별된다", () => {
    expect(siteOf(channelOf("direct", "everytime"))).toBe("everytime");
  });
});

describe("postShareDescription", () => {
  it("빈 값을 빼고 가운뎃점으로 잇는다", () => {
    expect(postShareDescription(["분실물", null, " 인문캠퍼스 ", ""])).toBe("분실물 · 인문캠퍼스");
  });
});
