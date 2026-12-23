import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { CHAT_PLACEHOLDER_KEYS, chatText } from "./chatPlaceholder";
import { getDictionary } from "./messages";
import { ko } from "./messages/ko";
import { createTranslator } from "./translate";

describe("채팅 안내 문구 번역", () => {
  it("matches the Korean strings the server actually writes", () => {
    const sources = ["../chat/service.ts", "../retention/service.ts", "../auth/withdrawal.ts"]
      .map((path) => readFileSync(new URL(path, import.meta.url), "utf8"))
      .join("\n");
    for (const key of CHAT_PLACEHOLDER_KEYS) expect(sources).toContain(`"${ko[key]}"`);
  });

  it("translates only the placeholders and leaves what people wrote", () => {
    const t = createTranslator("en", getDictionary("en"));
    expect(chatText(t, "삭제된 메시지입니다.")).toBe("This message was deleted.");
    expect(chatText(t, "삭제된 메시지입니다. 라고 했어")).toBe("삭제된 메시지입니다. 라고 했어");
  });
});
