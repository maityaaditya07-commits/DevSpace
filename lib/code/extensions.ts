// DevSpace Extension API: extensions are lightweight JSON/JS-free manifests saved per account that can register
// custom commands, code snippets and status items without running untrusted code in DevSpace's origin.
import { useMemo } from "react";
import { readUser, useUserJson, writeUser } from "../store";
import type { Snippet } from "./snippets";

export type DevSpaceExtension = {
  id: string;
  name: string;
  version: string;
  description?: string;
  enabled: boolean;
  commands?: { id: string; category?: string; label: string; shell: string }[];
  snippets?: Snippet[];
};

const KEY = "ide-extensions";
const NONE: unknown[] = [];

export function cleanExtensions(raw: unknown): DevSpaceExtension[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((x): x is DevSpaceExtension => !!x && typeof x === "object" && typeof (x as DevSpaceExtension).id === "string" && typeof (x as DevSpaceExtension).name === "string");
}

export function useExtensions(): DevSpaceExtension[] {
  const raw = useUserJson<unknown[]>(KEY, NONE);
  return useMemo(() => cleanExtensions(raw), [raw]);
}

export function readExtensions(): DevSpaceExtension[] {
  return cleanExtensions(readUser<unknown[]>(KEY, []));
}

export function saveExtensions(list: DevSpaceExtension[]) {
  writeUser(KEY, cleanExtensions(list));
}
