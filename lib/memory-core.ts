// Pure memory logic: no React, no storage. lib/memory.ts wires it to a storage adapter.

export const MEMORY_KINDS = [
  { id: "global", label: "About you", hint: "Durable facts about the user" },
  { id: "preference", label: "Preference", hint: "How the user likes answers and work done" },
  { id: "technical", label: "Technical", hint: "Stack, tools, environment, technical knowledge" },
  { id: "project", label: "Ongoing project", hint: "Something the user is working on" },
  { id: "temporary", label: "Temporary", hint: "Short-lived context that expires" },
] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number]["id"];

export type Memory = {
  id: string;
  kind: MemoryKind;
  text: string;
  pinned: boolean; // always considered for context, ahead of relevance
  projectId?: string; // only used inside this Chat project
  expires?: number; // ms timestamp; temporary memories only
  source: "user" | "assistant"; // who suggested it (the user always approves)
  created: number;
  updated: number;
};

export type MemoryFile = { version: 2; items: Memory[] };
export const MEMORY_VERSION = 2;
export const TEMPORARY_MS = 7 * 86_400_000;
export const DEFAULT_BUDGET = 400; // tokens
export const MAX_TEXT = 500;

const KIND_IDS: readonly string[] = MEMORY_KINDS.map((k) => k.id);
export const isKind = (value: unknown): value is MemoryKind => typeof value === "string" && KIND_IDS.includes(value);

// ---------------------------------------------------------------- migration

/**
 * Reads any stored format into current records. Version 1 was a bare array of { id, kind: "global" | "technical", text }.
 * Lossless for valid records; entries without text are dropped; unknown kinds become "global".
 */
export function migrateMemories(raw: unknown, now = Date.now()): Memory[] {
  const list: unknown[] = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object" && Array.isArray((raw as { items?: unknown }).items)
      ? (raw as { items: unknown[] }).items
      : [];
  const out: Memory[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const text = typeof r.text === "string" ? r.text.trim() : "";
    if (!text) continue;
    let id = typeof r.id === "string" && r.id ? r.id : `m${out.length}-${now}`;
    if (seen.has(id)) id = `${id}-${out.length}`;
    seen.add(id);
    const created = typeof r.created === "number" ? r.created : now;
    out.push({
      id,
      kind: isKind(r.kind) ? r.kind : "global",
      text: text.slice(0, MAX_TEXT),
      pinned: r.pinned === true,
      projectId: typeof r.projectId === "string" && r.projectId ? r.projectId : undefined,
      expires: typeof r.expires === "number" ? r.expires : undefined,
      source: r.source === "assistant" ? "assistant" : "user",
      created,
      updated: typeof r.updated === "number" ? r.updated : created,
    });
  }
  return out;
}

export const toFile = (items: Memory[]): MemoryFile => ({ version: MEMORY_VERSION, items });

export const isExpired = (m: Memory, now = Date.now()) => m.expires !== undefined && m.expires <= now;

// ---------------------------------------------------------------- privacy

export type Privacy = { level: "ok" | "personal" | "secret"; reasons: string[] };

function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2) d = d * 2 > 9 ? d * 2 - 9 : d * 2;
    sum += d;
  }
  return sum % 10 === 0;
}

