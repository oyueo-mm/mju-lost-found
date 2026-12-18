import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import OrganizationNotFound from "./not-found";

describe("organization not-found screen", () => {
  it("links back to the organization list and the boards", () => {
    const html = renderToStaticMarkup(<OrganizationNotFound />);
    expect(html).toContain('href="/organizations"');
    expect(html).toContain('href="/found"');
    expect(html).toContain('href="/search"');
    expect(html).toContain("존재하지 않는 기관");
  });
});
