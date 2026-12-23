import { describe, expect, it } from "vitest";

import { LOCALES } from "../config";
import { getDictionary } from "./index";

// 다국어 화면에 한국어가 섞여 나오던 버그의 회귀 시험: 외국어 사전의 값에
// 한글이 들어 있으면 그 문구는 번역되지 않은 채 화면에 그대로 나온다.
// 아래 키만 예외다: 학교 시스템의 버튼 이름, 건물 이름, 검색어 예시, 외부
// 사이트 이름처럼 한국어 그대로 보여줘야 하는 말을 인용한다.
const QUOTES_KOREAN = new Set<string>([
  "lost112.description2",
  "keywordAlert.form.keywordHint",
  "form.lost.descriptionPlaceholder",
  "accountGuide.step2.before",
  "accountGuide.step3",
]);

describe("foreign dictionaries contain no Korean text", () => {
  it.each(LOCALES.filter((locale) => locale !== "ko"))("%s", (locale) => {
    const untranslated = Object.entries(getDictionary(locale))
      .filter(([key, value]) => !QUOTES_KOREAN.has(key) && /\p{Script=Hangul}/u.test(value))
      .map(([key]) => key);
    expect(untranslated).toEqual([]);
  });
});
