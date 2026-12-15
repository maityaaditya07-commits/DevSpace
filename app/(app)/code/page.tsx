import CodeApp from "@/components/code/CodeApp";

// Signed-in only: sign-in lives in the browser, so this is never rendered while prerendering. Skip that check.
export const instant = false;

export const metadata = { title: "Code" };

export default function Page() {
  return <CodeApp />;
}
