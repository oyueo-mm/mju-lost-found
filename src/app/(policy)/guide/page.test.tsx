import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { SUPPORT_MAILTO } from "@/lib/contact";
import FindGuidePage, { metadata } from "./page";

const html = renderToStaticMarkup(FindGuidePage());
const text = html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, "&"));

describe("분실물 찾는 법 안내(G-2)", () => {
  it("is the indexable guide page", () => {
    expect(metadata.alternates?.canonical).toBe("/guide");
    expect(String(metadata.title)).toContain("명지대학교 분실물 찾는 법");
    expect(html).toContain("<h1");
  });

  it("links only to routes the service has and the public police search", () => {
    expect(hrefs).toEqual(
      expect.arrayContaining([
        "/found",
        "/search",
        "/lost/new",
        "/me/keyword-alerts",
        "/found/new",
        "https://minwon24.police.go.kr/cvlcpt/cvlcptAply.do?cvlcptId=MW-201",
        SUPPORT_MAILTO,
      ]),
    );
  });

  it("states only the confirmed cooperation scope and the operator team", () => {
    expect(text).toContain("학생지원팀·채플 측의 습득물 관리·운영 협조와 일부 경비실과 협의한 이용 안내");
    expect(text).toContain("명지대학교 분실물 센터 운영팀이 운영하는 교내 분실물 및 습득물 통합 조회·등록·관리 서비스입니다");
    // 학교 공식 운영 암시·전체 경비실 참여·신뢰 저하 라벨 금지(2026-12-16 확정).
    expect(text).not.toMatch(/비공식|공식 운영|공식 협약|모든 경비실|지정 보관/);
  });

  it("asks finders to hide names and student numbers in photos", () => {
    expect(text).toContain("이름이나 학번이 보이는 물건은 그 부분이 보이지 않게");
  });
});
