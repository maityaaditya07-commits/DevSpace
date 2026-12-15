import type { User } from "@/lib/auth";
import { firstName } from "@/lib/ui";

export default function UserAvatar({ user, size = 32 }: { user: Pick<User, "name" | "avatar">; size?: number }) {
  if (user.avatar) {
    // eslint-disable-next-line @next/next/no-img-element -- user-uploaded data URL
    return <img src={user.avatar} alt="" width={size} height={size} className="shrink-0 rounded-full object-cover" style={{ width: size, height: size }} />;
  }
  return (
    <span className="grid shrink-0 place-items-center rounded-full bg-nv font-semibold uppercase text-black" style={{ width: size, height: size, fontSize: size * 0.42 }}>
      {firstName(user.name)[0] ?? "?"}
    </span>
  );
}
