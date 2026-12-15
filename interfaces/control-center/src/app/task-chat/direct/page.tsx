import { notFound } from "next/navigation";
import { DirectChat } from "./DirectChat";

export default function DirectChatPage() {
  if (process.env.PRITHA_DESKTOP !== "1") notFound();
  return <DirectChat />;
}
