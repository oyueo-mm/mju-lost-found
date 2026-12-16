import { afterEach, expect, it, vi } from "vitest";
import { buildLlmsTxt } from "@/lib/llmsTxt";
import { GET } from "./route";

afterEach(() => vi.unstubAllEnvs());

it("serves a plain-text summary only on Production", async () => {
  vi.stubEnv("VERCEL_ENV", "production");
  const res = GET();
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toContain("text/plain");
  const body = await res.text();
  expect(body).toContain("# 명지대학교 분실물 센터");
  expect(body).toContain("https://mju-find.vercel.app/guide");
});

it("is hidden on Preview", () => {
  vi.stubEnv("VERCEL_ENV", "preview");
  expect(GET().status).toBe(404);
});

it("keeps the trust wording rules and lists no post-level URLs", () => {
  const text = buildLlmsTxt("https://mju-find.vercel.app");
  expect(text).not.toContain("비공식");
  expect(text).toContain("명지대학교 분실물 센터 운영팀");
  expect(text).not.toMatch(/\/post\//);
});
