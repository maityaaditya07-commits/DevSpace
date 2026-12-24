"use client";
import { useState } from "react";
import { Icon } from "./Icons";
import Popover from "./Popover";
import { useShell } from "./AppShell";
import { pickId, POWER, type Task } from "@/lib/models";

const TASK_LABEL: Record<Task, string> = { reasoning: "reasoning", coding: "coding", vision: "images", fast: "fast", long: "long documents" };
const TASK_FILTERS: [Task | null, string][] = [[null, "All"], ["reasoning", "Reasoning"], ["coding", "Coding"], ["vision", "Images"], ["fast", "Fast"], ["long", "Long docs"]];
import { useAvailability } from "@/lib/availability";
import { useServerInfo } from "@/lib/server-info";
import { useConnections, useModelChoice } from "@/lib/settings";

/**
 * Model list plus power level, in one popover. Long lists (NVIDIA's catalog) get a filter box.
 * Models that answered a check are bold; ones that can't run right now are dimmed, listed last, with the reason.
 * Dimmed models stay selectable: the reason may pass (an overloaded model recovers), and a real request re-checks.
 */
export default function ModelPicker({ up = true, mode }: { up?: boolean; mode?: "chat" | "cowork" | "code" }) {
  const { models, model, auto, power, setModel, setPower } = useModelChoice(mode);
  const { openSettings } = useShell();
  const [conn] = useConnections();
  const availability = useAvailability(conn, useServerInfo(), models.some((m) => m.provider === "ollama"));
  const [query, setQuery] = useState("");
  const [task, setTask] = useState<Task | null>(null);
  const q = query.trim().toLowerCase();
  const matching = models.filter((m) => (!q || `${m.label} ${m.id} ${m.note}`.toLowerCase().includes(q)) && (!task || m.tasks?.includes(task)));
  const rated = matching.map((m) => ({ m, a: availability(m) }));
  const shown = [...rated.filter((x) => x.a.state !== "down"), ...rated.filter((x) => x.a.state === "down")];
  const ready = rated.filter((x) => x.a.state === "ok").length;
  const down = rated.filter((x) => x.a.state === "down").length;
  const current = availability(model);

  return (
    <Popover
      up={up}
      align="right"
      className="w-[22rem]"
      trigger={({ toggle, open }) => (
        <button onClick={toggle} aria-expanded={open} aria-label="Model and power level" className="flex h-9 min-w-0 max-w-full items-center overflow-hidden gap-1 rounded-lg px-1.5 text-sm text-muted transition-colors hover:bg-surface-2 hover:text-fg sm:gap-1.5 sm:px-2.5">
          <span className={`min-w-[3rem] max-w-[5.5rem] truncate sm:max-w-[9.5rem] ${!auto && current.state === "down" ? "line-through decoration-faint" : ""}`} title={!auto && current.state === "down" ? `${model.label}: ${current.reason ?? "unavailable"}` : undefined}>{auto ? "Auto" : model.label}</span>
          <span className="hidden shrink-0 text-faint lg:inline">{POWER.find((p) => p.id === power)?.label}</span>
          <Icon name="chevronDown" className="size-4 shrink-0" />
        </button>
      )}
    >
      {(close) => (
        <div className="space-y-1">
          {models.length > 10 && (
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={`Filter ${models.length} models`}
              aria-label="Filter models"
              className="mb-1 w-full rounded-lg border border-line bg-bg px-3 py-1.5 text-sm outline-none placeholder:text-faint focus:border-faint"
            />
          )}
          {models.length > 10 && (
            <div className="flex flex-wrap gap-1 px-1 pb-1" role="group" aria-label="Show models for">
              {TASK_FILTERS.map(([t, label]) => (
                <button key={label} onClick={() => setTask(t)} aria-pressed={task === t} className={`h-6 rounded-md px-2 text-xs transition-colors ${task === t ? "bg-surface-2 text-fg" : "text-muted hover:text-fg"}`}>
                  {label}
                </button>
              ))}
            </div>
          )}
          {(ready > 0 || down > 0) && (
            <p className="px-3 pb-1 text-xs text-faint">
              <span className="font-semibold text-fg">{ready} ready</span>{down ? ` · ${down} unavailable right now` : ""}
            </p>
          )}
          <ul role="listbox" aria-label="Models" className="max-h-64 overflow-y-auto">
            {mode && (
              <li>
                <button role="option" aria-selected={auto} onClick={() => { setModel("auto"); close(); }} className="flex w-full items-start gap-3 rounded-xl px-3 py-2 text-left transition-colors hover:bg-surface">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[15px] font-medium">Auto</span>
                    <span className="block truncate text-xs text-faint">A light model for quick jobs, the strongest for planning and careful reasoning</span>
                  </span>
                  {auto && <Icon name="check" className="mt-1 size-4 text-nv-text" />}
                </button>
              </li>
            )}
            {shown.length === 0 && <li className="px-3 py-2 text-sm text-faint">No model matches.</li>}
            {shown.map(({ m, a }) => (
              <li key={`${m.provider}:${m.endpoint ?? ""}:${m.id}`}>
                <button
                  role="option"
                  aria-selected={!auto && pickId(m) === pickId(model)}
                  aria-description={a.state === "down" ? `Unavailable: ${a.reason ?? "can't run right now"}` : a.state === "ok" ? "Ready" : undefined}
                  onClick={() => { setModel(pickId(m)); close(); }}
                  className={`flex w-full items-start gap-3 rounded-xl px-3 py-2 text-left transition-colors hover:bg-surface ${a.state === "down" ? "opacity-50" : ""}`}
                >
                  <span className="min-w-0 flex-1">
                    <span className={`block truncate text-[15px] ${a.state === "ok" ? "font-semibold text-fg" : a.state === "down" ? "font-normal text-muted" : "font-normal"}`}>{m.label}</span>
                    <span className="block truncate text-xs text-faint">{a.state === "down" ? `${a.reason ?? "Can't run right now"} · ${m.note}` : m.note}{m.tasks?.length ? ` · ${m.tasks.map((t) => TASK_LABEL[t]).join(", ")}` : ""}</span>
                  </span>
                  {!auto && pickId(m) === pickId(model) && <Icon name="check" className="mt-1 size-4 text-nv-text" />}
                </button>
              </li>
            ))}
          </ul>
          <div className="border-t border-line px-2 pb-1 pt-2">
            <p className="mb-1.5 px-1 text-xs text-faint">Power level</p>
            <div className="grid grid-cols-4 gap-1 rounded-xl bg-surface p-1" role="radiogroup" aria-label="Power level">
              {POWER.map((p) => (
                <button
                  key={p.id}
                  role="radio"
                  aria-checked={p.id === power}
                  title={p.hint}
                  onClick={() => setPower(p.id)}
                  className={`rounded-lg py-1.5 text-sm transition-colors ${p.id === power ? "bg-nv font-medium text-on-nv" : "text-muted hover:text-fg"}`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>
          <button onClick={() => { close(); openSettings("connections"); }} className="w-full rounded-xl px-3 py-2 text-left text-sm text-muted transition-colors hover:bg-surface hover:text-fg">
            Manage connections…
          </button>
        </div>
      )}
    </Popover>
  );
}
