import { DirectChat } from "./DirectChat";

export default async function DirectChatPage({ searchParams }: {
  searchParams: Promise<{ connect?: string; assistantProvider?: string; manage?: string }>;
}) {
  const { connect, assistantProvider, manage } = await searchParams;
  return <DirectChat key={JSON.stringify([connect, assistantProvider, manage])} desktop={process.env.PRITHA_DESKTOP === "1"}
    requested={connect} initialProvider={assistantProvider} manageShared={manage === "assistant"} />;
}
