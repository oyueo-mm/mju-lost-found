"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";

import {
  BellIcon,
  BoxIcon,
  ChartIcon,
  ChatBubbleIcon,
  ChevronDownIcon,
  HandboxIcon,
  InfoIcon,
  LogoutIcon,
  PlusIcon,
  SearchIcon,
  ShieldIcon,
  UserIcon,
} from "@/components/icons";
import { useI18n } from "@/lib/i18n/client";
import { DESKTOP_PROFILE_NAV_ITEM, isNavActive, type NavChild, type NavIconName, type NavItem } from "./NavLinks";

type ServerAction = (formData: FormData) => void | Promise<void>;

type DesktopNavDropdownProps = {
  item: NavItem;
  active: boolean;
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  onSignOut?: ServerAction;
  triggerContent?: ReactNode;
  compact?: boolean;
};

const ICONS: Record<NavIconName, typeof BoxIcon> = {
  box: BoxIcon,
  handbox: HandboxIcon,
  plus: PlusIcon,
  search: SearchIcon,
  chat: ChatBubbleIcon,
  user: UserIcon,
  bell: BellIcon,
  chatBubble: ChatBubbleIcon,
  logout: LogoutIcon,
  shield: ShieldIcon,
  info: InfoIcon,
  chart: ChartIcon,
};

const DROPDOWN_OPEN_EVENT = "mju-desktop-nav-dropdown-open";

