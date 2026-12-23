import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { en } from "./en";
import { fr } from "./fr";
import { ja } from "./ja";
import { ko } from "./ko";
import { mn } from "./mn";
import { vi } from "./vi";
import { zh } from "./zh";

describe("locale dictionary parity", () => {
  it("exposes every Korean dictionary key in all supported locales", () => {
    const keySet = Object.keys(ko).sort();
    expect(keySet).toHaveLength(1244); // four chat placeholders and one dated privacy-notice summary; before that, 2026-12-23 added three client image-upload messages; before that, 2026-12-23 removed the six N-2 quick-detail and three department-campus messages listed below.one return-rating open-button message, six share-arrival and returned-count messages, 24 stage-5 feedback messages (3 recommendation "not it", 11 return confirm/rating/consent, 9 thank-note collection, 1 footer link), one found-post description hint (minus the two found-post notices it replaced), one N-3 building hint, six N-2 quick-detail messages, five Everytime-arrival tip messages, one search-suggestion label, four zero-result-relax messages, three deferred-auth, seven post-share, three department-campus, six zero-result, one keyword-alert synonym hint, nine keyword-alert period, nine return-route, two Everytime-original-link, one find-guide, eight photo-mask and two quick-registration messages, in every locale.

    for (const dictionary of [en, zh, vi, mn, ja, fr]) {
      expect(Object.keys(dictionary).sort()).toEqual(keySet);
    }
  });

  it("keeps Japanese and French independent from the English dictionary", () => {
    for (const locale of ["ja", "fr"] as const) {
      const source = readFileSync(new URL(`./${locale}.ts`, import.meta.url), "utf8");
      expect(source).not.toMatch(/\.\.\.en\b/);
      expect(source).not.toMatch(/from\s+["']\.\/en["']/);
    }
  });

  it("only shares language-neutral or identical French terms with English", () => {
    const identicalKeys = (dictionary: Partial<Record<keyof typeof en, string>>) =>
      (Object.keys(en) as Array<keyof typeof en>)
        .filter((key) => {
          const englishValue = en[key];
          return typeof englishValue === "string" && dictionary[key] === englishValue && /[A-Za-z가-힣]/.test(englishValue);
        })
        .sort();

    // Brand names (AirPods, Galaxy Buds, LG, ...) stay as-is in every locale.
    expect(identicalKeys(ja)).toEqual([
      "auth.login.title",
      "brand.name",
      "brand.shortName",
      "home.popular.airpods",
      "home.popular.buds",
      "landing.searchHeadline",
      "taxonomy.subcategory.earphones.airpods",
      "taxonomy.subcategory.earphones.buds",
      "taxonomy.subcategory.phone.lg",
    ]);
    expect(identicalKeys(fr)).toEqual([
      "auth.login.title",
      "brand.name",
      "brand.shortName",
      "chatThread.photo",
      "feedback.type",
      "footer.link.notifications",
      "footer.section.service",
      "form.campus",
      "form.description",
      "form.photos",
      "home.popular.airpods",
      "home.popular.buds",
      "landing.feature.recommend.title",
      "landing.searchHeadline",
      "me.notifications",
      "nav.mobile.admin",
      "nav.mobile.chat",
      "nav.notifications",
      "notification.title",
      "organization.description",
      "organization.hub.active",
      "organization.inactive",
      "recommend.title",
      "report.reason.spam",
      "search.filter.campus",
      "taxonomy.subcategory.earphones.airpods",
      "taxonomy.subcategory.earphones.buds",
      "taxonomy.subcategory.phone.apple",
      "taxonomy.subcategory.phone.lg",
      "taxonomy.subcategory.phone.samsung",
      "taxonomy.subcategory.phone.xiaomi",
      "theme.accent.rose",
    ]);
  });

  it("uses concise French labels in the mobile navigation", () => {
    expect([
      fr["nav.mobile.home"],
      fr["nav.mobile.lost"],
      fr["nav.mobile.found"],
      fr["nav.mobile.chat"],
      fr["nav.mobile.me"],
      fr["nav.mobile.admin"],
    ]).toEqual(["Accueil", "Perdus", "Trouvés", "Chat", "Profil", "Admin"]);
  });
});
