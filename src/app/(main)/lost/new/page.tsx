import { getCurrentUser, requireIdentityReadyUser } from "@/lib/auth/session";
import { getMyOrganizationMemberships } from "@/lib/organization/service";
import { loadNextPostDefaults } from "@/lib/posts/nextPostDefaults";
import { PostForm } from "@/components/post/PostForm";
import { loadLastPostCampus } from "@/lib/posts/defaultCampus";
import { postLandingPath } from "@/lib/metrics/landing";
import { getTranslator } from "@/lib/i18n/server";

export default async function NewLostPostPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  // Redirects to /login, /onboarding or (no 실명·학과 yet) /me/identity as needed.
  const params = await searchParams;
  const current = await getCurrentUser();
  const user = current ? await requireIdentityReadyUser("write", postLandingPath("/lost/new", params)) : null;

  // Phase 12-5 §13/§14: the org selector's option list always comes from a
  // fresh server-side membership query, never client state -- only ACTIVE
  // organizations are offered (posting as an INACTIVE one would just be
  // rejected server-side anyway, see validateOrganizationPosting()).
  const myOrganizations = user ? (await getMyOrganizationMemberships(user.id)).filter((m) => m.organizationStatus === "active") : [];
  // 연속 등록: ?after=<id> from the post page's "다음 등록" link -- see
  // posts/nextPostDefaults.ts.
  const defaults = user ? await loadNextPostDefaults("lost", typeof params.after === "string" ? params.after : undefined, user.id, myOrganizations) : null;
  const lastPostCampus = await loadLastPostCampus(user?.id ?? null);
  const t = await getTranslator();

  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-xl font-bold text-foreground md:text-2xl">{t("post.page.newLost")}</h1>
      <PostForm type="lost" lastPostCampus={lastPostCampus} myOrganizations={myOrganizations} defaults={defaults} draftOwnerId={user?.id ?? null} />
    </div>
  );
}
