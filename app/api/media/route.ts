import { connection } from "next/server";
import { crossSite, protect } from "@/lib/guard";
import { createImage, createMedia, MediaError, mediaOptions, providerById } from "@/lib/media";

/** What can be created on this server (never the keys). */
export async function GET(req: Request) {
  await connection();
  if (crossSite(req)) return new Response("Requests from other sites are not allowed.", { status: 403 });
  return Response.json({ options: mediaOptions() }, { headers: { "Cache-Control": "no-store" } });
}

/** Creates one image or speech clip with a free service, and returns the file itself. */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { option?: unknown; prompt?: unknown; voice?: unknown } | null;
  if (!body || typeof body.option !== "string" || typeof body.prompt !== "string") return new Response("Bad request", { status: 400 });
  const refused = await protect(req, providerById(body.option)?.capabilities.includes("image") ? "image" : "speech");
  if (refused) return refused;
  try {
    if (providerById(body.option)?.capabilities.includes("image")) {
      const { bytes, type, by } = await createImage({ option: body.option, prompt: body.prompt }, { signal: req.signal });
      return new Response(bytes as unknown as BodyInit, { headers: { "Content-Type": type, "Cache-Control": "no-store", "X-DevSpace-By": encodeURIComponent(by) } });
    }
    const { bytes, type } = await createMedia({ option: body.option, prompt: body.prompt, voice: typeof body.voice === "string" ? body.voice : undefined }, { signal: req.signal });
    return new Response(bytes as unknown as BodyInit, { headers: { "Content-Type": type, "Cache-Control": "no-store" } });
  } catch (e) {
    if (req.signal.aborted) return new Response(null, { status: 499 });
    if (e instanceof MediaError) return new Response(e.message, { status: e.status });
    const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
    return new Response(timedOut ? "The service took too long. Try again." : "Could not reach the service.", { status: timedOut ? 504 : 502 });
  }
}
