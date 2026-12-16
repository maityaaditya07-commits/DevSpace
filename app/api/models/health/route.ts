import { protect } from "@/lib/guard";
import { connection } from "next/server";
import { BUILTIN_MODELS, GEMMA_MODELS } from "@/lib/models";
import { cloudById, cloudCatalog, openRouterTwin } from "@/lib/cloud";
import { checkHealth, nvidiaBase, nvidiaCatalog, serverNvidiaKey } from "@/lib/nvidia";

const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";

/**
 * Which of the server's models answer right now. Each model gets one tiny request (one output token), and the
 * answer is kept for 30 minutes, so opening the app many times costs no more. Fixed hosts and the server's own
 * keys only; the keys never leave the server. Your own connections are checked in your browser instead.
 */
export async function GET(req: Request) {
  await connection();
  const refused = await protect(req, "health");
  if (refused) return refused;
  const nvidiaKey = serverNvidiaKey();
  const geminiKey = process.env.GEMINI_API_KEY?.trim() ?? "";
  const jobs: { id: string; url: string; key: string }[] = [];
  if (geminiKey) for (const m of [...BUILTIN_MODELS, ...GEMMA_MODELS]) if (m.provider === "gemini") jobs.push({ id: m.id, url: GEMINI_URL, key: geminiKey });
  if (nvidiaKey) {
    const catalog = await nvidiaCatalog(nvidiaKey);
    const ids = new Set([...catalog, ...BUILTIN_MODELS.filter((m) => m.provider === "nvidia").map((m) => m.id)]);
    for (const id of ids) jobs.push({ id, url: `${nvidiaBase()}/chat/completions`, key: nvidiaKey });
  }
  const status = await checkHealth(jobs);
  // An NVIDIA model that NVIDIA can't serve right now, but OpenRouter can (the chat route then fails over to it):
  // it still works for users, so it isn't dimmed. Its backup is checked the same way, with one token.
  const orKey = process.env.OPENROUTER_API_KEY?.trim() || "";
  if (orKey) {
    const orIds = (await cloudCatalog(cloudById("openrouter")!, orKey)).map((m) => m.id);
    const backups = Object.entries(status)
      .filter(([id, h]) => h.state === "down" && openRouterTwin(id, orIds))
      .map(([id]) => ({ id: `openrouter:${openRouterTwin(id, orIds)}`, url: "https://openrouter.ai/api/v1/chat/completions", key: orKey, model: openRouterTwin(id, orIds)!, nvidiaId: id }));
    const backupHealth = await checkHealth(backups.map((b) => ({ id: b.id, url: b.url, key: b.key, model: b.model })));
    for (const b of backups) {
      if (backupHealth[b.id]?.state === "ok") status[b.nvidiaId] = { state: "ok", reason: `NVIDIA: ${status[b.nvidiaId].reason}; served through OpenRouter`, checkedAt: backupHealth[b.id].checkedAt };
    }
  }
  return Response.json({ status }, { headers: { "Cache-Control": "no-store" } });
}
