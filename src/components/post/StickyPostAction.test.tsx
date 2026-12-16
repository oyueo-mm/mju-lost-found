import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { StickyPostAction } from "./StickyPostAction";

describe("StickyPostAction", () => {
  it("renders nothing until the main action has left the screen", () => {
    const html = renderToStaticMarkup(
      <StickyPostAction watchId="post-main-action">
        <button>채팅하기</button>
      </StickyPostAction>,
    );
    expect(html).toBe("");
  });

  it("sits above the tab bar, below the share sheet, and only on phones", () => {
    const source = readFileSync(new URL("./StickyPostAction.tsx", import.meta.url), "utf8");
    expect(source).toContain("bottom-[calc(3.75rem+env(safe-area-inset-bottom))]");
    expect(source).toContain("z-30");
    expect(source).toContain("md:hidden");
  });

  it("the post page watches the main action it repeats", () => {
    const page = readFileSync(new URL("../../app/(main)/post/[id]/page.tsx", import.meta.url), "utf8");
    expect(page).toContain('id="post-main-action"');
    expect(page).toContain('<StickyPostAction watchId="post-main-action">');
  });
});
