// Reopening a recent project: the folder may have been removed from the service's approved list since; it is then
// approved again by its path (the user clicked it), or forgotten if it no longer exists.
import type { LocalClient } from "../local/client";
import type { RootInfo } from "@/local/protocol";
import { forgetRecent, type Recent } from "./folders";

export async function resolveRecent(client: LocalClient, r: Recent): Promise<RootInfo> {
  const roots = await client.roots();
  const known = roots.find((x) => x.id === r.rootId) ?? roots.find((x) => x.path === r.path);
  if (known) return known;
  try {
    return await client.approve(r.path);
  } catch (e) {
    forgetRecent(r.path);
    throw new Error(`${r.path} can't be opened any more (${(e as Error).message}). It was removed from Recent.`);
  }
}
