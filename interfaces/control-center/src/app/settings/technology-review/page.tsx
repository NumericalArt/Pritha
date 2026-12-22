import { headers } from "next/headers";
import { ManualTechnologyReview } from "@/components/settings/ManualTechnologyReview";

export default async function TechnologyReviewPage({ searchParams }: { searchParams: Promise<{ reportLang?: string }> }) {
  const [params, requestHeaders] = await Promise.all([searchParams, headers()]);
  const language = params.reportLang === "en" || params.reportLang === "ru" ? params.reportLang
    : /^ru\b/i.test(requestHeaders.get("accept-language") || "") ? "ru" : "en";
  return <ManualTechnologyReview language={language} />;
}
