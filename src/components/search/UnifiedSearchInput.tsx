"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { CameraIcon, SearchIcon, XIcon } from "@/components/icons";
import { useI18n } from "@/lib/i18n/client";
import { ALLOWED_IMAGE_CONTENT_TYPES } from "@/lib/images/config";
import { imageErrorKey, validateImageFile } from "@/lib/images/client";
import { MAX_SEARCH_QUERY_LENGTH } from "@/lib/posts/schema";

export function UnifiedSearchInput({ file, onFileChange, onImageError, query, defaultQuery, onQueryChange, placeholder, disabled = false, allowImage = true }: {
  file: File | null;
  onFileChange: (file: File | null) => void;
  onImageError: (message: string) => void;
  query?: string;
  defaultQuery?: string;
  onQueryChange?: (query: string) => void;
  placeholder?: string;
  disabled?: boolean;
  allowImage?: boolean;
}) {
  const { t } = useI18n();
  const picker = useRef<HTMLInputElement>(null);
  const imageElement = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const url = file ? URL.createObjectURL(file) : null;
    if (url && imageElement.current) imageElement.current.src = url;
    return () => { if (url) URL.revokeObjectURL(url); };
  }, [file]);

  // 자동 완성 (S-3): the allowed vocabulary's representative words, matched
  // in the browser. Loaded on first focus; nothing typed leaves the page.
  const field = useRef<HTMLInputElement>(null);
  const suggester = useRef<typeof import("@/lib/search/suggestWords") | null>(null);
  const listId = useId();
  const [suggestions, setSuggestions] = useState<{ from: number; words: string[] }>({ from: 0, words: [] });
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  function refresh(text: string) {
    const next = suggester.current ? suggester.current.suggestWords(text) : { from: 0, words: [] };
    setSuggestions(next);
    setActive(-1);
    setOpen(next.words.length > 0);
  }
  function loadSuggester() {
    if (suggester.current) return;
    import("@/lib/search/suggestWords").then((module) => { suggester.current = module; });
  }
  function choose(word: string) {
    const input = field.current;
    if (!input || !suggester.current) return;
    const text = suggester.current.applySuggestion(input.value, suggestions.from, word);
    if (onQueryChange) onQueryChange(text);
    else input.value = text;
    setOpen(false);
    setActive(-1);
    input.focus();
  }
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (!open) return;
    const count = suggestions.words.length;
    if (event.key === "ArrowDown") { event.preventDefault(); setActive((active + 1) % count); }
    else if (event.key === "ArrowUp") { event.preventDefault(); setActive((active - 1 + count) % count); }
    else if (event.key === "Escape") { event.preventDefault(); setOpen(false); }
    else if (event.key === "Enter" && active >= 0) { event.preventDefault(); choose(suggestions.words[active]); }
  }
  return (
    <div className="flex min-w-0 items-center gap-2 rounded-full border border-border bg-card px-2 py-1.5 shadow-sm focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/20 sm:px-3">
      {allowImage && <>
        {file ? <div className="relative shrink-0">
          {/* eslint-disable-next-line @next/next/no-img-element -- local attachment preview */}
          <img ref={imageElement} alt={t("aiSearch.previewAlt")} className="size-9 rounded-full object-cover" />
          <button type="button" aria-label={t("aiSearch.removePhoto")} disabled={disabled} onClick={() => { onFileChange(null); if (picker.current) picker.current.value = ""; }} className="absolute -top-1 -right-1 rounded-full border border-border bg-card p-0.5 focus-visible:outline-2 focus-visible:outline-primary"><XIcon className="size-3.5" /></button>
        </div> : <button type="button" aria-label={t("aiSearch.attachPhoto")} disabled={disabled} onClick={() => picker.current?.click()} className="flex size-9 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary"><CameraIcon aria-hidden="true" className="size-5" /></button>}
        <input ref={picker} type="file" accept={ALLOWED_IMAGE_CONTENT_TYPES.join(",")} aria-label={t("aiSearch.attachPhoto")} disabled={disabled} className="sr-only" onChange={(event) => {
          const image = event.target.files?.[0] ?? null;
          const error = image ? validateImageFile(image) : null;
          if (error) { onImageError(t(imageErrorKey(error))); event.target.value = ""; return; }
          onFileChange(image);
        }} />
      </>}
      <div className="relative min-w-0 flex-1">
        <input ref={field} name="q" type="search" value={query} defaultValue={defaultQuery} role="combobox" aria-autocomplete="list" aria-expanded={open} aria-controls={listId} aria-activedescendant={open && active >= 0 ? `${listId}-${active}` : undefined} autoComplete="off" onFocus={loadSuggester} onBlur={() => setOpen(false)} onKeyDown={onKeyDown} onChange={(e) => { onQueryChange?.(e.target.value); refresh(e.target.value); }} maxLength={MAX_SEARCH_QUERY_LENGTH} aria-label={t("search.unified.placeholder")} placeholder={placeholder ?? t("search.unified.placeholder")} disabled={disabled} className="h-9 w-full min-w-0 bg-transparent text-base text-foreground placeholder:text-muted-foreground focus:outline-none [&::-webkit-search-cancel-button]:hidden" />
        {open && (
          <ul id={listId} role="listbox" aria-label={t("search.suggest.label")} className="absolute inset-x-0 top-full z-30 mt-3 overflow-hidden rounded-card border border-border bg-card py-1 shadow-lg">
            {suggestions.words.map((word, index) => (
              <li key={word} id={`${listId}-${index}`} role="option" aria-selected={index === active} onMouseDown={(e) => { e.preventDefault(); choose(word); }} className={`flex min-h-11 cursor-pointer items-center px-4 text-sm text-foreground ${index === active ? "bg-muted" : "hover:bg-muted"}`}>
                {word}
              </li>
            ))}
          </ul>
        )}
      </div>
      <button type="submit" aria-label={t("common.search")} disabled={disabled} className="flex h-9 shrink-0 items-center gap-1 rounded-full bg-primary px-3.5 text-sm font-semibold text-primary-foreground disabled:opacity-50 sm:px-5"><SearchIcon aria-hidden="true" className="size-4 sm:hidden" /><span className="hidden sm:inline">{disabled ? t("common.searching") : t("common.search")}</span></button>
    </div>
  );
}
