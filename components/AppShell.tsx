"use client";
import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./Icons";
import { Brand } from "./Logo";
import Popover from "./Popover";
import type { SettingsTab } from "./SettingsModal";
import UserAvatar from "./UserAvatar";
import { signOut, useUser } from "@/lib/auth";
import { setStored, useStored } from "@/lib/store";
import { setOutcomeSink, setUsageSink } from "@/lib/stream";
import { reportModel } from "@/lib/availability";
import { recordUsage } from "@/lib/usage";
import { useTheme } from "@/lib/theme";

// Settings is large and rarely open, so its code loads on first use.
const SettingsModal = dynamic(() => import("./SettingsModal"), { ssr: false });

type ShellApi = { slot: HTMLElement | null; topSlot: HTMLElement | null; closeMenu: () => void; openSettings: (tab?: SettingsTab) => void; setBare: (on: boolean) => void };
const Shell = createContext<ShellApi>({ slot: null, topSlot: null, closeMenu: () => {}, openSettings: () => {}, setBare: () => {} });

/** Full-width layout while mounted (the IDE): the history sidebar is hidden and the top bar is slimmer. */
export function useBareLayout(on: boolean) {
  const { setBare } = useShell();
  useEffect(() => {
    setBare(on);
    return () => setBare(false);
  }, [on, setBare]);
}
export const useShell = () => useContext(Shell);

/** Renders children inside the sidebar, so every page owns its own sidebar content. */
export function SidebarSlot({ children }: { children: React.ReactNode }) {
  const { slot } = useShell();
  return slot ? createPortal(children, slot) : null;
}

/** Renders children at the right end of the top bar. */
export function TopbarRight({ children }: { children: React.ReactNode }) {
  const { topSlot } = useShell();
  return topSlot ? createPortal(children, topSlot) : null;
}

const MODES = [
  { label: "Chat", href: "/chat", match: ["/chat", "/projects", "/artifacts"] },
  { label: "Cowork", href: "/cowork", match: ["/cowork"] },
  { label: "Code", href: "/code", match: ["/code"] },
];

