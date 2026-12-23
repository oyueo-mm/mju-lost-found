import { notFound } from "next/navigation";

import { requireReadyUser } from "@/lib/auth/session";
import { getFoundPost, getLostPost } from "@/lib/posts/service";
import { postTypeSchema } from "@/lib/posts/schema";
import { postEventDateTime } from "@/lib/posts/eventDate";
import { getMyOrganizationMemberships } from "@/lib/organization/service";
import { PostForm } from "@/components/post/PostForm";
import { listCustodyInstitutions } from "@/lib/posts/custodyInstitutions";
import { getTranslator } from "@/lib/i18n/server";

export default async function EditPostPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ type?: string }>;
}) {
  const { id: idParam } = await params;
  const { type: typeParam } = await searchParams;
  const callbackUrl = typeParam ? `/post/${idParam}/edit?type=${typeParam}` : `/post/${idParam}/edit`;
  const user = await requireReadyUser("write", callbackUrl); // redirects to /login or /onboarding as needed

  const id = Number(idParam);
  const typeResult = postTypeSchema.safeParse(typeParam);
  if (!Number.isInteger(id) || !typeResult.success) notFound();
  const type = typeResult.data;

  const post = type === "lost" ? await getLostPost(id) : await getFoundPost(id);
  if (!post) notFound();

  // Posts are publicly readable anyway (this same post is visible at
  // /post/[id] to anyone), so there's no confidentiality reason to hide
  // "this isn't yours" behind a generic 404 -- a plain, honest message is
  // more useful here. The API route (PATCH /api/posts/[id]) re-checks
  // ownership itself regardless of what this page shows.
  const t = await getTranslator();
  if (post.author.id !== user.id) {
    return (
      <div className="rounded-lg border border-red-200 bg-red-50 p-6 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300">
        {t("post.page.editForbidden")}
      </div>
    );
  }

  const event = postEventDateTime(post);

  // Phase 12-7 §4: same server-fetched-membership convention as
  // lost/new, found/new page.tsx -- now also needed in edit mode, since
  // 게시 주체 is editable here too.
  const [memberships, custodyInstitutions] = await Promise.all([
    getMyOrganizationMemberships(user.id),
    type === "found" ? listCustodyInstitutions() : Promise.resolve([]),
  ]);
  const myOrganizations = memberships.filter((m) => m.organizationStatus === "active");

  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-xl font-bold text-foreground md:text-2xl">
        {t(type === "lost" ? "post.page.editLost" : "post.page.editFound")}
      </h1>
      <PostForm
        type={type}
        postId={post.id}
        myOrganizations={myOrganizations}
        custodyInstitutions={custodyInstitutions}
        initialValues={{
          title: post.title,
          description: post.description,
          category: post.category,
          categoryCode: post.categoryCode ?? null,
          subcategory: post.subcategory ?? null,
          location: post.location,
          campus: post.campus,
          // Phase P-5: null (날짜/시간 모름) stays null here -- PostForm's
          // own dateUnknown/timeUnknown state is seeded from these.
          dateValue: event.date,
          timeValue: event.time,
          // getLostPost/getFoundPost always include this (ordered by
          // displayOrder) -- defaulting to [] only satisfies the type for
          // PostDTO's other, list-producing callers, which never reach here.
          images: (post.images ?? []).map((img) => ({ id: img.id, imageUrl: img.imageUrl })),
          organizationId: post.organizationId,
          organizationName: post.organizationName,
          custody: post.type === "found" ? post.custody : null,
        }}
      />
    </div>
  );
}
