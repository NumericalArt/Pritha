import { redirect } from "next/navigation";

export default function HomePage() {
  redirect("/task-chat/direct?connect=help");
}
