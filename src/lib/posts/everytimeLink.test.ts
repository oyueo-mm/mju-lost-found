import { describe, expect, it } from "vitest";

import { everytimePostUrl, splitEverytimeLink } from "./everytimeLink";

// userinfo 위장 URL을 만드는 문자(소스에 이메일 모양이 직접 나오지 않게 상수로 둔다)
const AT = String.fromCharCode(64);

describe("everytimePostUrl", () => {
  it.each([
    ["https://everytime.kr/370450/v/335588999", "https://everytime.kr/370450/v/335588999"],
    ["https://www.everytime.kr/370450/v/1", "https://everytime.kr/370450/v/1"],
    ["https://everytime.kr/@mju/v/123/", "https://everytime.kr/@mju/v/123"],
    ["HTTPS://EveryTime.KR/370450/v/9", "https://everytime.kr/370450/v/9"],
    ["https://everytime.kr/370450/v/9?utm_source=x&a=1#c1", "https://everytime.kr/370450/v/9"],
  ])("허용: %s", (input, expected) => {
    expect(everytimePostUrl(input)).toBe(expected);
  });

  it.each([
    "http://everytime.kr/370450/v/1",
    "https://everytime.kr.evil.com/370450/v/1",
    "https://evil.com/everytime.kr/370450/v/1",
    "https://m.everytime.kr/370450/v/1",
    "https://api.everytime.kr/370450/v/1",
    "https://evil-everytime.kr/370450/v/1",
    `https://everytime.kr${AT}evil.com/370450/v/1`,
    `https://user:pw${AT}everytime.kr/370450/v/1`,
    "https://everytime.kr:8443/370450/v/1",
    `https://everytime.kr\\${AT}evil.com/370450/v/1`,
    "https://everytime.kr/370450/v/1%2f..%2f",
    "https://everytimе.kr/370450/v/1",
    "https://everytime.kr/",
    "https://everytime.kr/370450",
    "https://everytime.kr/370450/v/abc",
    "https://everytime.kr/370450/v/1/extra",
    "https://everytime.kr/370450/v/1.evil.com",
    "https://everytime.kr/login?next=https://evil.com",
    "javascript:alert(1)//https://everytime.kr/370450/v/1",
    "https://everytime.kr/370450/v/1?x=<script>",
    "https://everytime.kr/370450/v/1234567890123",
  ])("거부: %s", (input) => {
    expect(everytimePostUrl(input)).toBeNull();
  });
});

describe("splitEverytimeLink", () => {
  it("URL이 없으면 본문을 그대로 돌려준다", () => {
    const d = "검은 지갑을 잃어버렸어요.\n\n\n연락 주세요";
    expect(splitEverytimeLink(d)).toEqual({ url: null, text: d });
  });

  it("본문에서 URL을 빼고 줄바꿈을 정리한다", () => {
    const r = splitEverytimeLink("에브리타임에도 올렸어요.\nhttps://everytime.kr/370450/v/123\n\n\n\n연락 주세요");
    expect(r.url).toBe("https://everytime.kr/370450/v/123");
    expect(r.text).toBe("에브리타임에도 올렸어요.\n\n연락 주세요");
  });

  it("URL만 있던 줄은 빈 줄을 남기지 않고 사라진다", () => {
    const r = splitEverytimeLink("앞 문장\nhttps://everytime.kr/370450/v/123\n뒤 문장");
    expect(r.text).toBe("앞 문장\n뒤 문장");
  });

  it("URL 뒤 문장부호는 본문에 남기고 URL에서는 뺀다", () => {
    const r = splitEverytimeLink("원본: (https://everytime.kr/370450/v/5).");
    expect(r.url).toBe("https://everytime.kr/370450/v/5");
    expect(r.text).toBe("원본: ().");
  });

  it("URL만 있는 본문은 빈 문자열이 된다", () => {
    expect(splitEverytimeLink("https://everytime.kr/370450/v/5")).toEqual({
      url: "https://everytime.kr/370450/v/5",
      text: "",
    });
  });

  it("다른 외부 URL과 위장 도메인은 본문에 그대로 둔다", () => {
    for (const d of [
      "https://evil.com/x",
      "http://everytime.kr/370450/v/1",
      "https://everytime.kr.evil.com/370450/v/1",
      `https://everytime.kr${AT}evil.com/370450/v/1`,
    ]) {
      expect(splitEverytimeLink(d)).toEqual({ url: null, text: d });
    }
  });

  it("유효한 URL이 여러 개면 첫 번째만 버튼으로 옮기고 나머지는 본문에 그대로 남긴다", () => {
    const r = splitEverytimeLink("a https://everytime.kr/1/v/1 b https://everytime.kr/2/v/2 https://evil.com/z");
    expect(r.url).toBe("https://everytime.kr/1/v/1");
    expect(r.text).toBe("a  b https://everytime.kr/2/v/2 https://evil.com/z");
  });

  it("같은 URL이 두 번 나와도 버튼이 된 첫 번째만 빠진다", () => {
    const r = splitEverytimeLink("https://everytime.kr/1/v/1\n본문\nhttps://everytime.kr/1/v/1");
    expect(r.url).toBe("https://everytime.kr/1/v/1");
    expect(r.text).toBe("본문\nhttps://everytime.kr/1/v/1");
  });

  it("유효한 URL과 위장 URL이 섞이면 위장 URL은 남기고 유효한 것만 버튼이 된다", () => {
    const fake = `https://everytime.kr${AT}evil.com/1/v/1`;
    const r = splitEverytimeLink(`${fake} https://everytime.kr/1/v/2`);
    expect(r.url).toBe("https://everytime.kr/1/v/2");
    expect(r.text).toContain(fake);
  });

  it("원문 문자열은 변경하지 않는다(순수 함수)", () => {
    const d = "x https://everytime.kr/1/v/1";
    splitEverytimeLink(d);
    expect(d).toBe("x https://everytime.kr/1/v/1");
  });
});
