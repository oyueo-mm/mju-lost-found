import { afterEach, expect, it, vi } from "vitest";

vi.mock("next/font/google", () => ({ Geist: () => ({ variable: "" }), Geist_Mono: () => ({ variable: "" }) }));
vi.mock("./globals.css", () => ({}));
vi.mock("@/lib/i18n/server", () => ({ getTranslator: async () => (key: string) => key, getLocale: async () => "ko" }));
vi.mock("@/components/layout/VisitBeacon", () => ({ VisitBeacon: () => null }));

import { generateMetadata } from "./layout";

afterEach(() => vi.unstubAllEnvs());

// 단계 4 G-3: 모든 페이지의 Production 기본값은 이미지 검색 제외, Preview는 전체 noindex.
it("keeps images out of image search by default on Production", async () => {
  vi.stubEnv("VERCEL_ENV", "production");
  expect((await generateMetadata()).robots).toEqual({ noimageindex: true });
});

it("keeps Preview out of the index entirely", async () => {
  vi.stubEnv("VERCEL_ENV", "preview");
  expect((await generateMetadata()).robots).toEqual({ index: false, follow: false });
});
