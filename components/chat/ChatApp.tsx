"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { useShell, TopbarRight } from "@/components/AppShell";
import CreateMenu, { loadMediaOptions, type CreateChoice } from "./CreateMenu";
import Composer from "@/components/Composer";
import { Icon } from "@/components/Icons";
import { Mark } from "@/components/Logo";
import { useUser } from "@/lib/auth";
import { saveArtifact, parseArtifacts, type Segment } from "@/lib/artifacts";
import { getChat, saveChat, titleFrom, useChatOpen, useChats, useChatsReady, useChatsSaveError, type Chat } from "@/lib/chats";
import { chatSystem } from "@/lib/context";
import { approveProposal, autoSaveProposal, readMemories, readMemoryBudget, undoAutoSave } from "@/lib/memory";
import { buildProposals, detectCandidates, parseProposals, selectMemories, stripProposals, type Proposal } from "@/lib/memory-core";
import { useProjects } from "@/lib/projects";
import { linksIn, research, researchContext, researchLevel, sourcesOf, type Research } from "@/lib/research";
import { todayLine } from "@/lib/today";
import { grantsFor } from "@/lib/tools/catalog";
import { chatToolBox } from "@/lib/tools/chat";
import { readToolGrants, useToolGrants } from "@/lib/tools/log";
import { missingConnection, useConnections, useModelChoice } from "@/lib/settings";
import { setUserString, userKey } from "@/lib/store";
import type { Model } from "@/lib/models";
import { useRouter } from "@/lib/router";
import { keysOf, redactSecrets } from "@/lib/secrets";
import { toApi, type Attachment, type ChatMsg, type Source, type Usage } from "@/lib/stream";
import { delay, greeting, uid } from "@/lib/ui";
import ArtifactPanel from "./ArtifactPanel";
import MemoryProposals, { type ProposalAction } from "./MemoryProposals";
import Message from "./Message";
import { joinChunk, RESTART } from "@/lib/restart";

const STARTERS = [
  { label: "Code", prompt: "Help me write code that " },
  { label: "Learn", prompt: "Explain, step by step: " },
  { label: "Write", prompt: "Help me write " },
  { label: "Brainstorm", prompt: "Brainstorm ideas for " },
];

type ArtifactSegment = Extract<Segment, { kind: "artifact" }>;

/** Re-keyed whenever the sidebar opens a chat or starts a new one, so each chat gets fresh local state. */
export default function ChatApp() {
  const open = useChatOpen();
  const chats = useChats();
  const ready = useChatsReady(); // a saved chat must be loaded before the screen copies it into its state
  if (!ready) return null;
  const existing = open && !open.startsWith("new:") ? chats.find((c) => c.id === open) : undefined;
  return <ChatBody key={open ?? "new"} initial={existing} />;
}

