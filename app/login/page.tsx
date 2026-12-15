import AuthForm from "@/components/AuthForm";

export const metadata = { title: "Log in" };

export default function Page() {
  return <AuthForm mode="login" />;
}
