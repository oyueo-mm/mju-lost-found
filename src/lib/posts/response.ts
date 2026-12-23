import { NextResponse } from "next/server";

import { requestLocale, translateServerText } from "@/lib/i18n/serverText";
import { normalizeRoute, observeTiming } from "@/lib/metrics/record";
import { crossOriginRejection } from "@/lib/security/sameOrigin";

import type { PostMutationResult } from "./service";

// Consistent JSON envelope for every Route Handler in this project:
// `{ data }` (optionally with `pagination`) on success, `{ error }` on
// failure. Never forwards a caught exception's message/stack -- callers
// pass their own safe, user-facing string.
//
// Split out from http.ts on purpose: this file has no next-auth import
// chain, so tests can import it directly without pulling in next-auth
// (which doesn't resolve under Vitest's plain Node ESM outside of Next's
// own bundler).
export function jsonError(status: number, error: string) {
  return NextResponse.json({ error }, { status });
}

export function jsonOk<T>(data: T, init?: { status?: number }) {
  return NextResponse.json({ data }, { status: init?.status ?? 200 });
}

// `{ error }`의 한국어 문장을 요청자의 언어로 바꾼다. 상태 코드·헤더(Retry-After
// 등)와 다른 필드는 그대로다.
async function localizeErrorResponse(response: NextResponse, headers: Headers | undefined): Promise<NextResponse> {
  const locale = requestLocale(headers);
  if (response.status < 400 || locale === "ko") return response;
  const body: unknown = await response.clone().json().catch(() => null);
  if (!body || typeof body !== "object" || typeof (body as { error?: unknown }).error !== "string") return response;
  const error = translateServerText(locale, (body as { error: string }).error);
  const nextHeaders = new Headers(response.headers);
  nextHeaders.delete("content-length");
  return NextResponse.json({ ...body, error }, { status: response.status, headers: nextHeaders });
}

// Wraps a Route Handler so an unexpected failure (most commonly: no live
// DB in this phase) never reaches the client as a bare 500 with an empty
// body or a leaked stack trace -- it's logged server-side and turned into
// the same `{ error }` envelope every other response in this API uses.
export function withErrorHandling<Args extends unknown[]>(
  handler: (...args: Args) => Promise<NextResponse>,
) {
  return async (...args: Args): Promise<NextResponse> => {
    // 운영 통계: every API route's time and outcome, aggregated in memory
    // (lib/metrics/record.ts) -- never ids, never bodies.
    const request = args[0] as { method?: string; url?: string; headers?: Headers } | undefined;
    const t0 = performance.now();
    let status = 500;
    try {
      // CSRF second layer (P-2, src/lib/security/sameOrigin.ts): a
      // cross-origin POST/PUT/PATCH/DELETE is refused before any session
      // lookup or handler work. Safe methods pass unchanged.
      const refused = request ? crossOriginRejection(request) : null;
      if (refused) {
        status = refused.status;
        return refused;
      }
      const response = await handler(...args);
      status = response.status;
      return await localizeErrorResponse(response, request?.headers);
    } catch (error) {
      console.error("Unhandled error in API route:", error);
      return localizeErrorResponse(jsonError(500, "서버 오류가 발생했습니다. 잠시 후 다시 시도해주세요."), request?.headers);
    } finally {
      observeTiming(normalizeRoute(request?.method ?? "?", request?.url), performance.now() - t0, status >= 500);
    }
  };
}

// Same message the legacy db._require_not_suspended() raises
// (SUSPENDED_ACCOUNT_MESSAGE), reused verbatim for parity.
export const SUSPENDED_ACCOUNT_MESSAGE = "정지된 계정은 이 기능을 사용할 수 없습니다.";

export function postMutationResultToResponse<T>(
  result: PostMutationResult<T>,
  successStatus = 200,
): NextResponse {
  switch (result.kind) {
    case "ok":
      return jsonOk(result.data, { status: successStatus });
    case "not_found":
      return jsonError(404, "게시물을 찾을 수 없습니다.");
    case "forbidden":
      switch (result.reason) {
        case "suspended":
          return jsonError(403, SUSPENDED_ACCOUNT_MESSAGE);
        case "organization_not_found":
          return jsonError(404, "단체를 찾을 수 없습니다.");
        case "organization_inactive":
          return jsonError(403, "비활성화된 단체 명의로는 게시할 수 없습니다.");
        case "custody_managed":
          return jsonError(403, "기관에서 접수한 물품의 보관 정보·캠퍼스는 담당 기관에 변경을 요청해주세요.");
        case "organization_not_member":
          return jsonError(403, "해당 단체의 구성원만 단체 명의로 게시할 수 있습니다.");
        default:
          return jsonError(403, "본인 게시물만 수정/삭제할 수 있습니다.");
      }
  }
}
