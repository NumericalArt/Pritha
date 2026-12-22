import { ScheduledTasks } from "@/components/settings/ScheduledTasks";
import { notFound } from "next/navigation";
import { agentIdSchema } from "@/lib/proactivity/schedule";

export default async function ScheduledTasksPage({ searchParams }: { searchParams: Promise<{ agent?: string | string[]; reportLang?: string }> }) {
  const { agent, reportLang } = await searchParams;
  const parsed = agentIdSchema.optional().safeParse(agent);
  if (!parsed.success) notFound();
  return <ScheduledTasks key={parsed.data} agent={parsed.data || ""} reportLanguage={reportLang === "ru" || reportLang === "en" ? reportLang : undefined} />;
}
