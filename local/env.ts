// Environment variables the user sets per folder (API keys for their app, etc.). Stored by the service, readable by
// the current user only. Clients only ever see the names; values go into processes and are redacted from agent output.
import fs from "node:fs/promises";
import path from "node:path";
import { homeDir } from "./config.ts";
import { FsError } from "./paths.ts";
import { SECRET_NAME } from "./terminal.ts";

const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const PROTECTED = new Set(["PATH", "HOME", "SHELL", "USER", "TERM", "PWD"]);
const file = (rootId: string) => path.join(homeDir(), "env", `${rootId.replace(/[^\w-]/g, "")}.json`);

export class EnvStore {
  private cache = new Map<string, Record<string, string>>();

  async load(rootId: string): Promise<Record<string, string>> {
    if (!this.cache.has(rootId)) {
      const saved = JSON.parse(await fs.readFile(file(rootId), "utf8").catch(() => "{}")) as Record<string, string>;
      this.cache.set(rootId, saved && typeof saved === "object" ? saved : {});
    }
    return this.cache.get(rootId)!;
  }

  /** Synchronous view for starting processes (load() must have run for this folder). */
  get(rootId: string): Record<string, string> {
    return this.cache.get(rootId) ?? {};
  }

  async update(rootId: string, set: Record<string, unknown>, unset: unknown[]): Promise<string[]> {
    const env = { ...(await this.load(rootId)) };
    for (const [k, v] of Object.entries(set)) {
      if (!NAME.test(k) || PROTECTED.has(k)) throw new FsError("bad_request", `${k} can't be set here.`);
      if (typeof v !== "string" || v.length > 10_000) throw new FsError("bad_request", `The value of ${k} must be text.`);
      env[k] = v;
    }
    for (const k of unset) if (typeof k === "string") delete env[k];
    await fs.mkdir(path.dirname(file(rootId)), { recursive: true, mode: 0o700 });
    await fs.writeFile(file(rootId), JSON.stringify(env), { mode: 0o600 });
    this.cache.set(rootId, env);
    return Object.keys(env).sort();
  }

  /** Values to hide from anything the model reads: every value set here, plus inherited ones with secret-looking names. */
  secrets(rootId: string): [string, string][] {
    const inherited = Object.entries(process.env).filter((e): e is [string, string] => typeof e[1] === "string" && e[1].length >= 8 && SECRET_NAME.test(e[0]));
    return [...Object.entries(this.get(rootId)), ...inherited];
  }
}
