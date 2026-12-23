import { getCurrentUser, requireIdentityReadyUser } from "@/lib/auth/session";
import { getMyOrganizationMemberships } from "@/lib/organization/service";
import { loadNextPostDefaults } from "@/lib/posts/nextPostDefaults";
import { PostForm } from "@/components/post/PostForm";
import { loadLastPostCampus } from "@/lib/posts/defaultCampus";
import { listCustodyInstitutions } from "@/lib/posts/custodyInstitutions";
import { postLandingPath } from "@/lib/metrics/landing";
import { photoFirstDeviceOf } from "@/lib/posts/photoFirstDevice";
import { headers } from "next/headers";
import { getTranslator } from "@/lib/i18n/server";

export default async function NewFoundPostPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  // Redirects to /login, /onboarding or (no 실명·학과 yet) /me/identity as needed.
  const params = await searchParams;
  const current = await getCurrentUser();
  const user = current ? await requireIdentityReadyUser("write", postLandingPath("/found/new", params)) : null;

  // See lost/new/page.tsx's own comment -- identical shape/reasoning.
  const myOrganizations = user ? (await getMyOrganizationMemberships(user.id)).filter((m) => m.organizationStatus === "active") : [];
  // 연속 등록: ?after=<id> from the post page's "다음 습득물 등록".
  const photoFirstDevice = photoFirstDeviceOf(await headers());
  const [defaults, custodyInstitutions] = await Promise.all([
    user ? loadNextPostDefaults("found", typeof params.after === "string" ? params.after : undefined, user.id, myOrganizations) : null,
    listCustodyInstitutions(),
  ]);
  const lastPostCampus = await loadLastPostCampus(user?.id ?? null);
  const t = await getTranslator();

  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-xl font-bold text-foreground md:text-2xl">{t("post.page.newFound")}</h1>
      <PostForm type="found" lastPostCampus={lastPostCampus} myOrganizations={myOrganizations} defaults={defaults} draftOwnerId={user?.id ?? null} custodyInstitutions={custodyInstitutions} photoFirstDevice={photoFirstDevice} />
    </div>
  );
}
