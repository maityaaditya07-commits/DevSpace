import ChatSidebar from "@/components/chat/ChatSidebar";

// Signed-in only: sign-in lives in the browser, so this is never rendered while prerendering. Skip that check.
export const instant = false;

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <ChatSidebar />
      {children}
    </>
  );
}
