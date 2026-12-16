"use client";

import { useState } from "react";

import { BellIcon, SearchIcon, XIcon } from "@/components/icons";
import { LinkButton } from "@/components/ui/Button";

// 단계 4 E-3: 에브리타임에서 들어온 첫 화면(홈·분실물·습득물)의 안내.
// 서버가 판정해 처음부터 그려 두므로(isEverytimeArrival) 화면이 밀리지 않는다.
// 닫으면 이 화면에서만 사라지고, 아무것도 저장하지 않는다.
export type EverytimeWelcomeText = { title: string; body: string; search: string; alert: string; close: string };

export function EverytimeWelcome({ text }: { text: EverytimeWelcomeText }) {
  const [closed, setClosed] = useState(false);
  if (closed) return null;
  return (
    <section
      aria-labelledby="everytime-welcome-title"
      data-everytime-welcome
      className="flex flex-col gap-3 rounded-card border border-primary/30 bg-primary-muted px-4 py-3"
    >
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h2 id="everytime-welcome-title" className="text-sm font-semibold text-foreground">{text.title}</h2>
          <p className="mt-1 text-sm break-keep text-muted-foreground">{text.body}</p>
        </div>
        <button
          type="button"
          onClick={() => setClosed(true)}
          aria-label={text.close}
          className="-m-1 inline-flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
        >
          <XIcon className="size-4" />
        </button>
      </div>
      <div className="flex flex-wrap gap-2">
        <LinkButton href="/search" size="sm" className="min-h-11">
          <SearchIcon className="size-4" aria-hidden />
          {text.search}
        </LinkButton>
        <LinkButton href="/me/keyword-alerts" size="sm" variant="secondary" className="min-h-11">
          <BellIcon className="size-4" aria-hidden />
          {text.alert}
        </LinkButton>
      </div>
    </section>
  );
}
