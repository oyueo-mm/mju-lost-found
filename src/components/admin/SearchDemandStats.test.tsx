import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/prisma", () => ({ prisma: {} }));

import { searchDemandReportOf } from "@/lib/metrics/searchDemandReport";
import { SearchDemandView } from "./SearchDemandStats";

describe("SearchDemandView", () => {
  it("shows not-measured without data", () => {
    const html = renderToStaticMarkup(<SearchDemandView report={searchDemandReportOf([])} />);
    expect(html).toContain("미측정");
  });

  it("describes stored words, not search text", () => {
    const html = renderToStaticMarkup(<SearchDemandView report={searchDemandReportOf([], { since: "2026-12-12" })} />);
    expect(html).toContain("검색 글은 저장하지 않고");
    expect(html).toContain("기타 검색(내용 미저장)");
  });
});
