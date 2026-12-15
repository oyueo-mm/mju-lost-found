import type { Metadata } from "next";
import { getCurrentUser } from "@/lib/auth/session";
import { QuickActions } from "@/components/home/QuickActions";
import { CategoryShortcuts } from "@/components/home/CategoryShortcuts";
import { LandingHero } from "@/components/home/LandingHero";
import { Hero } from "@/components/home/landing/Hero";
import { LandingStats } from "@/components/home/landing/LandingStats";
import { CampusPartners } from "@/components/home/CampusPartners";
import { RecentPostsSections } from "@/components/home/RecentPostsSections";
import { getTranslator } from "@/lib/i18n/server";
import { ENGLISH_SITE_NAME, KOREAN_SITE_NAME } from "@/lib/brand";
import { PRODUCTION_HOST } from "@/lib/devstats/vercelDeployment.mjs";

export const metadata: Metadata = { alternates: { canonical: "/" } };

const siteData = JSON.stringify({
  "@context": "https://schema.org",
  "@type": "WebSite",
  name: KOREAN_SITE_NAME,
  alternateName: ENGLISH_SITE_NAME,
  description: "명지대학교 교내 분실물·습득물을 한곳에서 조회하고 등록·관리하는 서비스",
  inLanguage: "ko",
  url: `https://${PRODUCTION_HOST}/`,
}).replace(/</g, "\\u003c");

const siteSchema = <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: siteData }} />;

// Home. Public, no auth gate: the session only decides what follows the
// first screen.
//
// Both start with the same first screen, so signing in never feels like
// arriving at another service: Hero (the two-line headline, the one-line
// subtitle, the AI search with its popular searches, the blue glow, and the
// 분실물·습득물 등록 buttons -- signed out, those go through sign-in and back to
// the form; signed in, straight to the form) and the links into the two
// boards. The real registration counts (LandingStats) come after the posts.
//
// Both then show the newest lost / found posts as two slowly drifting card
// rows (RecentPostsSections) -- signed in after the category shortcuts,
// signed out before the landing story (LandingHero: features and the demos
// of posting, AI search, matching).
//
// Search only replaces the list inside Hero; everything below stays mounted.
export default async function Home() {
  const [user, t] = await Promise.all([getCurrentUser(), getTranslator()]);
  if (!user) {
    return (
      <>
        {siteSchema}
        <LandingHero />
        <CampusPartners />
      </>
    );
  }

  return (
    <div className="flex flex-col gap-6 md:gap-8">
      {siteSchema}
      <Hero />
      <QuickActions />

      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold text-foreground md:text-lg">{t("home.categories.title")}</h2>
        <CategoryShortcuts />
      </section>

      <RecentPostsSections />
      <LandingStats />
      <CampusPartners />
    </div>
  );
}
