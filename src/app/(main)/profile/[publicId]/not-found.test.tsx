import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import ProfileNotFound from "./not-found";

describe("profile not-found screen", () => {
  it("links back to home and the boards", () => {
    const html = renderToStaticMarkup(<ProfileNotFound />);
    expect(html).toContain('href="/"');
    expect(html).toContain('href="/lost"');
    expect(html).toContain('href="/found"');
    expect(html).toContain("존재하지 않는 프로필");
  });
});
