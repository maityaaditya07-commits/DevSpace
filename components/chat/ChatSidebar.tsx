"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import { SidebarSlot, useShell } from "@/components/AppShell";
import ConfirmDialog from "@/components/ConfirmDialog";
import { Icon, type IconName } from "@/components/Icons";
import { deleteChat, newChat, openChat, toggleStar, useChatActive, useChats } from "@/lib/chats";
import { groupByDate } from "@/lib/ui";

const NAV: { href: string; label: string; icon: IconName }[] = [
  { href: "/chat", label: "Chats", icon: "chat" },
  { href: "/projects", label: "Projects", icon: "briefcase" },
  { href: "/artifacts", label: "Artifacts", icon: "layers" },
];

/** Sidebar for the Chat group: new chat, navigation, search and history. */
export default function ChatSidebar() {
  const pathname = usePathname();
  const router = useRouter();
  const { closeMenu } = useShell();
  const [pendingDelete, setPendingDelete] = useState<{ id: string; title: string } | null>(null);
  const chats = useChats();
  const active = useChatActive();
  const [query, setQuery] = useState("");

  const q = query.trim().toLowerCase();
  const shown = q ? chats.filter((c) => c.title.toLowerCase().includes(q) || c.messages.some((m) => m.content.toLowerCase().includes(q))) : chats;
  const row = "flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-sm transition-colors";

  const go = (action: () => void) => {
    action();
    if (pathname !== "/chat") router.push("/chat");
    closeMenu();
  };

  return (
    <SidebarSlot>
      <button onClick={() => go(() => newChat())} className={`${row} border border-line bg-surface font-medium shadow-edge hover:bg-surface-2`}>
        <Icon name="plus" className="size-[18px] text-nv-text" /> New chat
      </button>

      <nav aria-label="Library" className="space-y-0.5">
        {NAV.map(({ href, label, icon }) => (
          <Link key={href} href={href} onClick={closeMenu} aria-current={pathname === href ? "page" : undefined} className={`${row} ${pathname === href ? "bg-surface-2 text-fg" : "text-muted hover:bg-surface hover:text-fg"}`}>
            <Icon name={icon} className="size-[18px]" /> {label}
          </Link>
        ))}
      </nav>

      <div className="relative">
        <Icon name="search" className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-faint" />
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search chats" aria-label="Search chats" className="h-9 w-full rounded-lg border border-transparent bg-surface pl-[34px] pr-3 text-sm outline-none transition-colors placeholder:text-faint focus:border-faint" />
      </div>

      <nav aria-label="Chat history" className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1">
        {shown.length === 0 && <p className="px-2.5 text-sm text-faint">{q ? "No chat matches that." : "Your chats will be listed here."}</p>}
        {groupByDate(shown).map((group) => (
          <section key={group.label} className="mb-5">
            <p className="mb-1.5 px-2.5 text-xs text-faint">{group.label}</p>
            <ul className="space-y-0.5">
              {group.items.map((c) => (
                <li key={c.id} className="group relative">
                  <button
                    onClick={() => go(() => openChat(c.id))}
                    aria-current={c.id === active}
                    className={`block w-full truncate h-9 rounded-lg pl-2.5 pr-14 text-left text-sm transition-colors hover:bg-surface ${c.id === active ? "bg-surface-2 text-fg" : "text-muted"}`}
                  >
                    {c.title}
                  </button>
                  <span className="absolute right-1 top-1/2 flex -translate-y-1/2 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
                    <button onClick={() => toggleStar(c.id)} aria-label={c.starred ? `Unstar ${c.title}` : `Star ${c.title}`} className={`grid size-7 place-items-center rounded ${c.starred ? "text-nv-text" : "text-faint hover:text-fg"}`}>
                      <Icon name="star" className="size-4" />
                    </button>
                    <button
                      onClick={() => setPendingDelete({ id: c.id, title: c.title })}
                      aria-label={`Delete chat: ${c.title}`}
                      className="grid size-7 place-items-center rounded text-faint hover:text-fg"
                    >
                      <Icon name="trash" className="size-4" />
                    </button>
                  </span>
                  {c.starred && <Icon name="star" className="pointer-events-none absolute right-3 top-1/2 size-3.5 -translate-y-1/2 text-nv-text group-hover:hidden" />}
                </li>
              ))}
            </ul>
          </section>
        ))}
      </nav>
      {pendingDelete && (
        <ConfirmDialog
          title="Delete chat?"
          message={<>Are you sure you want to delete <span className="font-medium text-fg">{pendingDelete.title}</span>? This can&apos;t be undone.</>}
          onCancel={() => setPendingDelete(null)}
          onConfirm={() => {
            deleteChat(pendingDelete.id);
            if (pendingDelete.id === active) newChat();
            setPendingDelete(null);
          }}
        />
      )}
    </SidebarSlot>
  );
}
