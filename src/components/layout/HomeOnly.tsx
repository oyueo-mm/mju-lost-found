"use client";

import type { ReactNode } from "react";
import { usePathname } from "next/navigation";

// Footer는 홈("/")에서만 보인다. 서버에서 만든 Footer를 자식으로 받아 경로가 홈일
// 때만 그린다(다른 화면에서는 아무것도 그리지 않는다).
export function HomeOnly({ children }: { children: ReactNode }) {
  return usePathname() === "/" ? children : null;
}
