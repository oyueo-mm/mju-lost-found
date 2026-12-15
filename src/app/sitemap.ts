import type { MetadataRoute } from "next";
import { PRODUCTION_HOST } from "@/lib/devstats/vercelDeployment.mjs";

export default function sitemap(): MetadataRoute.Sitemap {
  if (process.env.VERCEL_ENV !== "production") return [];

  // /guide: 단계 4 G-2 안내 페이지(정적, 로그인 없이 열림).
  return ["/", "/lost", "/found", "/guide"].map((path) => ({ url: `https://${PRODUCTION_HOST}${path}` }));
}
