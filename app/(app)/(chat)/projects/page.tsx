import ProjectsView from "@/components/chat/ProjectsView";

// Signed-in only: sign-in lives in the browser, so this is never rendered while prerendering. Skip that check.
export const instant = false;

export const metadata = { title: "Projects" };

export default function Page() {
  return <ProjectsView />;
}
