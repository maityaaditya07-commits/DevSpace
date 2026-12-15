// Background Cowork task store/runner in the local service so task state and running steps survive browser tab closes.
import { randomUUID } from "node:crypto";

export type CoworkJob = {
  id: string;
  title: string;
  status: "queued" | "running" | "done" | "error" | "cancelled";
  progress: string;
  result?: string;
  error?: string;
  createdAt: number;
  updatedAt: number;
};

export class CoworkRunner {
  private jobs = new Map<string, CoworkJob>();

  list(): CoworkJob[] {
    return [...this.jobs.values()].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  get(id: string): CoworkJob | null {
    return this.jobs.get(id) ?? null;
  }

  upsert(job: Partial<CoworkJob> & { title: string; id?: string }): CoworkJob {
    const id = job.id || randomUUID().slice(0, 8);
    const prev = this.jobs.get(id);
    const next: CoworkJob = {
      id,
      title: job.title,
      status: job.status ?? prev?.status ?? "running",
      progress: job.progress ?? prev?.progress ?? "",
      result: job.result ?? prev?.result,
      error: job.error ?? prev?.error,
      createdAt: prev?.createdAt ?? Date.now(),
      updatedAt: Date.now(),
    };
    this.jobs.set(id, next);
    return next;
  }

  cancel(id: string): CoworkJob | null {
    const j = this.jobs.get(id);
    if (!j) return null;
    j.status = "cancelled";
    j.updatedAt = Date.now();
    return j;
  }
}
