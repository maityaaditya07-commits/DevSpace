import { protect } from "@/lib/guard";
import { MediaError } from "@/lib/media";
import { cancelVideo, jobStatus, startVideo, takeVideo } from "@/lib/video";

const ID = /^[0-9a-f-]{36}$/;

/** Starts a video job: { option, prompt, image? (data URL for image-to-video) } → the job's status. */
export async function POST(req: Request) {
  const refused = await protect(req, "video");
  if (refused) return refused;
  const body = (await req.json().catch(() => null)) as { option?: unknown; prompt?: unknown; image?: unknown } | null;
  if (!body || typeof body.option !== "string" || typeof body.prompt !== "string" || (body.image != null && typeof body.image !== "string")) return new Response("Bad request", { status: 400 });
  try {
    return Response.json(startVideo({ option: body.option, prompt: body.prompt, image: (body.image as string | null) ?? null }));
  } catch (e) {
    if (e instanceof MediaError) return new Response(e.message, { status: e.status });
    return new Response("Could not start the video.", { status: 500 });
  }
}

/** ?id= → status; ?id=&file=1 → the finished clip (once). */
export async function GET(req: Request) {
  const u = new URL(req.url);
  const id = u.searchParams.get("id") ?? "";
  if (!ID.test(id)) return new Response("Bad request", { status: 400 });
  if (u.searchParams.get("file")) {
    const v = takeVideo(id);
    return v ? new Response(v.bytes as unknown as BodyInit, { headers: { "Content-Type": v.type, "Cache-Control": "no-store" } }) : new Response("Not ready", { status: 404 });
  }
  const s = jobStatus(id);
  return s ? Response.json(s, { headers: { "Cache-Control": "no-store" } }) : new Response("No such job (it may have expired)", { status: 404 });
}

export async function DELETE(req: Request) {
  const id = new URL(req.url).searchParams.get("id") ?? "";
  if (!ID.test(id)) return new Response("Bad request", { status: 400 });
  return Response.json({ cancelled: cancelVideo(id) });
}
