import { requireReadyUser } from "@/lib/auth/session";
import { listFoundPostsByUser, listLostPostsByUser } from "@/lib/posts/service";
import { SEARCH_RESULTS_GRID_CLASS } from "@/components/search/resultsLayout";
import { PostCard } from "@/components/post/PostCard";
import { EmptyState } from "@/components/ui/EmptyState";
import { LinkButton } from "@/components/ui/Button";
import { SectionHeader } from "@/components/ui/SectionHeader";
import { getTranslator } from "@/lib/i18n/server";

// "내 게시글" (Phase 9) -- mirrors legacy pages/3_내_게시물.py's two tabs,
// as two sections instead (no client-side tab state needed for a page
// this simple, and it keeps both lists visible/linkable at once). userId
// comes only from the authenticated session (requireReadyUser(), which
// redirects to /login or /onboarding as needed) -- never from a query
// param or any client-supplied value, so there's no way to list another
// user's posts by tweaking the URL.
export default async function MyPostsPage() {
  const user = await requireReadyUser("mypost", "/posts/mine");
  const t = await getTranslator();

  let lostPosts, foundPosts;
  let loadError = false;
  try {
    [lostPosts, foundPosts] = await Promise.all([
      listLostPostsByUser(user.id),
      listFoundPostsByUser(user.id),
    ]);
  } catch (error) {
    console.error("Failed to load my posts", error);
    loadError = true;
  }

  if (loadError || !lostPosts || !foundPosts) {
    return (
      <div className="flex flex-col gap-6">
        <h1 className="text-xl font-semibold text-foreground">{t("myPosts.title")}</h1>
        <div className="rounded-card border border-destructive/30 bg-destructive-muted p-10 text-center text-sm text-destructive">
          {t("myPosts.loadError")}
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-10">
      <h1 className="text-xl font-semibold text-foreground">{t("myPosts.title")}</h1>

      <section className="flex flex-col gap-4">
        <SectionHeader title={t("myPosts.lost")} action={<LinkButton href="/lost/new" size="sm">{t("post.page.newLost")}</LinkButton>} />
        {lostPosts.length === 0 ? (
          <EmptyState title={t("myPosts.lostEmpty")} />
        ) : (
          <div className={SEARCH_RESULTS_GRID_CLASS}>
            {lostPosts.map((post) => (
              <PostCard key={post.id} post={post} variant="list" />
            ))}
          </div>
        )}
      </section>

      <section className="flex flex-col gap-4">
        <SectionHeader title={t("myPosts.found")} action={<LinkButton href="/found/new" size="sm">{t("post.page.newFound")}</LinkButton>} />
        {foundPosts.length === 0 ? (
          <EmptyState title={t("myPosts.foundEmpty")} />
        ) : (
          <div className={SEARCH_RESULTS_GRID_CLASS}>
            {foundPosts.map((post) => (
              <PostCard key={post.id} post={post} variant="list" />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
