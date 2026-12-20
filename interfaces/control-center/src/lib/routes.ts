import { BookOpen, Bot, MessageCircle, Code2, Globe, MessageSquareCode, Mic, Settings } from "lucide-react";

export const desktopNavItems = [
  { href: "/agents", label: "Agents", icon: Bot },
  { href: "#browser", label: "Browser", icon: Globe },
  { href: "/voice", label: "Voice", icon: Mic },
  { href: "/task-chat", label: "Task Chat", icon: MessageSquareCode },
  { href: "/settings", label: "Settings", icon: Settings },
  { href: "/task-chat/direct", label: "Connect & chat", icon: MessageCircle },
  { href: "/knowledge", label: "Knowledge", icon: BookOpen },
  { href: "/dev", label: "Dev", icon: Code2 },
] as const;

export const mobileNavItems = [
  { href: "/voice", label: "Voice", icon: Mic },
  { href: "/agents", label: "Agents", icon: Bot },
  { href: "#browser", label: "Browser", icon: Globe },
  { href: "/task-chat", label: "Task Chat", icon: MessageSquareCode },
  { href: "/settings", label: "Settings", icon: Settings },
] as const;
