import { ExternalLinkIcon } from "@/components/icons";

// 본문에서 찾은 에브리타임 원본 글(검증된 https URL)로 가는 테두리형 보조 버튼.
// 채팅하기(주 버튼, 채움형)와 나란히 놓이고, 공간이 모자라면 줄바꿈으로 세로 배치된다.
// href는 splitEverytimeLink가 다시 만든 주소만 받는다.
export function EverytimeOriginalLink({ href, label, ariaLabel }: { href: string; label: string; ariaLabel: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={ariaLabel}
      data-everytime-original
      className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-full border border-border bg-background px-5 text-sm font-semibold text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
    >
      <span>{label}</span>
      <ExternalLinkIcon aria-hidden="true" className="size-4 shrink-0" />
    </a>
  );
}
