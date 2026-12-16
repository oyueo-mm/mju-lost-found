import { describe, expect, it } from "vitest";

import { activeUntilForPeriod, isKeywordAlertExpired, kstToday } from "./config";

// 2026-12-16 15:30 UTC = 2026-12-17 00:30 KST: the KST day already rolled over.
const NOW = new Date("2026-12-16T15:30:00Z");

describe("keyword alert period (M-3)", () => {
  it("uses the KST calendar day", () => {
    expect(kstToday(NOW)).toBe("2026-12-17");
  });

  it("maps each period to an inclusive KST end date, none to null and keep to unchanged", () => {
    expect(activeUntilForPeriod("1w", NOW)).toBe("2026-12-24");
    expect(activeUntilForPeriod("2w", NOW)).toBe("2026-12-31");
    expect(activeUntilForPeriod("1m", NOW)).toBe("2027-01-16");
    expect(activeUntilForPeriod("none", NOW)).toBeNull();
    expect(activeUntilForPeriod("keep", NOW)).toBeUndefined();
  });

  it("still notifies on the end day and stops the day after", () => {
    expect(isKeywordAlertExpired(null, NOW)).toBe(false);
    expect(isKeywordAlertExpired("2026-12-17", NOW)).toBe(false);
    expect(isKeywordAlertExpired("2026-12-16", NOW)).toBe(true);
  });
});
