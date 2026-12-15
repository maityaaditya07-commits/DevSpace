import { connection } from "next/server";
import { BUILTIN_MODELS } from "@/lib/models";
import { checkHealth, nvidiaBase, nvidiaCatalog, serverNvidiaKey } from "@/lib/nvidia";

const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";

/**
 * Which of the server's models answer right now. Each model gets one tiny request (one output token), and the
 * answer is kept for 30 minutes, so opening the app many times costs no more. Fixed hosts and the server's own
 * keys only; the keys never leave the server. Your own connections are checked in your browser instead.
 */
export async function GET() {
  await connection();
  const nvidiaKey = serverNvidiaKey();
  const geminiKey = process.env.GEMINI_API_KEY?.trim() ?? "";
  const jobs: { id: string; url: string; key: string }[] = [];
  if (geminiKey) for (const m of BUILTIN_MODELS) if (m.provider === "gemini") jobs.push({ id: m.id, url: GEMINI_URL, key: geminiKey });
  if (nvidiaKey) {
    const catalog = await nvidiaCatalog(nvidiaKey);
    const ids = new Set([...catalog, ...BUILTIN_MODELS.filter((m) => m.provider === "nvidia").map((m) => m.id)]);
    for (const id of ids) jobs.push({ id, url: `${nvidiaBase()}/chat/completions`, key: nvidiaKey });
  }
  const status = await checkHealth(jobs);
  return Response.json({ status }, { headers: { "Cache-Control": "no-store" } });
}
