"use client";
import { useMemo, useState } from "react";
import { budgetFor } from "@/lib/budget";
import { detectCapabilities } from "@/lib/capabilities";
import { DEFAULT_TIERS, findModel, pickId, type Tier } from "@/lib/models";
import { saveDetected, saveUserCaps, useCapabilities, useRouting } from "@/lib/router";
import { tierOf, type Routing } from "@/lib/routing";
import { missingConnection, useConnections, useModels } from "@/lib/settings";
import { usageTotals, useUsageLog } from "@/lib/usage";

const select = "h-8 rounded-lg border border-line bg-bg px-2 text-sm outline-none focus:border-nv";
const fmt = (n: number | null | undefined) => (n ? n.toLocaleString() : "—");

/** Which model does which job, what each model can take (only what is known), and token usage as providers reported it. */
export default function ModelsSettings() {
  const models = useModels();
  const [conn] = useConnections();
  const [routing, setRouting] = useRouting();
  const { detected, user, capsOf } = useCapabilities();
  const log = useUsageLog();
  const totals = useMemo(() => usageTotals(log), [log]);
  const [checking, setChecking] = useState<string | null>(null);
  const available = (id: string) => {
    const m = findModel(models, id);
    return !!m && !missingConnection(m, conn);
  };

  // A choice saved by plain name (before connections had their own) is shown as the model it still means.
  const shownChoice = (v: string | null | undefined) => (!v || v === "auto" ? (v ?? "") : (() => { const m = findModel(models, v); return m ? pickId(m) : v; })());
  const modelOptions = models.map((m) => <option key={pickId(m)} value={pickId(m)}>{m.label}{m.provider === "custom" ? ` (${m.note.split(" · ")[0]})` : ""}{available(pickId(m)) ? "" : " (not connected)"}</option>);
  const routeSelect = (key: keyof Pick<Routing, "chat" | "cowork" | "code" | "plan" | "light">, label: string, nullLabel: string, auto: boolean) => (
    <label className="flex items-center justify-between gap-3 text-sm">
      <span>{label}</span>
      <select className={select} value={shownChoice(routing[key])} onChange={(e) => setRouting({ [key]: e.target.value || null })}>
        <option value="">{nullLabel}</option>
        {auto && <option value="auto">Auto</option>}
        {modelOptions}
      </select>
    </label>
  );

  return (
    <div className="space-y-8">
      <section className="space-y-3">
        <h3 className="font-medium">Which model does what</h3>
        <p className="text-sm text-muted">Auto uses a light model for quick jobs and the strongest connected one for planning and careful reasoning (High or Max power). No paid model is needed: everything works with the free default.</p>
        {routeSelect("chat", "Chat", "The model picked in Chat", true)}
        {routeSelect("cowork", "Cowork", "The model picked in Cowork", true)}
        {routeSelect("code", "Code", "The model picked in Code", true)}
        {routeSelect("plan", "Planning (Cowork plans, Code plan mode)", "Same as the mode", true)}
        {routeSelect("light", "Light jobs (summaries, compression, editor help)", "The lightest connected model", false)}
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="accent-nv" checked={routing.fallback} onChange={(e) => setRouting({ fallback: e.target.checked })} />
          When a model is rate limited or its provider is down, try another connected model (only before any text has arrived).
        </label>
      </section>

      <section className="space-y-3">
        <h3 className="font-medium">Models</h3>
        <p className="text-sm text-muted">Limits are shown only when the provider reports them or you enter them. Unknown limits stay unknown; DevSpace then keeps prompts under about {budgetFor(undefined).tokens.toLocaleString()} tokens.</p>
        <ul className="space-y-2">
          {models.map((m) => {
            const k = pickId(m); // per connection: the same name can come from several
            const caps = capsOf(k);
            const det = detected[k] ?? detected[m.id];
            return (
              <li key={k} className="space-y-2 rounded-xl border border-line p-3 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{m.label}</span>
                  <span className="text-xs text-faint">{m.provider === "custom" ? m.note : m.provider}{available(k) ? "" : " · not connected"}</span>
                  <div className="flex-1" />
                  <label className="flex items-center gap-1.5 text-xs text-muted" title={DEFAULT_TIERS[m.id] ? "DevSpace's default from the provider's description; not a measurement" : "Your choice"}>
                    Tier
                    <select className={select} value={tierOf(m, { routing, defaultTiers: DEFAULT_TIERS })} onChange={(e) => setRouting({ tiers: { ...routing.tiers, [k]: e.target.value as Tier } })}>
                      <option value="light">Light</option>
                      <option value="standard">Standard</option>
                      <option value="strong">Strong</option>
                    </select>
                  </label>
                </div>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
                  <span>Context: <b className="text-fg">{fmt(caps.contextTokens)}</b> {caps.source === "provider" ? "(from the provider)" : caps.source === "user" ? "(set by you)" : "(unknown)"}</span>
                  <span>Max reply: {fmt(caps.outputTokens)}</span>
                  <button
                    disabled={checking === k || !available(k)}
                    onClick={async () => {
                      setChecking(k);
                      saveDetected(k, await detectCapabilities(m, conn));
                      setChecking(null);
                    }}
                    className="rounded border border-line px-2 py-0.5 hover:border-faint disabled:opacity-40"
                  >
                    {checking === k ? "Checking…" : "Check with provider"}
                  </button>
                  <label className="flex items-center gap-1">
                    Your limit
                    <input
                      type="number"
                      min={1000}
                      placeholder="tokens"
                      defaultValue={(user[k] ?? user[m.id])?.contextTokens ?? ""}
                      onBlur={(e) => saveUserCaps(k, Number(e.target.value) >= 1000 ? { contextTokens: Math.floor(Number(e.target.value)) } : null)}
                      className="h-6 w-24 rounded border border-line bg-bg px-1.5 outline-none focus:border-nv"
                    />
                  </label>
                </div>
                {det?.note && <p className="text-xs text-faint">{det.note}</p>}
                {totals[m.id] && (
                  <p className="text-xs text-faint">
                    Last 31 days: {totals[m.id].requests.toLocaleString()} request{totals[m.id].requests === 1 ? "" : "s"}
                    {totals[m.id].reported ? ` · ${totals[m.id].input.toLocaleString()} tokens in, ${totals[m.id].output.toLocaleString()} out (as reported)` : ""}
                    {totals[m.id].requests > totals[m.id].reported ? ` · ${(totals[m.id].requests - totals[m.id].reported).toLocaleString()} without token counts from the provider` : ""}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}
