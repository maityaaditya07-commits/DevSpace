// `npm test` runs the TypeScript sources directly with Node's built-in runner (Node strips the types).
// The hook below resolves the extensionless and "@/" imports that the Next.js bundler normally handles.
import { register } from "node:module";

register("./resolve.mjs", import.meta.url);
