// Which model does which job. Pure: the inputs are the models, which ones are connected, and the user's choices.
import { findModel, pickId, type Model, type Power, type Task, type Tier } from "./models";

export type ModeName = "chat" | "cowork" | "code";
/** answer/execute: the main work; plan: planning steps; light: titles, summaries, compression, editor help. */
export type TaskKind = "answer" | "plan" | "execute" | "light";

/** A model id per mode (null: the model picked in the composer; "auto": chosen per task). */
export type Routing = {
  chat: string | null;
  cowork: string | null;
  code: string | null;
  plan: string | null; // planning (Cowork planner, Code plan mode); null: the mode's model
  light: string | null; // light jobs; null: the lightest connected model
  fallback: boolean; // on rate limits or provider outages, try another connected model
  tiers: Record<string, Tier>; // your tier for a model (overrides DevSpace's default)
};
export const DEFAULT_ROUTING: Routing = { chat: null, cowork: null, code: null, plan: null, light: null, fallback: true, tiers: {} };

export type RouteInput = {
  models: Model[];
  available: (m: Model) => boolean;
  /** Connected at all (available is stricter: also not known to be down). Defaults to available. */
  connected?: (m: Model) => boolean;
  routing: Routing;
  picked: string | null; // the composer's model for this mode
  power: Power;
  defaultTiers: Record<string, Tier>;
};
export type Route = { primary: Model | null; fallbacks: Model[]; why: string };

const ORDER: Record<TaskKind, Tier[]> = {
  light: ["light", "standard", "strong"],
  answer: ["standard", "strong", "light"],
  execute: ["standard", "strong", "light"],
  plan: ["strong", "standard", "light"],
};

export function tierOf(m: Model, input: Pick<RouteInput, "routing" | "defaultTiers">): Tier {
  // Per connection first (the same model name can come from several), then by name (older settings), then the default.
  const set = input.routing.tiers[pickId(m)] ?? input.routing.tiers[m.id] ?? input.defaultTiers[m.id];
  if (set) return set;
  // Not set: from what the model is built for ("Lite"/"Mini" models are light, reasoning models strong).
  if (m.tasks?.includes("fast")) return "light";
  if (m.tasks?.includes("reasoning")) return "strong";
  return "standard";
}

export function route(task: TaskKind, mode: ModeName, input: RouteInput): Route {
  const { models, available, routing, power } = input;
  const usable = models.filter(available);
  const byId = (id: string | null) => findModel(models, id);
  // Within a tier, a model built for the job comes first: coding models for Code, reasoning ones for planning.
  const want: Task | null = task === "light" ? "fast" : task === "plan" ? "reasoning" : mode === "code" ? "coding" : null;
  const bestOf = (tiers: Tier[]) => {
    for (const t of tiers) {
      const inTier = usable.filter((x) => tierOf(x, input) === t);
      const m = (want && inTier.find((x) => x.tasks?.includes(want))) || inTier[0];
      if (m) return m;
    }
    return usable[0] ?? null;
  };
  // Hard reasoning (high or max power) prefers the strongest connected model when choosing automatically.
  const order = (task === "answer" || task === "execute") && (power === "high" || power === "max") ? ORDER.plan : ORDER[task];

  const modeChoice = routing[mode] ?? input.picked;
  let wanted: Model | null;
  let why: string;
  if (task === "light" && routing.light) [wanted, why] = [byId(routing.light), "your light-task model"];
  else if (task === "light") [wanted, why] = [bestOf(ORDER.light), "the lightest connected model, for a quick job"];
  else if (task === "plan" && routing.plan && routing.plan !== "auto") [wanted, why] = [byId(routing.plan), "your planning model"];
  else if (modeChoice === "auto" || (task === "plan" && routing.plan === "auto")) [wanted, why] = [bestOf(order), `chosen for ${task === "plan" ? "planning" : power === "high" || power === "max" ? "careful reasoning" : "this job"}`];
  else [wanted, why] = [byId(modeChoice) ?? models[0] ?? null, `your ${mode} model`];

  let primary = wanted;
  if (primary && !available(primary)) {
    const instead = bestOf(order);
    // With nothing else usable, the wanted model is still tried: a check can be wrong or out of date, and a failed
    // attempt says more than no attempt. Only a model that isn't connected at all stays unused (see the callers).
    if (instead) {
      why = `${primary.label} isn't available right now, so ${instead.label} is used`;
      primary = instead;
    } else if ((input.connected ?? available)(primary)) why = `${primary.label} may be unavailable right now; trying it anyway`;
    else {
      why = `${primary.label} isn't connected`;
      primary = null; // the apps then keep your draft and say what to connect
    }
  }
  const fallbacks = routing.fallback && primary
    ? usable.filter((m) => m.id !== primary!.id).sort((a, b) => Math.abs(rank(a, input) - rank(primary!, input)) - Math.abs(rank(b, input) - rank(primary!, input))).slice(0, 2)
    : [];
  return { primary, fallbacks, why };
}

const rank = (m: Model, input: Pick<RouteInput, "routing" | "defaultTiers">) => ["light", "standard", "strong"].indexOf(tierOf(m, input));
