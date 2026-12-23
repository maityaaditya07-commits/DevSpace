// Connects routing decisions to real model calls: the right model per job, the right context budget, fallback when
// a provider is rate limiting or down (before any text, so a reply never mixes two models), and cancellation.
import { useCallback, useMemo } from "react";
import { budgetFor, fitMessages, TRY_FIRST_BUDGET } from "./budget";
import type { Detected } from "./capabilities";
import type { ModelPort } from "./engine/types";
import { DEFAULT_TIERS, findModel, pickId, UNKNOWN_CAPS, type Capabilities, type Model } from "./models";
import { DEFAULT_ROUTING, route, type ModeName, type Route, type Routing, type TaskKind } from "./routing";
import { missingConnection, useConnections, useModels, type Connections } from "./settings";
import { knownAvailability } from "./availability";
import { readUser, useUserJson, useUserString, writeUser } from "./store";
import { ConnectionError, ContextLimitError, IncompleteError, NetworkError, ProviderError, RateLimitError, RESTART, streamChat, type ApiMsg, type Usage } from "./stream";
import type { Power } from "./models";

const NONE: Partial<Routing> = {};
const NO_CAPS: Record<string, Detected> = {};
const NO_USER: Record<string, Partial<Capabilities>> = {};

export function useRouting(): [Routing, (patch: Partial<Routing>) => void] {
  const saved = useUserJson<Partial<Routing>>("routing", NONE);
  const routing = useMemo(() => ({ ...DEFAULT_ROUTING, ...saved, tiers: { ...saved.tiers } }), [saved]);
  const set = useCallback((patch: Partial<Routing>) => writeUser("routing", { ...readUser<Partial<Routing>>("routing", {}), ...patch }), []);
  return [routing, set];
}

/** Detected limits per model, and your own overrides (yours win). */
export function useCapabilities() {
  const detected = useUserJson<Record<string, Detected>>("model-caps", NO_CAPS);
  const user = useUserJson<Record<string, Partial<Capabilities>>>("model-caps-user", NO_USER);
  // Keyed by pickId (per connection). Limits saved before connections had their own are read by plain name.
  const capsOf = useCallback((id: string): Capabilities & { note?: string } => {
    const plain = id.startsWith("custom:") ? id.split(":").slice(2).join(":") : id;
    const d = detected[id] ?? detected[plain];
    const u = user[id] ?? user[plain];
    if (u?.contextTokens) return { ...UNKNOWN_CAPS, ...d, contextTokens: u.contextTokens, outputTokens: u.outputTokens ?? d?.outputTokens ?? null, source: "user" };
    return d ?? UNKNOWN_CAPS;
  }, [detected, user]);
  return { detected, user, capsOf };
}
export const saveDetected = (id: string, caps: Detected) => writeUser("model-caps", { ...readUser<Record<string, Detected>>("model-caps", {}), [id]: caps });
export const saveUserCaps = (id: string, caps: Partial<Capabilities> | null) => {
  const all = { ...readUser<Record<string, Partial<Capabilities>>>("model-caps-user", {}) };
  if (caps) all[id] = caps;
  else delete all[id];
  writeUser("model-caps-user", all);
};

