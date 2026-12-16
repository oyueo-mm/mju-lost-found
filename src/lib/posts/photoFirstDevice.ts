// 사진 먼저 등록 (단계 4 X-1): a found item registered from a phone or tablet
// starts from its photos (camera → photo → the rest). The device kind reuses
// the visit statistics' classifier (User-Agent + Sec-CH-UA-Mobile); nothing is
// stored. iPadOS Safari reports a desktop UA and keeps the desktop order.
import { deviceOf } from "@/lib/metrics/visits";

type HeaderReader = { get(name: string): string | null };

export function photoFirstDeviceOf(headers: HeaderReader): boolean {
  const kind = deviceOf(headers.get("user-agent"), headers.get("sec-ch-ua-mobile"));
  return kind === "mobile" || kind === "tablet";
}
