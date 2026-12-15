// The service's own state in ~/.devspace (or DEVSPACE_HOME): access token, allowed browser origins, approved roots.
// Readable by the current user only.
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Profile } from "./policy.ts";
import { AGENT_PORT, DEFAULT_IGNORE } from "./protocol.ts";

export type RootConfig = {
  id: string;
  name: string;
  path: string;
  ignore: string[];
  deny: string[];
  added: number;
  profile?: Profile; // how much the agent may do on its own here (default: ask)
  sandboxOf?: string; // set for a disposable sandbox copy of another approved folder
};
export type AgentConfig = {
  version: 1; token: string; port: number; origins: string[]; roots: RootConfig[];
  /** Browser and desktop control (set by you only): allowed and blocked sites, approved apps. */
  computer?: { browserAllow: string[]; browserBlock: string[]; desktopApps: string[] };
};

export const DEFAULT_ORIGINS = ["http://localhost:3000", "http://127.0.0.1:3000"];

export const homeDir = () => process.env.DEVSPACE_HOME || path.join(os.homedir(), ".devspace");
const file = () => path.join(homeDir(), "agent.json");

export async function loadConfig(): Promise<AgentConfig> {
  await fs.mkdir(homeDir(), { recursive: true, mode: 0o700 });
  let saved: Partial<AgentConfig> = {};
  try {
    saved = JSON.parse(await fs.readFile(file(), "utf8")) as Partial<AgentConfig>;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`Can't read ${file()}: ${(e as Error).message}`);
  }
  const config: AgentConfig = {
    version: 1,
    token: typeof saved.token === "string" && saved.token.length >= 32 ? saved.token : randomBytes(32).toString("base64url"),
    port: typeof saved.port === "number" ? saved.port : AGENT_PORT,
    origins: Array.isArray(saved.origins) && saved.origins.length ? saved.origins : DEFAULT_ORIGINS,
    roots: (Array.isArray(saved.roots) ? saved.roots : []).map((r) => ({ ...r, ignore: r.ignore ?? DEFAULT_IGNORE, deny: r.deny ?? [] })),
    ...(saved.computer ? { computer: saved.computer } : {}),
  };
  await saveConfig(config);
  return config;
}

export async function saveConfig(config: AgentConfig) {
  const tmp = `${file()}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(config, null, 2), { mode: 0o600 });
  await fs.rename(tmp, file());
}

export function newRoot(real: string): RootConfig {
  return { id: randomUUID(), name: path.basename(real), path: real, ignore: [...DEFAULT_IGNORE], deny: [], added: Date.now() };
}

const AUDIT_MAX = 5_000_000;
const auditFile = () => path.join(homeDir(), "logs", "audit.log");

/** One line per change, decision and command, so there is always a record of what happened. Rotated at 5 MB. */
export async function audit(entry: Record<string, unknown>) {
  await fs.mkdir(path.dirname(auditFile()), { recursive: true, mode: 0o700 });
  const size = (await fs.stat(auditFile()).catch(() => null))?.size ?? 0;
  if (size > AUDIT_MAX) await fs.rename(auditFile(), `${auditFile()}.1`).catch(() => {});
  await fs.appendFile(auditFile(), JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n", { mode: 0o600 });
}

/** The latest log entries for one folder, newest first. */
export async function readAudit(rootPath: string, limit = 200): Promise<Record<string, unknown>[]> {
  let text = "";
  try {
    const fh = await fs.open(auditFile(), "r");
    const { size } = await fh.stat();
    const len = Math.min(size, 1_000_000);
    const buf = Buffer.alloc(len);
    await fh.read(buf, 0, len, size - len);
    await fh.close();
    text = buf.toString("utf8");
  } catch {
    return [];
  }
  const out: Record<string, unknown>[] = [];
  for (const line of text.split("\n").reverse()) {
    if (out.length >= limit) break;
    try {
      const e = JSON.parse(line) as Record<string, unknown>;
      if (e.root === rootPath) out.push(e);
    } catch {
      /* partial first line */
    }
  }
  return out;
}