export function DesktopNavDropdown({ item, active, open, onOpen, onClose, onSignOut, triggerContent, compact = false }: DesktopNavDropdownProps) {
  const { t } = useI18n();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLAnchorElement>(null);
  const firstLinkRef = useRef<HTMLElement>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const menuId = `desktop-nav-${item.key}`;

  useEffect(() => {
    function closeWhenAnotherOpens(event: Event) {
      if ((event as CustomEvent<string>).detail !== item.key) onClose();
    }

    function closeOnOutsidePointer(event: PointerEvent) {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) onClose();
    }

    document.addEventListener("pointerdown", closeOnOutsidePointer);
    document.addEventListener(DROPDOWN_OPEN_EVENT, closeWhenAnotherOpens);
    return () => {
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
      document.removeEventListener("pointerdown", closeOnOutsidePointer);
      document.removeEventListener(DROPDOWN_OPEN_EVENT, closeWhenAnotherOpens);
    };
  }, [item.key, onClose]);

  function openMenu() {
    if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    closeTimerRef.current = null;
    window.dispatchEvent(new CustomEvent(DROPDOWN_OPEN_EVENT, { detail: item.key }));
    onOpen();
  }

  function scheduleClose() {
    if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    closeTimerRef.current = setTimeout(() => {
      onClose();
      closeTimerRef.current = null;
    }, 200);
  }

  function closeAndFocusTrigger() {
    if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    onClose();
    triggerRef.current?.focus();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      closeAndFocusTrigger();
      return;
    }

    if (event.key === "ArrowDown" && event.target === triggerRef.current) {
      event.preventDefault();
      openMenu();
      requestAnimationFrame(() => firstLinkRef.current?.focus());
    }
  }

  return (
    <div
      ref={rootRef}
      className="relative shrink-0"
      onMouseEnter={openMenu}
      onMouseLeave={scheduleClose}
      onFocusCapture={openMenu}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) scheduleClose();
      }}
      onKeyDown={handleKeyDown}
    >
      <Link
        ref={triggerRef}
        href={item.href}
        prefetch={false}
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={menuId}
        aria-current={active ? "page" : undefined}
        // 모바일 프로필 UX Phase: this component only ever opens on
        // onMouseEnter/onFocusCapture -- neither fires from a tap on a
        // touchscreen, so before this handler a mobile visitor tapping the
        // (only, on mobile) instance of this trigger -- Header's profile
        // icon -- would just navigate straight to item.href, with no way
        // to ever reach the dropdown's other five items. A first tap
        // (menu not yet open) now opens the menu instead of navigating; a
        // second tap on the trigger, or any tap on a menu item, navigates
        // normally. Desktop mouse users see no change at all: hovering
        // already opens the menu (onMouseEnter) before a click ever
        // reaches this handler, so `open` is already true and the click
        // falls through to the Link's normal navigation, exactly as
        // before.
        onClick={(event) => {
          if (!open) {
            event.preventDefault();
            openMenu();
          }
        }}
        // Header 정렬 Phase: DesktopNav.tsx의 동일한 항목 className과 같은
        // 이유로 xl/2xl 확대를 제거했다 -- Header 콘텐츠 폭이 Footer와 같은
        // 고정 max-w-4xl이 된 이상, 화면이 넓어져도 쓸 수 있는 예산은 늘지
        // 않는다.
        className={`inline-flex h-10 items-center gap-1 rounded-full font-medium whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${compact ? "px-2 text-xs" : "px-4 text-sm"} ${
          active ? "bg-primary-muted text-primary" : "text-muted-foreground hover:text-foreground"
        }`}
      >
        {triggerContent ?? t(item.labelKey)}
        <ChevronDownIcon className={`size-3.5 transition-transform ${open ? "rotate-180" : ""}`} />
      </Link>

      {item.children && (
        <div
          id={menuId}
          role="group"
          aria-label={t(item.labelKey)}
          aria-hidden={!open}
          className={`absolute top-full z-50 min-w-52 pt-1.5 transition-[opacity,transform,visibility] duration-150 ease-out motion-reduce:transition-none ${
            item.menuAlign === "end" ? "right-0" : "left-0"
          } ${
            open
              ? "visible translate-y-0 opacity-100 pointer-events-auto"
              : "invisible translate-y-1 opacity-0 pointer-events-none"
          }`}
        >
          <div className="overflow-hidden rounded-card border border-border bg-card p-1 shadow-lg">
            {item.children.map((child, index) => (
              <NavChildEntry
                key={child.action ?? child.href}
                child={child}
                index={index}
                firstLinkRef={firstLinkRef}
                open={open}
                onClose={onClose}
                onSignOut={onSignOut}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export function DesktopProfileDropdown({
  nickname,
  active,
  onSignOut,
  compact = false,
}: {
  nickname: string;
  active: boolean;
  onSignOut: ServerAction;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const pathname = usePathname();
  const { t } = useI18n();
  const item = DESKTOP_PROFILE_NAV_ITEM;

  return (
    <DesktopNavDropdown
      item={item}
      active={active || isNavActive("me", item.href, pathname)}
      open={open}
      onOpen={() => setOpen(true)}
      onClose={() => setOpen(false)}
      onSignOut={onSignOut}
      compact={compact}
      triggerContent={
        <span className="flex min-w-0 items-center gap-2">
          <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
            <UserIcon className="size-4" />
          </span>
          {/* X-5(접근성 점검): 아이콘만 보이는 폭에서도 링크 이름이 있도록
              메뉴 이름을 화면 낭독기용으로 둔다. 이름이 보이는 폭에서도
              접근 가능한 이름이 보이는 닉네임을 포함한다(WCAG 2.5.3). */}
          <span className="sr-only">{t(item.labelKey)}</span>
          {/* Header 정렬 Phase: 모바일(640px 미만)에서는 어떤 locale이든
              사용자 이름을 표시하지 않는다 -- 이전에는 sm:inline 때문에
              640~768px 구간(아직 그리드로 전환되지 않은 모바일 레이아웃)
              에서 잠깐 이름이 보였다. */}
          <span className={`hidden truncate ${compact ? "max-w-20" : "max-w-24"} 2xl:inline`}>{nickname}</span>
        </span>
      }
    />
  );
}

function NavChildEntry({
  child,
  index,
  firstLinkRef,
  open,
  onClose,
  onSignOut,
}: {
  child: NavChild;
  index: number;
  firstLinkRef: RefObject<HTMLElement | null>;
  open: boolean;
  onClose: () => void;
  onSignOut?: ServerAction;
}) {
  const { t } = useI18n();
  const Icon = ICONS[child.icon];
  const className =
    "flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:bg-muted focus-visible:text-foreground focus-visible:outline-none";
  const content = (
    <>
      <Icon className="size-4 shrink-0" aria-hidden="true" />
      <span className="min-w-0 truncate">{t(child.labelKey)}</span>
    </>
  );

  if (child.action === "signOut") {
    if (!onSignOut) return null;
    return (
      <form action={onSignOut}>
        <button
          ref={index === 0 ? (node) => { firstLinkRef.current = node; } : undefined}
          type="submit"
          tabIndex={open ? 0 : -1}
          className={className}
          onClick={onClose}
        >
          {content}
        </button>
      </form>
    );
  }

  return (
    <Link
      ref={index === 0 ? (node) => { firstLinkRef.current = node; } : undefined}
      href={child.href ?? "#"}
      prefetch={false}
      tabIndex={open ? 0 : -1}
      aria-label={t(child.labelKey)}
      className={className}
      onClick={onClose}
    >
      {content}
    </Link>
  );
}
