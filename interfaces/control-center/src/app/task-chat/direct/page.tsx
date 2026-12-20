import { DirectChat } from "./DirectChat";

export default async function DirectChatPage({ searchParams }: {
  searchParams: Promise<{ connect?: string; assistantProvider?: string }>;
}) {
  const { connect, assistantProvider } = await searchParams;
  return <DirectChat key={JSON.stringify([connect, assistantProvider])} desktop={process.env.PRITHA_DESKTOP === "1"}
    requested={connect} initialProvider={assistantProvider} />;
}
