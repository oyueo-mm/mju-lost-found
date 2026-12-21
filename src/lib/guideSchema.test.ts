import { describe, expect, it } from "vitest";
import { GUIDE_FAQ, guideFaqSchema, guideFaqSchemaJson } from "./guideSchema";

describe("guideFaqSchema", () => {
  const schema = guideFaqSchema("example.test");

  it("is a FAQPage with one Question per FAQ entry", () => {
    expect(schema["@type"]).toBe("FAQPage");
    expect(schema.url).toBe("https://example.test/guide");
    expect(schema.mainEntity).toHaveLength(GUIDE_FAQ.length);
    for (const q of schema.mainEntity) {
      expect(q["@type"]).toBe("Question");
      expect(q.acceptedAnswer.text.length).toBeGreaterThan(10);
    }
  });

  it("does not imply school operation or invent locations", () => {
    const text = JSON.stringify(schema);
    expect(text).not.toMatch(/비공식|공식 운영|공식 서비스|학교가 운영|CollegeOrUniversity/);
    expect(text).not.toMatch(/\d{2,3}-\d{3,4}-\d{4}/);
  });

  it("escapes < so the script tag cannot be closed", () => {
    expect(guideFaqSchemaJson("example.test")).not.toContain("<");
  });
});
