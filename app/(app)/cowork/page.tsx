import CoworkApp from "@/components/cowork/CoworkApp";

// Signed-in only: sign-in lives in the browser, so this is never rendered while prerendering. Skip that check.
export const instant = false;

export const metadata = { title: "Cowork" };

export default function Page() {
  return <CoworkApp />;
}