export default function AppShell({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const user = useUser();
  const { theme, setTheme } = useTheme();
  const collapsed = useStored("sidebar_collapsed") === "1";
  const [open, setOpen] = useState(false);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [topSlot, setTopSlot] = useState<HTMLElement | null>(null);
  const [settings, setSettings] = useState<SettingsTab | null>(null);
  const [bare, setBare] = useState(false);
  const narrow = collapsed && !bare; // the IDE opens the sidebar as a full-width overlay instead
  const leaving = useRef(false);

  useEffect(() => {
    if (user === null && !leaving.current) router.replace("/login");
  }, [user, router]);
  // Every model call in every mode reports here: provider token counts, or "not reported".
  useEffect(() => {
    setUsageSink((model, usage) => recordUsage(model, usage));
    setOutcomeSink((model, ok, reason) => reportModel(model, ok ? { state: "ok" } : { state: "down", reason }));
  }, []);

  function logout(to = "/") {
    leaving.current = true;
    signOut();
    router.replace(to);
  }

  if (!user) return null; // loading, or redirecting to /login
  const closeMenu = () => setOpen(false);
  const menuItem = "flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-[15px] transition-colors hover:bg-surface";

  return (
    <Shell.Provider value={{ slot, topSlot, closeMenu, openSettings: (tab = "account") => setSettings(tab), setBare }}>
      <div className="flex h-dvh">
        {open && <div className={`fade-in fixed inset-0 z-30 bg-black/60 ${bare ? "" : "md:hidden"}`} onClick={closeMenu} aria-hidden />}
        <aside
          className={`fixed inset-y-0 left-0 z-40 flex w-72 flex-col gap-3 border-r border-line bg-side p-3 transition-[transform,width] duration-300 ${bare ? "" : `md:static md:translate-x-0 ${collapsed ? "md:w-14 md:items-center md:px-2" : "md:w-[260px]"}`} ${open ? "translate-x-0" : "-translate-x-full"}`}
        >
          <div className={`flex items-center ${narrow ? "md:flex-col md:gap-3" : "justify-between"} px-1 pt-1`}>
            <Link href="/chat" aria-label="Home" onClick={closeMenu}>
              <Brand size={24} text={!narrow} />
            </Link>
            <button
              onClick={() => setStored("sidebar_collapsed", collapsed ? "0" : "1")}
              aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              className="hidden size-8 place-items-center rounded-lg text-muted transition-colors hover:bg-surface hover:text-fg md:grid"
            >
              <Icon name="sidebar" className="size-[18px]" />
            </button>
          </div>

          <div ref={setSlot} className={`flex min-h-0 w-full flex-1 flex-col gap-3 ${narrow ? "md:hidden" : ""}`} />
          {narrow && <div className="hidden flex-1 md:block" />}

          <Popover
            up
            className="w-64"
            trigger={({ toggle }) => (
              <button onClick={toggle} aria-label="Account menu" className={`flex w-full items-center gap-3 rounded-xl p-2 text-left transition-colors hover:bg-surface ${narrow ? "md:justify-center" : ""}`}>
                <UserAvatar user={user} size={32} />
                <span className={`min-w-0 flex-1 ${narrow ? "md:hidden" : ""}`}>
                  <span className="block truncate text-[15px] font-medium">{user.name}</span>
                  <span className="block truncate text-xs text-faint">{user.email}</span>
                </span>
              </button>
            )}
          >
            {(close) => (
              <>
                <button className={menuItem} onClick={() => { close(); setSettings("account"); closeMenu(); }}>
                  <Icon name="sliders" className="size-[18px]" /> Settings
                </button>
                <button className={menuItem} onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>
                  <Icon name={theme === "dark" ? "sun" : "moon"} className="size-[18px]" /> {theme === "dark" ? "Light theme" : "Dark theme"}
                </button>
                <button className={menuItem} onClick={() => logout("/login")}>
                  <Icon name="user" className="size-[18px]" /> Switch account
                </button>
                <button className={menuItem} onClick={() => logout()}>
                  <Icon name="logout" className="size-[18px]" /> Sign out
                </button>
              </>
            )}
          </Popover>
        </aside>

        <main className="flex min-w-0 flex-1 flex-col">
          {/* Three columns, so the mode switch stays centered and can never sit on top of the buttons beside it. */}
          <div className={`grid shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-2 px-2 sm:px-3 ${bare ? "h-11 border-b border-line" : "h-14"}`}>
            <div className="flex min-w-0 justify-start">
              <button onClick={() => setOpen(true)} aria-label="Open menu" className={`grid size-9 shrink-0 place-items-center rounded-lg border border-line ${bare ? "md:grid md:size-8 md:border-0 md:text-muted md:hover:text-fg" : "md:hidden"}`} title="Chat history and account">
                <Icon name="list" className="size-[18px]" />
              </button>
            </div>
            <ModeSwitch pathname={pathname} onNavigate={closeMenu} />
            <div ref={setTopSlot} className="flex min-w-0 items-center justify-end gap-0.5 sm:gap-1" />
          </div>
          {children}
        </main>
      </div>
      {settings && <SettingsModal initial={settings} onClose={() => setSettings(null)} />}
    </Shell.Provider>
  );
}

/** Chat · Cowork · Code, with a pill that glides to the selected mode. */
function ModeSwitch({ pathname, onNavigate }: { pathname: string; onNavigate: () => void }) {
  const nav = useRef<HTMLElement>(null);
  const [pill, setPill] = useState<{ left: number; width: number } | null>(null);
  const current = MODES.findIndex(({ match }) => match.some((m) => pathname.startsWith(m)));
  useLayoutEffect(() => {
    const el = nav.current;
    if (!el) return;
    const measure = () => {
      const link = el.querySelectorAll<HTMLElement>("a")[current];
      setPill(link ? { left: link.offsetLeft, width: link.offsetWidth } : null);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [current]);
  return (
    <nav ref={nav} aria-label="Mode" className="relative flex rounded-full border border-line bg-bg p-1">
      <span aria-hidden className="mode-pill absolute inset-y-1 rounded-full bg-surface-2" style={pill ? { left: pill.left, width: pill.width } : { opacity: 0 }} />
      {MODES.map(({ label, href }, i) => {
        const active = i === current;
        return (
          <Link
            key={href}
            href={href}
            onClick={onNavigate}
            aria-current={active ? "page" : undefined}
            className={`relative rounded-full px-2.5 py-1.5 text-sm font-medium transition-colors min-[400px]:px-4 sm:px-5 sm:text-[15px] ${active ? "text-fg" : "text-muted hover:text-fg"}`}
          >
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
