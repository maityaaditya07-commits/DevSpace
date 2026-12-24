// DevSpace Extension API: extensions are lightweight JSON/JS-free manifests saved per account that can register
// custom commands, code snippets and status items without running untrusted code in DevSpace's origin.
import { useMemo } from "react";
import { readUser, useUserJson, writeUser } from "../store";
import type { Bindings } from "./keybindings";
import type { Snippet } from "./snippets";
import type { IdeTheme } from "./themes";

export type DevSpaceExtension = {
  id: string;
  name: string;
  version: string;
  description?: string;
  enabled: boolean;
  commands?: { id: string; category?: string; label: string; shell: string }[];
  snippets?: Snippet[];
  themes?: IdeTheme[];
  keys?: Bindings; // shortcuts, for a keymap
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

/** Throws when the browser has no room left, instead of losing the change quietly. */
export function saveExtensions(list: DevSpaceExtension[]) {
  const next = cleanExtensions(list);
  writeUser(KEY, next);
  if (JSON.stringify(readExtensions()) !== JSON.stringify(next)) throw new Error("There is no room left in this browser's storage. Remove an extension first.");
}

/** The shortcuts of the keymaps that are turned on. Your own shortcuts go on top. */
export const extensionKeys = (list: DevSpaceExtension[]): Bindings => Object.assign({}, ...list.filter((e) => e.enabled).map((e) => e.keys ?? {}));