// Secrets are never stored, even with approval: memories are sent to models.
const SECRET: [RegExp, string][] = [
  [/\b(sk|pk|rk)-[A-Za-z0-9_-]{16,}|\bnvapi-[A-Za-z0-9_-]{16,}|\bAIza[0-9A-Za-z_-]{30,}|\bgh[pousr]_[A-Za-z0-9]{20,}|\bxox[abpr]-[A-Za-z0-9-]{10,}|\bAKIA[0-9A-Z]{16}\b/, "an API key or token"],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "a private key"],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, "an access token"],
  [/\b(password|passwd|passcode|pin code|pin|otp|secret|api[ _-]?key|token)\b\s*(is|=|:)\s*\S+/i, "a password or secret"],
  [/\b\d{3}-\d{2}-\d{4}\b/, "a government ID number"],
  [/(?<!\d[\s-]?)\b\d{4}\s\d{4}\s\d{4}\b(?![\s-]?\d)/, "a government ID number"], // exactly 12 digits (Aadhaar)
  [/\b[A-Z]{5}\d{4}[A-Z]\b/, "a government ID number"],
  [/\b(passport|aadhaar|social security|ssn|driver'?s licen[cs]e)\b[^.]*\d{4,}/i, "a government ID number"],
  [/\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/, "a bank account number (IBAN)"],
  [/\b(account|acct|routing|ifsc|sort code|cvv|cvc)\b[^.]*\d{3,}/i, "bank or card details"],
];

// Highly personal: only saved when the user explicitly approves it with the warning shown.
const PERSONAL: [RegExp, string][] = [
  [/[\w.+-]+@[\w-]+\.[\w.-]+/, "an email address"],
  [/(\+?\d[\s-]?){10,}/, "a phone number"],
  [/\b(i live at|my address|home address|street|apartment|apt\.?)\b/i, "a home address"],
  [/\b(diagnos\w*|disorder|depress\w*|anxiety|adhd|autis\w*|bipolar|hiv|cancer|diabet\w*|pregnan\w*|therap(y|ist)|medication|illness|disabilit\w*|mental health)\b/i, "health information"],
  [/\b(religio\w*|muslim|christian|hindu|jewish|sikh|buddhist|atheist)\b/i, "religious beliefs"],
  [/\b(gay|lesbian|bisexual|transgender|queer|sexual\w*)\b/i, "sexual orientation or life"],
  [/\b(politic\w*|democrat\w*|republican|vote[ds]? for|party member)\b/i, "political views"],
  [/\b(ethnic\w*|caste|race)\b/i, "ethnicity"],
  [/\b(arrest\w*|convict\w*|criminal record|prison|jail)\b/i, "criminal history"],
  [/\b(salary|income|debt|loan|net worth|credit score)\b/i, "financial situation"],
  [/\b(immigration|visa status|asylum|undocumented)\b/i, "immigration status"],
];

export function checkPrivacy(text: string): Privacy {
  const secret = SECRET.filter(([re]) => re.test(text)).map(([, why]) => why);
  for (const m of text.matchAll(/\b(?:\d[ -]?){13,19}\b/g)) {
    const digits = m[0].replace(/\D/g, "");
    if (digits.length >= 13 && luhn(digits)) secret.push("a card number");
  }
  if (secret.length) return { level: "secret", reasons: [...new Set(secret)] };
  const personal = PERSONAL.filter(([re]) => re.test(text)).map(([, why]) => why);
  return personal.length ? { level: "personal", reasons: [...new Set(personal)] } : { level: "ok", reasons: [] };
}

// ---------------------------------------------------------------- text similarity

const STOP = new Set(
  "a an the and or but of to in on at for with by from as is are was were be been am i me my mine you your user user's they them their it its this that these those do does did have has had will would should can could about into over than then so very really just also always usually prefer prefers like likes".split(" "),
);
const NEGATION = /\b(not|never|no longer|don'?t|doesn'?t|isn'?t|aren'?t|won'?t|dislikes?|hates?|avoids?|stopped|quit)\b/i;

function stem(word: string): string {
  const w = word.replace(/'s$/, "");
  if (w.length > 5 && w.endsWith("ing")) return w.slice(0, -3);
  if (w.length > 4 && w.endsWith("ed")) return w.slice(0, -2);
  if (/(ss|us|is)$/.test(w)) return w;
  if (/(s|x|ch|sh)es$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith("s")) return w.slice(0, -1);
  return w;
}

/** Content words, lowercased and roughly stemmed. */
export function tokens(text: string): string[] {
  return (text.toLowerCase().replace(/(\d)([a-z])/g, "$1 $2").match(/[a-z0-9][a-z0-9+#.'-]*/g) ?? [])
    .map((w) => w.replace(/[.'-]+$/, ""))
    .filter((w) => w.length > 1 && !STOP.has(w) && !NEGATION.test(w))
    .map(stem);
}

const normalize = (text: string) => tokens(text).join(" ");

export function jaccard(a: string[], b: string[]): number {
  const A = new Set(a);
  const B = new Set(b);
  if (!A.size || !B.size) return 0;
  let both = 0;
  for (const t of A) if (B.has(t)) both++;
  return both / (A.size + B.size - both);
}

const sameScope = (a: Pick<Memory, "projectId">, b: Pick<Memory, "projectId">) => (a.projectId ?? "") === (b.projectId ?? "");

/** An existing memory that says the same thing, in the same scope. */
export function findDuplicate(text: string, list: Memory[], scope: Pick<Memory, "projectId"> = {}): Memory | undefined {
  const n = normalize(text);
  const t = tokens(text);
  const negated = NEGATION.test(text);
  return list.find((m) => {
    if (!sameScope(m, scope) || NEGATION.test(m.text) !== negated) return false;
    const mn = normalize(m.text);
    return mn === n || jaccard(tokens(m.text), t) >= 0.75;
  });
}

// Phrases that state a single current value, so a new value replaces the old one.
const SINGLE_VALUE = /\b(prefer\w*|favou?rite|main|primary|default|usually use|use|uses|using|name is|call me|work(s|ing)? (at|on|as)|live[sd]? in|based in|studying|stud(y|ies)|major\w*|role is|job is|timezone|time zone|language is)\b/i;

/**
 * An existing memory the text may contradict: same scope and kind, and either the same statement negated,
 * or the same kind of single-valued statement ("prefers X" / "prefers Y") with a different value.
 */
export function findConflict(text: string, kind: MemoryKind, list: Memory[], scope: Pick<Memory, "projectId"> = {}): Memory | undefined {
  const t = tokens(text);
  const negated = NEGATION.test(text);
  const phrase = SINGLE_VALUE.exec(text)?.[0].toLowerCase();
  return list.find((m) => {
    if (!sameScope(m, scope) || m.kind !== kind) return false;
    const mt = tokens(m.text);
    const overlap = jaccard(mt, t);
    if (NEGATION.test(m.text) !== negated && overlap >= 0.5) return true;
    const theirs = SINGLE_VALUE.exec(m.text)?.[0].toLowerCase();
    if (!phrase || phrase !== theirs || overlap >= 0.75) return false;
    return overlap > 0 || rivalValues(t, mt); // shares the subject ("for frontend"), or names a rival value
  });
}

// Values of which a person usually has one at a time. Two different ones in the same kind of statement conflict.
const RIVALS = [
  "typescript javascript python java go golang rust c++ c# kotlin swift ruby php dart",
  "vscode vim neovim emacs cursor zed jetbrains intellij webstorm sublime",
  "windows macos mac linux ubuntu fedora arch",
  "dark light",
  "npm pnpm yarn bun",
  "concise brief short detailed long verbose thorough",
  "tab space",
  "react vue svelte angular solid",
].map((group) => new Set(group.split(" ").map(stem)));

function rivalValues(a: string[], b: string[]): boolean {
  return RIVALS.some((group) => {
    const x = a.filter((w) => group.has(w));
    const y = b.filter((w) => group.has(w));
    return x.length > 0 && y.length > 0 && !x.some((w) => y.includes(w));
  });
}

// ---------------------------------------------------------------- proposals

export type ProposalStatus = "pending" | "saved" | "dismissed" | "blocked";
export type Proposal = {
  id: string;
  kind: MemoryKind;
  text: string;
  status: ProposalStatus;
  memoryId?: string; // saved automatically: the memory it became (for Undo)
  previous?: string; // it replaced a similar memory: that memory's earlier text (for Undo)
  from: "assistant" | "detected"; // the model suggested it, or it was detected in the user's message
  privacy: Privacy["level"];
  reasons?: string[];
  conflictWith?: { id: string; text: string };
};

const TAG = /<memory_proposal\b([^>]*)>([\s\S]*?)<\/memory_proposal>/gi;

/** Removes proposal tags from a (possibly half-streamed) reply, so they are never shown or sent back to the model. */
export function stripProposals(text: string): string {
  return text
    .replace(TAG, "")
    .replace(/<memory_proposal\b[\s\S]*$/i, "") // an unfinished tag at the end of a streaming reply
    .replace(/<(?:m(?:e(?:m(?:o(?:r(?:y(?:_(?:p(?:r(?:o(?:p(?:o(?:s(?:a(?:l)?)?)?)?)?)?)?)?)?)?)?)?)?)?)?$/i, "")
    .trimEnd();
}

/** Proposal tags in a finished reply. */
export function parseProposals(text: string): { kind: MemoryKind; text: string }[] {
  return [...text.matchAll(TAG)]
    .map((m) => {
      const kind = /kind=["']([\w-]+)["']/i.exec(m[1])?.[1];
      return { kind: isKind(kind) ? kind : "global", text: m[2].replace(/\s+/g, " ").trim().slice(0, MAX_TEXT) };
    })
    .filter((p) => p.text.length >= 3);
}

// Explicit statements in the user's own message. This works with any model, including ones that ignore the protocol.
const DETECT: [RegExp, MemoryKind, (m: RegExpExecArray) => string][] = [
  [/\b(?:please )?remember(?: that)? (.{3,200}?)(?:[.!?\n]|$)/i, "global", (m) => m[1]],
  [/\bi (?:always |usually |really )?prefer (.{2,160}?)(?:[.!?\n]|$)/i, "preference", (m) => `Prefers ${m[1]}`],
  [/\bfrom now on,? (.{3,160}?)(?:[.!?\n]|$)/i, "preference", (m) => m[1].replace(/^(please )?/i, "")],
  [/\bi(?:'m| am) (?:currently )?(?:working on|building|developing) (.{3,160}?)(?:[.!?\n]|$)/i, "project", (m) => `Working on ${m[1]}`],
  [/\bmy (?:main |primary |preferred )?(?:stack|language|editor|os|framework) is (.{2,120}?)(?:[.!?\n]|$)/i, "technical", (m) => m[0].replace(/[.!?\n]$/, "").replace(/^my/i, "My")],
  [/\bcall me (\w[\w\s'-]{0,30}?)(?:[.!?,\n]|$)/i, "global", (m) => `Wants to be called ${m[1]}`],
];

export function detectCandidates(userText: string): { kind: MemoryKind; text: string }[] {
  const out: { kind: MemoryKind; text: string }[] = [];
  for (const [re, kind, build] of DETECT) {
    const m = re.exec(userText);
    if (m) out.push({ kind, text: build(m).replace(/\s+/g, " ").trim().slice(0, MAX_TEXT) });
  }
  return out;
}

/**
 * Turns candidates into proposals the user can approve: drops duplicates (of memories or each other),
 * blocks secrets, flags personal data and possible contradictions. Nothing here saves anything.
 */
export function buildProposals(
  candidates: { kind: MemoryKind; text: string; from: Proposal["from"] }[],
  existing: Memory[],
  scope: Pick<Memory, "projectId">,
  makeId: () => string,
): Proposal[] {
  const out: Proposal[] = [];
  const live = existing.filter((m) => !isExpired(m));
  for (const c of candidates) {
    const text = c.text.charAt(0).toUpperCase() + c.text.slice(1);
    const asMemory = (p: Proposal): Memory => ({ id: p.id, kind: p.kind, text: p.text, pinned: false, source: "assistant", created: 0, updated: 0, projectId: scope.projectId });
    if (findDuplicate(text, live, scope) || findDuplicate(text, live, {}) || findDuplicate(text, out.map(asMemory), scope)) continue;
    const privacy = checkPrivacy(text);
    const conflict = findConflict(text, c.kind, live, scope) ?? findConflict(text, c.kind, live, {});
    out.push({
      id: makeId(),
      kind: c.kind,
      text,
      from: c.from,
      status: privacy.level === "secret" ? "blocked" : "pending",
      privacy: privacy.level,
      reasons: privacy.reasons.length ? privacy.reasons : undefined,
      conflictWith: conflict ? { id: conflict.id, text: conflict.text } : undefined,
    });
  }
  return out.slice(0, 3);
}

// ---------------------------------------------------------------- retrieval

export const estimateTokens = (text: string) => Math.ceil(text.length / 4);

export type Selection = { memories: Memory[]; tokens: number; considered: number };

/**
 * Picks the memories worth sending for this conversation, within a token budget.
 * Scope: global memories plus those of the current project. Pinned ones go first; the rest must be relevant
 * to the recent conversation (word overlap), with a small lift for preferences, temporary context and the current project.
 */
export function selectMemories(
  all: Memory[],
  { query, projectId, budget = DEFAULT_BUDGET, now = Date.now() }: { query: string; projectId?: string; budget?: number; now?: number },
): Selection {
  const q = new Set(tokens(query));
  const inScope = all.filter((m) => !isExpired(m, now) && (!m.projectId || m.projectId === projectId));
  const scored = inScope
    .map((m) => {
      const t = [...new Set(tokens(m.text))];
      const hits = t.filter((w) => q.has(w)).length;
      let score = t.length ? hits / Math.sqrt(t.length) : 0;
      if (m.kind === "preference") score += 0.25;
      if (m.kind === "temporary") score += 0.5;
      if (m.projectId && m.projectId === projectId) score += 0.5;
      if (m.pinned) score += 100;
      return { m, score };
    })
    .filter((s) => s.score >= 0.25)
    .sort((a, b) => b.score - a.score || b.m.updated - a.m.updated);

  const picked: Memory[] = [];
  let used = 0;
  for (const { m } of scored) {
    const cost = estimateTokens(memoryLine(m));
    if (used + cost > budget) continue; // a smaller one may still fit
    picked.push(m);
    used += cost;
  }
  return { memories: picked, tokens: used, considered: inScope.length };
}

const KIND_LABEL: Record<MemoryKind, string> = { global: "about the user", preference: "preference", technical: "technical", project: "ongoing project", temporary: "current context" };
export const memoryLine = (m: Memory) => `- (${KIND_LABEL[m.kind]}) ${m.text}`;

export const MEMORY_PROTOCOL = memoryProtocol("The user");

/**
 * Memory instructions for the system prompt. The model saves what is worth keeping (DevSpace stores it at once and
 * the user can undo it), so memory fills up from normal conversation, not only when someone clicks "save".
 */
export function memoryProtocol(name: string): string {
  return `You keep a short memory about ${name} across conversations. When ${name} asks you to remember something, or shares something worth knowing next time (a lasting fact about them, a preference, their tools or tech stack, an ongoing project or goal, or progress on it), save it by adding at the very end of your reply, at most three times:
<memory_proposal kind="preference">${name} mentioned that they prefer concise answers with code first.</memory_proposal>
Kinds: global, preference, technical, project, temporary. Write one short sentence starting "${name} mentioned that …". If it updates something already in memory, write the new full version (it replaces the old one). Skip small talk and things already remembered unchanged.
Never save passwords, keys, ID or account numbers, health, religion, sexuality, politics, finances or other sensitive personal details.`;
}

/** The memory part of the system prompt. */
export function memoryContext(memories: Memory[]): string {
  if (!memories.length) return "";
  return `What you know about the user (saved memories; use only when relevant, and do not mention them unprompted):\n${memories.map(memoryLine).join("\n")}`;
}

/** Possible duplicates and contradictions among saved memories, keyed by memory id, for the settings list. */
export function memoryIssues(list: Memory[]): Map<string, string> {
  const out = new Map<string, string>();
  list.forEach((m, i) => {
    const earlier = list.slice(0, i).concat(list.slice(i + 1));
    const scope = { projectId: m.projectId };
    if (findDuplicate(m.text, earlier, scope)) out.set(m.id, "Possible duplicate");
    else if (findConflict(m.text, m.kind, earlier, scope)) out.set(m.id, "May contradict another memory");
  });
  return out;
}
