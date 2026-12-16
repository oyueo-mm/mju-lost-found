import { describe, expect, it } from "vitest";
import { SUPPORT_EMAIL } from "@/lib/contact";
import { siteSchema, siteSchemaJson } from "./siteSchema";

describe("siteSchema", () => {
  const schema = siteSchema("example.test");

  it("names the service and its operator team, not the school", () => {
    expect(schema["@type"]).toBe("WebSite");
    expect(schema.name).toBe("명지대학교 분실물 센터");
    expect(schema.alternateName).toBe("MJU Find");
    expect(schema.description).toBe("교내 분실물 및 습득물 통합 조회·등록·관리 서비스");
    expect(schema.publisher).toEqual({
      "@type": "Organization",
      name: "명지대학교 분실물 센터 운영팀",
      url: "https://example.test/",
      email: SUPPORT_EMAIL,
    });
    const text = JSON.stringify(schema);
    // 학교 운영 암시·신뢰 저하 라벨 금지(2026-12-16 확정 표기).
    expect(text).not.toMatch(/비공식|공식 운영|parentOrganization|CollegeOrUniversity|mju\.ac\.kr/);
  });

  it("points the site search at /search?q=", () => {
    expect(schema.potentialAction).toEqual({
      "@type": "SearchAction",
      target: { "@type": "EntryPoint", urlTemplate: "https://example.test/search?q={search_term_string}" },
      "query-input": "required name=search_term_string",
    });
  });

  it("keeps one top-level object and escapes < for the script tag", () => {
    const json = siteSchemaJson("example.test");
    expect(json).not.toContain("<");
    expect(JSON.parse(json).name).toBe("명지대학교 분실물 센터");
  });
});
