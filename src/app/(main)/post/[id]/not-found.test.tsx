import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import PostNotFound from "./not-found";

describe("post not-found screen", () => {
  it("offers the author's own post list and the boards as ways out", () => {
    const html = renderToStaticMarkup(<PostNotFound />);
    expect(html).toContain('href="/posts/mine"');
    expect(html).toContain('href="/lost"');
    expect(html).toContain('href="/found"');
    expect(html).toContain('href="/search"');
    expect(html).toContain("내 게시글");
  });
});
