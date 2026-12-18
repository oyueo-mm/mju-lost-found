import { StatusScreen } from "@/components/layout/StatusScreen";
import { LinkButton } from "@/components/ui/Button";

// /profile/[publicId] for a profile that doesn't exist (page.tsx calls
// notFound() when getPublicProfile finds no user).
export default function ProfileNotFound() {
  return (
    <StatusScreen
      title="존재하지 않는 프로필이에요"
      description="계정이 삭제되었거나, 주소가 잘못되었을 수 있어요."
      actions={
        <>
          <LinkButton href="/">홈으로</LinkButton>
          <LinkButton href="/lost" variant="secondary">
            분실물 게시판
          </LinkButton>
          <LinkButton href="/found" variant="secondary">
            습득물 게시판
          </LinkButton>
        </>
      }
    />
  );
}
