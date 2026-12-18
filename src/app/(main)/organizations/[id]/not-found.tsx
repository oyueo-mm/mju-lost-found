import { StatusScreen } from "@/components/layout/StatusScreen";
import { LinkButton } from "@/components/ui/Button";

// /organizations/[id] for an organization that doesn't exist or isn't visible
// (page.tsx calls notFound() for a malformed id and for a missing record).
export default function OrganizationNotFound() {
  return (
    <StatusScreen
      title="존재하지 않는 기관이에요"
      description="기관이 삭제되었거나, 주소가 잘못되었을 수 있어요."
      actions={
        <>
          <LinkButton href="/organizations">기관 목록</LinkButton>
          <LinkButton href="/found" variant="secondary">
            습득물 게시판
          </LinkButton>
          <LinkButton href="/search" variant="secondary">
            검색하기
          </LinkButton>
        </>
      }
    />
  );
}
