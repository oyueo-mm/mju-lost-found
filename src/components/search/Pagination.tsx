"use client";

import Link from "next/link";
import { useContext, type MouseEvent } from "react";
import { SearchNavigationContext } from "./SearchNavigationContext";

import { useI18n } from "@/lib/i18n/client";

import { getPaginationItems } from "./paginationItems";

type PaginationProps = {
  basePath: string;
  currentSearchParams: Record<string, string | undefined>;
  page: number;
  totalPages: number;
};

// Shared by server-rendered keyword results and browser-loaded semantic
// results. Page links continue to preserve the URL's filters.
export function Pagination({ basePath, currentSearchParams, page, totalPages }: PaginationProps) {
  const { t } = useI18n();
  const local = useContext(SearchNavigationContext);
  function navigate(event: MouseEvent<HTMLAnchorElement>) {
    if (!local || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    local.push(event.currentTarget.href);
  }
  if (totalPages <= 1) return null;

  function hrefFor(targetPage: number): string {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(currentSearchParams)) {
      // An empty `status` is the boards' "상태 전체" and must survive paging.
      if (value || (key === "status" && value === "")) params.set(key, value ?? "");
    }
    params.set("page", String(targetPage));
    return `${basePath}?${params.toString()}`;
  }

  // First/last page always shown, the current page's neighbors around it,
  // and "…" for the gaps (see getPaginationItems). Two variants of the same
  // list: ±2 neighbors from `sm` up, ±1 on narrow screens -- only one is
  // ever displayed (the other is display:none, so screen readers skip it
  // too). `itemPx`/`ellipsisPx` let the narrow-screen list use tighter
  // padding so the whole row (prev, numbers, next) fits a ~320px screen;
  // the desktop list keeps its original spacing.
  function pageList(siblings: number, className: string, itemPx: string, ellipsisPx: string) {
    return (
      <div className={className}>
        {getPaginationItems(page, totalPages, siblings).map((item) =>
          typeof item !== "number" ? (
            <span key={item} aria-hidden="true" className={`${ellipsisPx} py-1.5 text-muted-foreground`}>
              …
            </span>
          ) : item === page ? (
            <span
              key={item}
              aria-current="page"
              className={`rounded-lg bg-primary ${itemPx} py-1.5 font-medium text-primary-foreground`}
            >
              {item}
            </span>
          ) : (
            <Link key={item} href={hrefFor(item)} prefetch={false} onClick={navigate} className={`rounded-lg ${itemPx} py-1.5 text-foreground hover:bg-muted`}>
              {item}
            </Link>
          ),
        )}
      </div>
    );
  }

  return (
    <nav className="flex items-center justify-center gap-1 text-sm sm:gap-2">
      {page > 1 ? (
        <Link href={hrefFor(page - 1)} prefetch={false} onClick={navigate} className="whitespace-nowrap rounded-lg px-2 py-1.5 text-foreground hover:bg-muted sm:px-3">
          {t("search.pagination.prev")}
        </Link>
      ) : (
        <span className="whitespace-nowrap px-2 py-1.5 text-muted-foreground/50 sm:px-3">{t("search.pagination.prev")}</span>
      )}

      {pageList(2, "hidden items-center gap-1 sm:flex", "px-3", "px-1.5")}
      {pageList(1, "flex items-center gap-0.5 sm:hidden", "px-2", "px-0.5")}

      {page < totalPages ? (
        <Link href={hrefFor(page + 1)} prefetch={false} onClick={navigate} className="whitespace-nowrap rounded-lg px-2 py-1.5 text-foreground hover:bg-muted sm:px-3">
          {t("search.pagination.next")}
        </Link>
      ) : (
        <span className="whitespace-nowrap px-2 py-1.5 text-muted-foreground/50 sm:px-3">{t("search.pagination.next")}</span>
      )}
    </nav>
  );
}
