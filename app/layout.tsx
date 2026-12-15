import type { Metadata } from "next";
import "@fontsource/barlow/400.css";
import "@fontsource/barlow/500.css";
import "@fontsource/barlow/600.css";
import "@fontsource/barlow/700.css";
import "@fontsource/newsreader/400.css";
import "@fontsource/newsreader/500.css";
import "./globals.css";
import { APP_NAME } from "@/lib/config";

export const metadata: Metadata = {
  title: `${APP_NAME}: chat, cowork and code with open models`,
  description: "A fan-made chat app, cowork agent and coding environment for NVIDIA, Gemini and local open models. Not an official NVIDIA product.",
};

// Applies a saved light theme and accent colour before first paint so there is no flash.
const THEME_SCRIPT = `try{var d=document.documentElement,t=localStorage.getItem("theme_mode");if(t==="light")d.dataset.theme="light";var a=localStorage.getItem("accent_color");if(a&&/^#[0-9a-f]{6}$/i.test(a)&&a.toLowerCase()!=="#76b900"){d.style.setProperty("--nv",a);d.style.setProperty("--nv-text",t==="light"?a:a);d.style.setProperty("--syn-kw",t==="light"?a:a)}}catch(e){}`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body className="min-h-dvh bg-bg text-fg antialiased">{children}</body>
    </html>
  );
}
