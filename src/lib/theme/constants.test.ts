import { describe, expect, it, vi } from "vitest";

import { ACCENT_COLORS, DEFAULT_ACCENT, accentSchemeVars, normalizeCustomAccent, resolveStoredAccent, themeInitScript } from "./constants";

describe("theme accent preferences", () => {
  it("keeps the six requested presets in display order with Myongji blue as the default", () => {
    expect(DEFAULT_ACCENT).toBe("mjuBlue");
    expect(ACCENT_COLORS.map((accent) => [accent.value, accent.swatch])).toEqual([
      ["mjuBlue", "#006ec7"],
      ["mjuDarkBlue", "#002968"],
      ["pink", "#ff00dd"],
      ["rose", "#ff3d6e"],
      ["lavender", "#7c3aed"],
      ["green", "#059669"],
    ]);
  });

  it("normalizes HEX and RGB custom colors while rejecting invalid values", () => {
    expect(normalizeCustomAccent("#2F6Fed")).toBe("#2f6fed");
    expect(normalizeCustomAccent("rgb(47, 111, 237)")).toBe("#2f6fed");
    expect(normalizeCustomAccent("rgb(256, 111, 237)")).toBeNull();
    expect(normalizeCustomAccent("blue")).toBeNull();
  });

  it("restores a valid custom color ahead of a stale preset and safely falls back otherwise", () => {
    expect(resolveStoredAccent("mjuBlue", "#2F6Fed")).toEqual({ accent: "custom", customAccent: "#2f6fed" });
    expect(resolveStoredAccent("custom", "not-a-color")).toEqual({ accent: "mjuBlue", customAccent: null });
    expect(resolveStoredAccent("green", null)).toEqual({ accent: "green", customAccent: null });
    expect(resolveStoredAccent("blue", null)).toEqual({ accent: "mjuBlue", customAccent: null });
  });
});

describe("accent contrast adaptation", () => {
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a: string, b: string) => {
    const [x, y] = [luminance(a), luminance(b)];
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  };

  it("keeps every preset readable as text on the lightest and darkest card surfaces", () => {
    for (const color of ACCENT_COLORS) {
      const vars = accentSchemeVars(color.swatch, 4.5);
      expect(ratio(vars["--accent-l"], "#f6f8fa"), color.value).toBeGreaterThanOrEqual(4.5);
      expect(ratio(vars["--accent-d"], "#1c1f27"), color.value).toBeGreaterThanOrEqual(4.5);
      expect(ratio(vars["--accent-l"], vars["--accent-l-fg"])).toBeGreaterThanOrEqual(4.5);
      expect(ratio(vars["--accent-d"], vars["--accent-d-fg"])).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("keeps every preset readable as text on its own --primary-muted tint (X-5)", () => {
    const blend = (accent: string, surface: string) => {
      const a = [1, 3, 5].map((i) => parseInt(accent.slice(i, i + 2), 16));
      const s = [1, 3, 5].map((i) => parseInt(surface.slice(i, i + 2), 16));
      return "#" + a.map((x, i) => Math.round(x * 0.14 + s[i] * 0.86).toString(16).padStart(2, "0")).join("");
    };
    for (const color of ACCENT_COLORS) {
      const vars = accentSchemeVars(color.swatch, 4.5);
      expect(vars["--primary-muted"]).toBe(`rgba(${[1, 3, 5].map((i) => parseInt(color.swatch.slice(i, i + 2), 16)).join(", ")}, 0.14)`);
      expect(ratio(vars["--accent-l"], blend(color.swatch, "#f6f8fa")), color.value).toBeGreaterThanOrEqual(4.5);
      expect(ratio(vars["--accent-l"], blend(color.swatch, "#ffffff")), color.value).toBeGreaterThanOrEqual(4.5);
      expect(ratio(vars["--accent-d"], blend(color.swatch, "#1c1f27")), color.value).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("leaves an already readable color unchanged and applies a stricter target for high contrast", () => {
    expect(accentSchemeVars("#002968", 4.5)["--accent-l"]).toBe("#002968");
    expect(ratio(accentSchemeVars("#7c3aed", 7)["--accent-l"], "#f6f8fa")).toBeGreaterThanOrEqual(7);
  });

  it("serializes the same function into the blocking init script", () => {
    const script = themeInitScript();
    expect(script).toContain("--accent-l");
    expect(() => new Function(script)).not.toThrow();
  });

  // X-5 follow-up: the default accent used to keep the stylesheet's 4.5:1 pair
  // even with high contrast on, so 명지 블루 text stayed at 5.0:1 there.
  describe("default accent with high contrast", () => {
    const run = (stored: Record<string, string>) => {
      const props: Record<string, string> = {};
      const attrs: Record<string, string> = {};
      const root = {
        style: { setProperty: (k: string, v: string) => { props[k] = v; }, removeProperty: (k: string) => { delete props[k]; } },
        setAttribute: (k: string, v: string) => { attrs[k] = v; },
        removeAttribute: (k: string) => { delete attrs[k]; },
      };
      const storage = { getItem: (k: string) => stored[k] ?? null, setItem: (k: string, v: string) => { stored[k] = v; }, removeItem: (k: string) => { delete stored[k]; } };
      return { root, storage, props, attrs };
    };

    it("the init script adapts the default accent to 7:1 only when high contrast is on", () => {
      const on = run({ "mju-accent-color": "mjuBlue", "mju-high-contrast": "true" });
      new Function("localStorage", "document", themeInitScript())(on.storage, { documentElement: on.root });
      expect(on.attrs["data-contrast"]).toBe("high");
      expect(ratio(on.props["--accent-l"], "#f6f8fa")).toBeGreaterThanOrEqual(7);
      expect(ratio(on.props["--accent-d"], "#1c1f27")).toBeGreaterThanOrEqual(7);
      expect(on.props["--ring"]).toBeUndefined();

      const off = run({ "mju-accent-color": "mjuBlue", "mju-high-contrast": "false" });
      new Function("localStorage", "document", themeInitScript())(off.storage, { documentElement: off.root });
      expect(off.props).toEqual({});
    });

    it("applyTheme does the same for a live change, and clears it again when high contrast is turned off", async () => {
      const { applyTheme } = await import("./constants");
      const env = run({});
      vi.stubGlobal("document", { documentElement: env.root });
      vi.stubGlobal("localStorage", env.storage);
      try {
        applyTheme("light", DEFAULT_ACCENT, true);
        expect(ratio(env.props["--accent-l"], "#f6f8fa")).toBeGreaterThanOrEqual(7);
        applyTheme("light", DEFAULT_ACCENT, false);
        expect(env.props["--accent-l"]).toBeUndefined();
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });
});
