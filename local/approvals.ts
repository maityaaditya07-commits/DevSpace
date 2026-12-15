// Approvals the service issues. When the policy says "ask", the request is refused with an approval record that
// describes exactly that operation. Only a user request can approve it, and the approved operation can then run
// once: same folder, same operation, same arguments (content included), within 10 minutes.
import { createHash, randomUUID } from "node:crypto";
import type { Risk } from "./policy.ts";

export type ApprovalRequest = { kind: "command" | "file"; summary: string; risk: Risk; label: string; reason: string };
export type Approval = ApprovalRequest & { id: string; root: string; fingerprint: string; status: "pending" | "approved" | "denied" | "used"; at: number };

const TTL = 10 * 60_000;
const MAX = 200;

export const fingerprint = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");

export class Approvals {
  private items = new Map<string, Approval>();
  private now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** Reuses a pending approval for the same operation, so retries don't pile up cards. */
  request(root: string, print: string, req: ApprovalRequest): Approval {
    this.prune();
    const same = [...this.items.values()].find((a) => a.root === root && a.fingerprint === print && a.status === "pending");
    if (same) return same;
    const a: Approval = { ...req, id: randomUUID(), root, fingerprint: print, status: "pending", at: this.now() };
    this.items.set(a.id, a);
    return a;
  }

  decide(id: string, approve: boolean): Approval | null {
    const a = this.items.get(id);
    if (!a || a.status !== "pending" || this.expired(a)) return null;
    a.status = approve ? "approved" : "denied";
    return a;
  }

  /** True once per approved operation with exactly this fingerprint. */
  consume(id: unknown, root: string, print: string): boolean {
    if (typeof id !== "string") return false;
    const a = this.items.get(id);
    if (!a || a.status !== "approved" || a.root !== root || a.fingerprint !== print || this.expired(a)) return false;
    a.status = "used";
    return true;
  }

  pending(root: string): Approval[] {
    this.prune();
    return [...this.items.values()].filter((a) => a.root === root && a.status === "pending");
  }

  private expired = (a: Approval) => this.now() - a.at > TTL;

  private prune() {
    for (const [id, a] of this.items) if (this.expired(a) || (a.status !== "pending" && this.now() - a.at > 60_000)) this.items.delete(id);
    while (this.items.size > MAX) this.items.delete(this.items.keys().next().value!);
  }
}