function ChatBody({ initial }: { initial?: Chat }) {
  const user = useUser();
  const { openSettings } = useShell();
  const [conn] = useConnections();
  const { model: picked, power } = useModelChoice("chat");
  // Which model answered (fallback) and the provider's token counts, for the reply being written.
  const answered = useRef<{ model?: string; usage?: Usage & { model: string; free?: boolean }; trimmed?: string }>({});
  const events = useMemo(() => ({
    onAnswered: (m: Model) => { answered.current.model = m.label; },
    // DevSpace's own providers are free tiers and Ollama runs on your machine; your own endpoints may charge.
    onUsage: (m: Model, u: Usage) => { answered.current.usage = { ...u, model: m.label, free: m.provider !== "custom" }; },
    onTrimmed: (m: Model, t: { omitted: number; shortened: boolean }) => {
      answered.current.trimmed = `To fit ${m.label}, ${[t.shortened ? "the middle of a long message or attachment" : "", t.omitted ? `${t.omitted} earlier message${t.omitted === 1 ? "" : "s"}` : ""].filter(Boolean).join(" and ")} ${t.shortened && !t.omitted ? "was" : "were"} left out. For long documents, pick a model with a larger context (shown in the model list) or split the document.`;
    },
  }), []);
  const router = useRouter("chat", power, events);
  const toolGrants = useToolGrants();
  const chatWebAllowed = grantsFor("chat", toolGrants.chat ?? null).includes("web_search");
  const route = router.route("answer");
  const model = route.primary ?? picked;
  const projects = useProjects();
  const chatSaveError = useChatsSaveError();

  const [chatId, setChatId] = useState<string | null>(initial?.id ?? null);
  const [msgs, setMsgs] = useState<ChatMsg[]>(initial?.messages ?? []);
  const [draft, setDraft] = useState("");
  const [files, setFiles] = useState<Attachment[]>([]);
  const [web, setWeb] = useState(false);
  const [creating, setCreating] = useState<CreateChoice | null>(null); // the next message creates an image, video or speech
  const [voice, setVoice] = useState("Kore");
  const [busy, setBusy] = useState(false);
  const [incognito, setIncognito] = useState(false);
  const [memoryOn, setMemoryOn] = useState(initial?.memory !== false); // per-chat switch; incognito always disables it
  const [focus, setFocus] = useState(0);
  const [openArt, setOpenArt] = useState<{ mi: number; key: string } | null>(null);
  const [projectId] = useState(() => initial?.projectId || localStorage.getItem(userKey("chat:project")) || undefined);
  const abort = useRef<AbortController | null>(null);
  const lastResearch = useRef<Research | null>(null); // what this chat last read on the web, for follow-up questions
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  const project = projects.find((p) => p.id === projectId);
  const missing = route.primary ? null : missingConnection(picked, conn);
  const empty = msgs.length === 0;
  const useMemory = memoryOn && !incognito;

  // Keep the newest text in view, unless the user has scrolled up to read.
  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTo({ top: el.scrollHeight });
  }, [msgs]);

  async function send(text: string, base: ChatMsg[], attachments: Attachment[], useWeb: boolean) {
    if (busy || missing) return;
    const id = chatId ?? uid();
    // Keys and tokens never go to the model or into history, even when pasted into a message.
    const keys = keysOf(conn);
    const clean = redactSecrets(text, keys);
    const files = attachments.map((a) => (a.text ? { ...a, text: redactSecrets(a.text, keys).text } : a));
    const removed = clean.count + attachments.reduce((n, a) => n + (a.text ? redactSecrets(a.text, keys).count : 0), 0);
    text = clean.text;
    const history: ChatMsg[] = [...base, { role: "user", content: text, attachments: files.length ? files : undefined, redacted: removed || undefined }];
    answered.current = {};
    const ctrl = (abort.current = new AbortController());
    let reply = "";
    let sources: Source[] | undefined;
    let status: string | undefined; // what the research is doing, until the answer starts
    let error: string | null = null;
    let proposals: Proposal[] | undefined;
    let frame = 0;
    let thinking = ""; // reasoning streamed by models that think first (counted, never shown or saved)
    let firstWords = 0; // when the first words of the answer arrived
    let tick: ReturnType<typeof setInterval> | undefined;
    const started = Date.now();
    const answer = (): ChatMsg => ({
      role: "assistant",
      content: stripProposals(reply),
      sources,
      memory: proposals,
      usage: answered.current.usage,
      model: answered.current.model && answered.current.model !== model.label ? answered.current.model : undefined,
      trimmed: answered.current.trimmed,
      thought: firstWords && firstWords - started > 3000 ? Math.round((firstWords - started) / 1000) : undefined,
    });
    const render = () => {
      frame = 0;
      // A reply that stopped partway keeps its text, with the reason; only one with no text at all is a failure.
      setMsgs([...history, error && !reply ? { role: "assistant", content: error, failed: true } : { ...answer(), status, stopped: error ?? undefined, thinking: thinking || Date.now() - started > 3000 ? { text: thinking.slice(-6000), seconds: Math.round((Date.now() - started) / 1000) } : undefined }]);
    };

    stick.current = true;
    setChatId(id);
    if (!incognito) setUserString("chat:active", id);
    setBusy(true);
    render();
    try {
      const port = router.port("answer");
      if (!port) throw new Error("No connected model. Check Settings.");
      tick = setInterval(() => { if (!reply) render(); }, 1000); // the waiting time keeps counting before the first words
      // Links in the message are opened, and questions about current things are looked up, also without the web
      // switch. Everything goes through the shared tool registry: granted, validated, time-limited and logged.
      const granted = grantsFor("chat", readToolGrants().chat ?? null);
      const links = granted.includes("web_read") ? linksIn(text) : [];
      let level = granted.includes("web_search") ? researchLevel(text, useWeb) : "none";
      if (level === "quick" && !useWeb && (files.length || links.length)) level = "none"; // about the file or the link
      let web = "";
      if (links.length || level !== "none") {
        const box = chatToolBox();
        const found = await research({
          question: text,
          conversation: base.slice(-4).map((m) => `${m.role === "user" ? "User" : "Assistant"}: ${m.content.slice(0, 800)}`).join("\n"),
          level,
          links,
          port,
          signal: ctrl.signal,
          today: todayLine(),
          execute: (name, input, signal) => box.execute(name, input, { signal, taskId: id }),
          onStatus: (s) => { status = s; render(); },
        });
        answered.current = {}; // the planning calls are not the answer
        lastResearch.current = found.findings.length ? found : lastResearch.current;
        sources = found.findings.length ? sourcesOf(found) : undefined;
        web = researchContext(found);
        status = found.findings.length ? `Writing the answer from ${found.findings.length} source${found.findings.length === 1 ? "" : "s"}…` : undefined;
        render();
      } else if (lastResearch.current && base.length) {
        // A follow-up: the pages read earlier in this chat are still at hand, under the same numbers.
        web = researchContext(lastResearch.current, true);
      }
      // Incognito or memory off: persistent memory is neither read nor written.
      const recent = history.slice(-3).map((m) => m.content).join("\n");
      const memories = useMemory ? selectMemories(readMemories(), { query: recent, projectId, budget: readMemoryBudget() }).memories : [];
      const system = chatSystem({ memories, useMemory, project, web, power, incognito, name: user?.name });
      const messages = [{ role: "system" as const, content: system }, ...toApi(history, model)];
      const onThinking = (t: string) => {
        thinking += t;
        if (!frame) frame = requestAnimationFrame(render);
      };
      for await (const chunk of port.stream(messages, ctrl.signal, { onThinking })) {
        if (!firstWords && chunk.trim() && chunk !== RESTART) firstWords = Date.now();
        reply = joinChunk(reply, chunk);
        if (!frame) frame = requestAnimationFrame(render);
      }
    } catch (e) {
      if (!ctrl.signal.aborted) error = (e as Error).message;
    } finally {
      clearInterval(tick);
      cancelAnimationFrame(frame);
      if (!sources && lastResearch.current && /\[\d{1,2}\]/.test(reply)) sources = sourcesOf(lastResearch.current); // a follow-up citing them
      if (useMemory && !error && reply) {
        const candidates = [
          ...parseProposals(reply).map((c) => ({ ...c, from: "assistant" as const })),
          ...detectCandidates(text).map((c) => ({ ...c, from: "detected" as const })),
        ];
        // Worth remembering: saved now (shown under the reply with Undo); personal notes still ask first.
        const found = buildProposals(candidates, readMemories(), { projectId }, uid).map((p) => {
          const done = autoSaveProposal(p, { projectId: p.kind === "project" ? projectId : undefined });
          return done ? { ...p, status: "saved" as const, ...done } : p;
        });
        proposals = found.length ? found : undefined;
      }
      render();
      setBusy(false);
      if (!incognito) {
        const saved = reply ? [...history, { ...answer(), stopped: error ?? undefined }] : history;
        saveChat({
          id,
          title: getChat(id)?.title ?? initial?.title ?? titleFrom(history.find((m) => m.role === "user")?.content ?? ""),
          messages: saved,
          updated: Date.now(),
          starred: getChat(id)?.starred ?? initial?.starred,
          projectId,
          memory: memoryOn ? undefined : false,
        });
        parseArtifacts(reply).forEach((s) => {
          if (s.kind === "artifact" && s.done) saveArtifact({ id: `${id}:${history.length}:${s.key}`, title: s.title, type: s.type, language: s.language, content: s.content, updated: Date.now() });
        });
      }
    }
  }

  /**
   * Creates an image, speech or a video from the message with a free service (no chat model needed) and keeps it
   * in the chat. Video runs as a job on the server: its queue position and progress show while it works, and Stop
   * cancels it there. A failure is shown as such, never answered by a text model or another kind of media.
   */
  async function create(text: string, base: ChatMsg[], choice: CreateChoice, image: Attachment | null = null) {
    if (busy) return;
    const id = chatId ?? uid();
    const keys = keysOf(conn);
    const clean = redactSecrets(text, keys);
    const history: ChatMsg[] = [...base, { role: "user", content: clean.text, redacted: clean.count || undefined, attachments: image ? [{ ...image, dataUrl: undefined }] : undefined }];
    const ctrl = (abort.current = new AbortController());
    const started = Date.now();
    const what = choice.kind === "video" ? (image ? "video from your picture" : "video") : choice.kind;
    let status = `Creating ${what} with ${choice.option.name}…`;
    const show = () => setMsgs([...history, { role: "assistant", content: "", status: `${status} ${Math.round((Date.now() - started) / 1000)}s` }]);
    const ticker = setInterval(show, 1000);
    stick.current = true;
    setChatId(id);
    if (!incognito) setUserString("chat:active", id);
    setBusy(true);
    show();
    let reply: ChatMsg | null = null;
    let jobId: string | null = null;
    const fail = async (res: Response) => { throw new Error((await res.text().catch(() => "")) || `Creating failed (${res.status}).`); };
    try {
      let blob: Blob;
      let madeBy: string | null = null; // the image service that made it (another one steps in when the chosen one is busy)
      if (choice.kind === "video") {
        const res = await fetch("/api/media/video", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ option: choice.option.id, prompt: clean.text, image: image?.dataUrl ?? null }), signal: ctrl.signal });
        if (!res.ok) await fail(res);
        jobId = ((await res.json()) as { id: string }).id;
        for (;;) {
          await new Promise((r) => setTimeout(r, 2500));
          if (ctrl.signal.aborted) throw new DOMException("Stopped", "AbortError");
          const s = await fetch(`/api/media/video?id=${jobId}`, { signal: ctrl.signal });
          if (!s.ok) await fail(s);
          const j = (await s.json()) as { state: string; message?: string; progress?: number; etaSeconds?: number; error?: string };
          if (j.state === "failed") throw new Error(j.error ?? "The video couldn't be made.");
          if (j.state === "cancelled") throw new DOMException("Stopped", "AbortError");
          status = `${j.message ?? "Working"}${j.progress ? ` · ${Math.round(j.progress * 100)}%` : ""}${j.etaSeconds ? ` · about ${j.etaSeconds}s to start` : ""} · ${choice.option.name} ·`;
          if (j.state === "done") break;
        }
        const file = await fetch(`/api/media/video?id=${jobId}&file=1`, { signal: ctrl.signal });
        if (!file.ok) await fail(file);
        jobId = null;
        blob = await file.blob();
      } else {
        const res = await fetch("/api/media", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ option: choice.option.id, prompt: clean.text, voice }), signal: ctrl.signal });
        if (!res.ok) await fail(res);
        madeBy = res.headers.get("x-devspace-by");
        blob = await res.blob();
      }
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result));
        r.onerror = () => reject(new Error("Could not read the result."));
        r.readAsDataURL(blob);
      });
      reply = { role: "assistant", content: "", media: { kind: choice.kind, dataUrl, prompt: clean.text, by: madeBy ? decodeURIComponent(madeBy) : choice.option.name, from: image ? "image" : undefined } };
    } catch (e) {
      if (!ctrl.signal.aborted) reply = { role: "assistant", content: (e as Error).message, failed: true };
    } finally {
      clearInterval(ticker);
      if (jobId && ctrl.signal.aborted) void fetch(`/api/media/video?id=${jobId}`, { method: "DELETE" }).catch(() => {});
      void loadMediaOptions(true); // the menu reflects limits or outages this request ran into
      const next = reply ? [...history, reply] : history;
      setMsgs(next);
      setBusy(false);
      if (!incognito) {
        saveChat({
          id,
          title: getChat(id)?.title ?? initial?.title ?? titleFrom(history.find((m) => m.role === "user")?.content ?? ""),
          messages: next.filter((m) => !m.failed),
          updated: Date.now(),
          starred: getChat(id)?.starred ?? initial?.starred,
          projectId,
          memory: memoryOn ? undefined : false,
        });
      }
    }
  }

  function submit() {
    const text = draft.trim();
    if (creating) {
      if (!text) return; // a description is needed
      // Video: an attached picture is the first frame (image-to-video). Other files aren't used for creating.
      const image = creating.kind === "video" && creating.option.capabilities.includes("image-to-video") ? (files.find((f) => f.kind === "image" && f.dataUrl) ?? null) : null;
      setDraft("");
      if (image) setFiles([]);
      void create(text, msgs, creating, image);
      return;
    }
    if ((!text && !files.length) || missing) return; // keep the draft so it can be sent once connected
    const sending = files;
    setDraft("");
    setFiles([]);
    void send(text || "Please look at the attached files.", msgs, sending, web);
  }

  /** Applies the user's decision on a suggested memory and records it on the message. Returns a problem to show, or null. */
  function decideProposal(mi: number, { id, action, text, projectOnly }: ProposalAction): string | null {
    const p = msgs[mi]?.memory?.find((x) => x.id === id);
    if (!p || !useMemory) return null;
    let status: Proposal["status"] = "dismissed";
    if (action === "undo") {
      if (p.memoryId) undoAutoSave({ memoryId: p.memoryId, previous: p.previous });
    } else if (action !== "dismiss") {
      const result = approveProposal({ ...p, text }, { projectId: projectOnly ? projectId : undefined, replace: action === "replace" });
      if (!result.ok) return result.reason;
      status = "saved";
    }
    const next = msgs.map((m, i) => (i === mi && m.memory ? { ...m, memory: m.memory.map((x) => (x.id === id ? { ...x, text, status } : x)) } : m));
    setMsgs(next);
    const saved = chatId ? getChat(chatId) : undefined;
    if (saved) saveChat({ ...saved, messages: next });
    return null;
  }

  function toggleMemory() {
    const on = !memoryOn;
    setMemoryOn(on);
    const saved = chatId ? getChat(chatId) : undefined;
    if (saved) saveChat({ ...saved, memory: on ? undefined : false });
  }

  function retry() {
    const i = msgs.findLastIndex((m) => m.role === "user");
    if (i < 0) return;
    // A failed creation is retried as a creation, with the option that was chosen.
    if (creating && msgs[i + 1]?.failed) void create(msgs[i].content, msgs.slice(0, i), creating, null);
    else void send(msgs[i].content, msgs.slice(0, i), msgs[i].attachments ?? [], web);
  }

  const openSeg = openArt
    ? (parseArtifacts(msgs[openArt.mi]?.content ?? "").find((s) => s.kind === "artifact" && s.key === openArt.key) as ArtifactSegment | undefined)
    : undefined;

  if (!user) return null;

  const composer = (
    <Composer
      mode="chat"
      webAllowed={chatWebAllowed}
      value={draft}
      onChange={setDraft}
      onSend={submit}
      onStop={() => abort.current?.abort()}
      busy={busy}
      attachments={files}
      onAttachments={setFiles}
      web={web}
      onWeb={setWeb}
      focusSignal={focus}
      placeholder={creating ? (creating.kind === "image" ? "Describe the image to create…" : creating.kind === "video" ? "Describe the video (attach a picture to animate it)…" : "Type the words to speak…") : undefined}
      extraLeft={<CreateMenu value={creating} onChange={setCreating} voice={voice} onVoice={setVoice} />}
      notice={
        missing && (
          <p className="flex items-center justify-between gap-3 rounded-xl bg-surface-2 px-3 py-2 text-sm text-muted">
            {missing}
            <button onClick={() => openSettings("connections")} className="shrink-0 font-medium text-nv-text hover:underline">Open Settings</button>
          </p>
        )
      }
    />
  );

  return (
    <>
      <TopbarRight>
        {!incognito && (
          <button
            onClick={toggleMemory}
            aria-pressed={memoryOn}
            title={memoryOn ? "Memory is on for this chat. Click to turn it off" : "Memory is off for this chat. Click to turn it on"}
            className={`grid size-9 place-items-center rounded-lg transition-colors ${memoryOn ? "text-nv-text hover:bg-surface" : "text-faint hover:bg-surface hover:text-fg"}`}
          >
            <Icon name={memoryOn ? "brain" : "brainOff"} className="size-[18px]" />
          </button>
        )}
        <button
          onClick={() => setIncognito((v) => !v)}
          disabled={!empty}
          aria-pressed={incognito}
          title={incognito ? "Incognito chat (not saved)" : "Start an incognito chat"}
          className={`grid size-9 place-items-center rounded-lg transition-colors disabled:opacity-40 ${incognito ? "bg-surface-2 text-fg" : "text-muted hover:bg-surface hover:text-fg"}`}
        >
          <Icon name="ghost" className="size-[18px]" />
        </button>
      </TopbarRight>

      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          {/* Empty: greeting and composer centered. The composer never remounts (or loses focus) on the first send. */}
          {empty ? (
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4">
              {/* mt-auto (not justify-end): with justify-end, content taller than the screen is cut off at the top. */}
              <div className="mx-auto mt-auto w-full max-w-3xl pb-8 pt-8">
                {incognito ? (
                  <div className="rise text-center">
                    <Icon name="ghost" className="mx-auto size-10 text-muted" />
                    <h1 className="mt-4 font-serif text-4xl">Incognito chat</h1>
                    <p className="mx-auto mt-2 max-w-md text-muted">This chat won&apos;t be saved to your history or use your memory.</p>
                  </div>
                ) : (
                  <h1 className="rise flex flex-col items-center justify-center gap-3 text-center font-serif text-3xl sm:text-4xl lg:flex-row lg:gap-4 lg:text-5xl" style={delay(100)}>
                    <Mark height={40} className="pop breathe shrink-0" />
                    <span className="blur-in" style={delay(250)}>{greeting(user.name)}</span>
                  </h1>
                )}
                {project && <p className="mt-4 text-center text-sm text-muted">In project <b className="text-fg">{project.name}</b></p>}
                <div className="rise mt-8 flex flex-wrap justify-center gap-2" style={delay(400)}>
                  {STARTERS.map((s) => (
                    <button
                      key={s.label}
                      onClick={() => {
                        setDraft(s.prompt);
                        setFocus((n) => n + 1);
                      }}
                      className="rounded-full border border-line px-4 py-1.5 text-[15px] text-muted transition-colors hover:border-nv hover:text-fg"
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          ) : (
              <div
                ref={scroller}
                onScroll={(e) => {
                  const el = e.currentTarget;
                  stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
                }}
                className="min-h-0 flex-1 overflow-y-auto"
              >
                <div className="mx-auto w-full max-w-3xl space-y-8 px-4 py-6">
                  {project && <p className="text-sm text-muted">Project: <b className="text-fg">{project.name}</b></p>}
                  {msgs.map((m, i) => {
                    const last = i === msgs.length - 1;
                    return (
                      <div key={i} className="space-y-3">
                        <Message
                          msg={m}
                          user={user}
                          streaming={last && busy && m.role === "assistant"}
                          onRetry={last && !busy && m.role === "assistant" ? retry : undefined}
                          onOpenArtifact={(key) => setOpenArt({ mi: i, key })}
                          onSettings={() => openSettings("connections")}
                        />
                        {m.memory && useMemory && !(last && busy) && <MemoryProposals proposals={m.memory} projectName={project?.name} onDecide={(a) => decideProposal(i, a)} />}
                      </div>
                    );
                  })}
                </div>
              </div>
          )}
          <div className={`mx-auto w-full max-w-3xl px-4 pb-4 ${empty ? "rise" : ""}`} style={empty ? delay(300) : undefined}>
            {chatSaveError && <p role="alert" className="mb-2 rounded-xl bg-surface-2 px-3 py-2 text-sm text-red-500">{chatSaveError}</p>}
            {composer}
            <p className="mt-2 text-center text-xs text-faint">{incognito ? "Incognito chat. Not saved, no memory. " : memoryOn ? "" : "Memory is off for this chat. "}Models can make mistakes. Check important information.</p>
          </div>
          {/* Same element in both states: the space under the composer closes and it slides down, keeping focus. */}
          <div aria-hidden className="slide-space" style={{ flexGrow: empty ? "var(--slide-grow)" : 0 }} />
        </div>
        {openSeg && (
          <ArtifactPanel artifact={openSeg} onClose={() => setOpenArt(null)} className="fixed inset-0 z-30 md:static md:z-auto md:w-[46%] md:border-l md:border-line" />
        )}
      </div>
    </>
  );
}
