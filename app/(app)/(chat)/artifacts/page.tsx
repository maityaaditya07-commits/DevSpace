import ArtifactsView from "@/components/chat/ArtifactsView";

// Signed-in only: sign-in lives in the browser, so this is never rendered while prerendering. Skip that check.
export const instant = false;

export const metadata = { title: "Artifacts" };

export default function Page() {
  return <ArtifactsView />;
}
