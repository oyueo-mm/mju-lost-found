import { afterEach, describe, expect, it, vi } from "vitest";

import { offerInstallAfterAlert, shouldOfferInstallAfterAlert, type BeforeInstallPromptEvent, type InstallPromptState } from "./installPrompt";

const state = (over: Partial<InstallPromptState> = {}): InstallPromptState => ({ deferredPrompt: null, isIos: false, hidden: false, mounted: true, ...over });
const fakePrompt = {} as BeforeInstallPromptEvent;

describe("키워드 알림 직후 설치 안내", () => {
  it("is offered once, only where the browser can show the install card", () => {
    expect(shouldOfferInstallAfterAlert(state({ deferredPrompt: fakePrompt }), false)).toBe(true);
    expect(shouldOfferInstallAfterAlert(state({ isIos: true }), false)).toBe(true);
    // nothing this browser can offer (e.g. desktop Firefox): stay silent
    expect(shouldOfferInstallAfterAlert(state(), false)).toBe(false);
    // installed, dismissed lately, or not read yet
    expect(shouldOfferInstallAfterAlert(state({ isIos: true, hidden: true }), false)).toBe(false);
    expect(shouldOfferInstallAfterAlert(state({ isIos: true, mounted: false }), false)).toBe(false);
    // already offered once
    expect(shouldOfferInstallAfterAlert(state({ isIos: true }), true)).toBe(false);
  });
});

describe("offerInstallAfterAlert", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("does not use up the one offer when nothing can be shown", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
    // module state has not been read from a browser (mounted=false): no offer, no flag
    expect(offerInstallAfterAlert()).toBe(false);
    expect(store.size).toBe(0);
  });
});