/** Worth trying another model: rate limits, provider outages, unreachable providers. Not bad keys or bad requests. */
export const shouldFallBack = (e: unknown) => e instanceof RateLimitError || e instanceof ProviderError || (e instanceof ConnectionError && /network|can't reach/i.test(e.message));

export type PortEvents = {
  onFallback?: (from: Model, to: Model, reason: string) => void;
  onAnswered?: (model: Model) => void;
  onUsage?: (model: Model, usage: Usage) => void;
  /** Part of the prompt was left out to fit the model (the oldest messages, or the middle of a long one). */
  onTrimmed?: (model: Model, what: { omitted: number; shortened: boolean }) => void;
};

// A model that just failed is asked last for a while. Without this, every call of a task waits for the same busy
// model again before moving on. Kept for this page only; a reply from the model clears it.
const REST_MS = 3 * 60_000;
const resting = new Map<string, number>();
const isResting = (m: Model) => (resting.get(pickId(m)) ?? 0) > Date.now();
const rest = (m: Model, e: unknown) => {
  const asked = e instanceof RateLimitError ? e.retryAfterMs : null;
  resting.set(pickId(m), Date.now() + (asked === null ? REST_MS : Math.min(REST_MS, Math.max(5_000, asked))));
};
/** For tests: forget which models failed. */
export const clearResting = () => resting.clear();

/** A ModelPort for one routing decision. Prompts are fitted to each model's budget before sending. */
export function makePort(r: Route, conn: Connections, capsOf: (id: string) => Capabilities, events: PortEvents = {}, power?: Power): ModelPort | null {
  const primary = r.primary;
  if (!primary) return null;
  const all = [primary, ...r.fallbacks];
  return {
    label: primary.label,
    budget: budgetFor(capsOf(pickId(primary))).tokens,
    async *stream(messages: ApiMsg[], signal: AbortSignal, meta?: { onUsage?: (u: { input: number | null; output: number | null }) => void; onThinking?: (text: string) => void; quick?: boolean }) {
      let last: unknown;
      const candidates = [...all.filter((m) => !isResting(m)), ...all.filter(isResting)];
      for (let i = 0; i < candidates.length; i++) {
        const model = candidates[i];
        let yielded = false;
        try {
          // A known context is respected. An unknown one is not guessed: the whole prompt is tried, and only if
          // the provider says it is too long is it fitted to a conservative size and sent again.
          const b = budgetFor(capsOf(pickId(model)));
          const budgets = b.known ? [b.tokens] : [Math.max(b.tokens, TRY_FIRST_BUDGET), b.tokens];
          for (let k = 0; ; k++) {
            const fit = fitMessages(messages, budgets[k]);
            try {
              for await (const chunk of streamChat({ model, messages: fit.messages, conn, signal, power, noThinking: meta?.quick, onThinking: meta?.onThinking, onUsage: (u) => { events.onUsage?.(model, u); meta?.onUsage?.({ input: u.input, output: u.output ?? (u.total !== null && u.input !== null ? Math.max(0, u.total - u.input) : null) }); } })) {
                if (chunk !== RESTART) yielded = true;
                yield chunk;
              }
              if (fit.omitted || fit.shortened) events.onTrimmed?.(model, { omitted: fit.omitted, shortened: fit.shortened });
              break;
            } catch (e) {
              if (!(e instanceof ContextLimitError) || yielded || k + 1 >= budgets.length || signal.aborted) throw e;
            }
          }
          resting.delete(pickId(model));
          events.onAnswered?.(model);
          return;
        } catch (e) {
          if (signal.aborted || i === candidates.length - 1) throw e;
          // Before any text, outages move on. After text, a reply this model could not finish (overloaded, filtered,
          // cut off) is answered again by the next model from the start, replacing the unfinished text.
          // A prompt too long even after fitting goes to the next model, which may have more room.
          const handOver = yielded ? e instanceof IncompleteError || e instanceof ProviderError || e instanceof NetworkError : shouldFallBack(e) || e instanceof ContextLimitError;
          if (!handOver) throw e;
          if (yielded) yield RESTART; // its unfinished text is on screen: the next model's answer replaces it
          if (shouldFallBack(e)) rest(model, e);
          last = e;
          events.onFallback?.(model, candidates[i + 1], (e as Error).message);
        }
      }
      throw last;
    },
  };
}

/** The model picked in a mode's composer: its own choice, else the global one. "auto": chosen per job. */
export function useModePick(mode: ModeName) {
  const [routing, setRouting] = useRouting();
  const global = useUserString("model");
  const own = routing[mode];
  return { picked: own ?? global ?? null, auto: own === "auto", set: (id: string) => setRouting({ [mode]: id }) };
}

/** Everything a mode needs to call models: a route per job and ports for them. */
export function useRouter(mode: ModeName, power: Power, events: PortEvents = {}) {
  const [conn] = useConnections();
  const models = useModels();
  const [routing] = useRouting();
  const { picked } = useModePick(mode);
  const { capsOf } = useCapabilities();
  const { onFallback, onAnswered, onUsage } = events;
  return useMemo(() => {
    // Usable: connected, and not known to be down. The model you picked yourself is always tried (the menu shows
    // why it may fail); "down" only steers automatic choices and fallbacks away.
    const mine = findModel(models, routing[mode] && routing[mode] !== "auto" ? (routing[mode] as string) : picked);
    const connected = (m: Model) => !missingConnection(m, conn);
    const input = { models, connected, available: (m: Model) => connected(m) && (m === mine || knownAvailability(m).state !== "down"), routing, picked, power, defaultTiers: DEFAULT_TIERS };
    const routeFor = (task: TaskKind) => route(task, mode, input);
    const port = (task: TaskKind): ModelPort | null => {
      const main = makePort(routeFor(task), conn, capsOf, { onFallback, onAnswered, onUsage }, power);
      if (!main) return null;
      const plan = task === "plan" ? null : makePort(routeFor("plan"), conn, capsOf, { onFallback, onAnswered, onUsage }, power);
      const light = makePort(routeFor("light"), conn, capsOf, { onFallback, onAnswered, onUsage }, "low"); // quick jobs (summaries, search queries) never wait for a long think
      return { ...main, plan: plan ?? undefined, light: light ?? undefined };
    };
    return { route: routeFor, port, capsOf };
  }, [models, conn, routing, picked, power, capsOf, mode, onFallback, onAnswered, onUsage]);
}
