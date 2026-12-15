import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);

/** Node module resolve hook: "@/x" maps to the project root, and "./x" tries x.ts, x.tsx and x/index.ts. */
export async function resolve(specifier, context, next) {
  let target = specifier.startsWith("@/") ? new URL(specifier.slice(2), root).href : specifier;
  const relative = target.startsWith(".") || target.startsWith("file:");
  if (relative && !/\.(c|m)?(j|t)sx?$|\.json$/.test(target)) {
    const base = new URL(target, context.parentURL).href;
    for (const ext of [".ts", ".tsx", "/index.ts"]) {
      if (existsSync(fileURLToPath(base + ext))) {
        target = base + ext;
        break;
      }
    }
  }
  return next(target, context);
}
