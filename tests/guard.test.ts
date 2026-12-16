import assert from "node:assert/strict";
import { beforeEach, describe, test } from "node:test";
import { POST as chatPOST } from "../app/api/chat/route";
import { callerOf, crossSite, guard, LIMITS, protect, resetGuard, take } from "../lib/guard";
import { userIdOf } from "../lib/server-auth";
import { migrateConnections } from "../lib/connections";
import { streamChat, UsageLimitError } from "../lib/stream";

const req = (headers: Record<string, string> = {}, url = "http://devspace.test/api/chat") => new Request(url, { method: "POST", headers: { host: "devspace.test", ...headers } });

describe("server guard: limits and same-site check", () => {
  beforeEach(() => resetGuard());

  test("each caller gets its own allowance per window, and it frees up as time passes", () => {
    const max = LIMITS.image[0].max;
    for (let i = 0; i < max; i++) assert.equal(take("image", "1.1.1.1", 1000), null);
    const full = take("image", "1.1.1.1", 1000);
    assert.equal(full?.label, "minute");
    assert.ok(full!.retryAfterMs > 0 && full!.retryAfterMs <= 60_000);
    assert.equal(take("image", "2.2.2.2", 1000), null, "another caller is unaffected");
    assert.equal(take("chat", "1.1.1.1", 1000), null, "another kind is unaffected");
    assert.equal(take("image", "1.1.1.1", 1000 + 61_000), null, "a minute later the window has room again");
  });

  test("the daily window holds even when each minute is under its limit", () => {
    const [perMin, perDay] = LIMITS.image;
    let t = 0;
    for (let i = 0; i < perDay.max; i++) { assert.equal(take("image", "ip", t), null); if ((i + 1) % perMin.max === 0) t += 61_000; }
    assert.equal(take("image", "ip", t + 61_000)?.label, "day");
  });

  test("refusals are plain text with Retry-After and DevSpace's own marker", async () => {
    for (let i = 0; i < LIMITS.video[0].max; i++) assert.equal(guard(req(), "video", 0), null);
    const res = guard(req(), "video", 0)!;
    assert.equal(res.status, 429);
    assert.ok(Number(res.headers.get("retry-after")) > 0);
    assert.equal(res.headers.get("x-devspace-limit"), "video");
    assert.match(await res.text(), /limit for videos this hour\. Try again in/);
  });

  test("other sites' pages are refused; same-site pages and non-browser callers are not", () => {
    assert.equal(crossSite(req({ "sec-fetch-site": "cross-site" })), true);
    assert.equal(crossSite(req({ origin: "https://evil.example" })), true);
    assert.equal(crossSite(req({ origin: "http://devspace.test", "sec-fetch-site": "same-origin" })), false);
    assert.equal(crossSite(req({ origin: "https://app.devspace.test", "x-forwarded-host": "app.devspace.test" })), false, "behind a proxy");
    assert.equal(crossSite(req()), false, "no origin (curl, same-origin GET): allowed, still limited");
    assert.equal(guard(req({ origin: "https://evil.example" }), "chat")?.status, 403);
  });

  test("callers are told apart by the host's address headers", () => {
    assert.equal(callerOf(req({ "x-forwarded-for": "9.9.9.9, 10.0.0.1" })), "9.9.9.9");
    assert.equal(callerOf(req({ "x-real-ip": "8.8.8.8", "x-forwarded-for": "9.9.9.9" })), "8.8.8.8");
    assert.equal(callerOf(req()), "local");
  });

  test("the chat route refuses before spending anything once the limit is reached", async () => {
    let upstream = 0;
    const saved = globalThis.fetch;
    globalThis.fetch = (async () => { upstream++; return new Response("{}", { status: 500 }); }) as typeof fetch;
    try {
      for (let i = 0; i < LIMITS.chat[0].max; i++) take("chat", "5.5.5.5");
      const res = await chatPOST(new Request("http://devspace.test/api/chat", { method: "POST", headers: { host: "devspace.test", "x-forwarded-for": "5.5.5.5", "Content-Type": "application/json" }, body: JSON.stringify({ provider: "nvidia", model: "a/b", messages: [] }) }));
      assert.equal(res.status, 429);
      assert.equal(upstream, 0, "no provider was called");
    } finally {
      globalThis.fetch = saved;
    }
  });

  test("the chat client shows DevSpace's limit as such, so Auto doesn't switch models over it", async () => {
    const saved = globalThis.fetch;
    globalThis.fetch = (async () => new Response("You've reached DevSpace's limit for messages this minute. Try again in a minute.", { status: 429, headers: { "X-DevSpace-Limit": "chat", "Retry-After": "30" } })) as typeof fetch;
    try {
      const run = async () => { for await (const _ of streamChat({ model: { id: "a/b", label: "", provider: "nvidia", note: "" }, messages: [], conn: migrateConnections(null) })) void _; };
      await assert.rejects(run(), (e: unknown) => e instanceof UsageLimitError && /limit for messages this minute/.test((e as Error).message));
    } finally {
      globalThis.fetch = saved;
    }
  });

  test("with accounts on, every key-spending route needs a signed-in user, limited per account", async () => {
    const signedIn = async () => "user-1";
    const nobody = async () => null;
    const refused = (await protect(req(), "chat", { accounts: true, userId: nobody }))!;
    assert.equal(refused.status, 401);
    assert.equal(refused.headers.get("x-devspace-auth"), "signin");
    assert.match(await refused.text(), /Sign in to use DevSpace/);
    assert.equal(await protect(req(), "chat", { accounts: true, userId: signedIn }), null);
    for (let i = 1; i < LIMITS.chat[0].max; i++) await protect(req({ "x-forwarded-for": `10.0.0.${i}` }), "chat", { accounts: true, userId: signedIn, now: 0 });
    assert.equal((await protect(req({ "x-forwarded-for": "10.9.9.9" }), "chat", { accounts: true, userId: signedIn, now: 0 }))?.status, 429, "changing address doesn't reset an account's allowance");
    assert.equal(await protect(req(), "chat", { accounts: true, userId: async () => "user-2", now: 0 }), null, "another account has its own");
    assert.equal((await protect(req({ origin: "https://evil.example" }), "chat", { accounts: true, userId: signedIn }))?.status, 403, "the same-site check comes first");
  });

  test("without accounts (local use) the routes keep working, limited per address", async () => {
    assert.equal(await protect(req(), "chat", { accounts: false }), null);
  });

  test("no session cookie, or a forged one, is nobody", async () => {
    assert.equal(await userIdOf(req()), null, "accounts not configured in tests");
    assert.equal(await userIdOf(req({ cookie: "sb-x-auth-token=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhdHRhY2tlciJ9.c2ln" })), null);
  });

  test("the chat client asks the user to sign in again instead of blaming the key", async () => {
    const saved = globalThis.fetch;
    globalThis.fetch = (async () => new Response("Sign in to use DevSpace.", { status: 401, headers: { "X-DevSpace-Auth": "signin" } })) as typeof fetch;
    try {
      const run = async () => { for await (const _ of streamChat({ model: { id: "a/b", label: "", provider: "nvidia", note: "" }, messages: [], conn: migrateConnections(null) })) void _; };
      await assert.rejects(run(), /Sign in to use DevSpace/);
    } finally {
      globalThis.fetch = saved;
    }
  });
});
