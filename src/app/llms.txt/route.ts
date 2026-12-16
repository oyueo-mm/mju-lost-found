import { PRODUCTION_HOST } from "@/lib/devstats/vercelDeployment.mjs";
import { buildLlmsTxt } from "@/lib/llmsTxt";

// 단계 4 G-4. 본문은 lib/llmsTxt.ts(정적 사실만).
export function GET(): Response {
  // Preview 배포는 robots·sitemap과 같이 발견 대상이 아니다.
  if (process.env.VERCEL_ENV !== "production") return new Response("Not Found", { status: 404 });
  return new Response(buildLlmsTxt(`https://${PRODUCTION_HOST}`), {
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "public, max-age=3600, s-maxage=86400",
    },
  });
}
