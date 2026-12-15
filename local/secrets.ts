// Credential-file patterns, shared by the local service (which enforces them) and the browser (which never sends
// such files to a model). No Node APIs here.

// Files that commonly hold credentials. The agent (the model's tools) may not read or write them.
const SECRET_NAMES = [
  /^\.env(\.(?!example$|sample$|template$|dist$)[\w.-]+)?$/i,
  /\.(pem|key|p12|pfx|jks|keystore|ppk|kdbx)$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i,
  /^\.(npmrc|netrc|pypirc|pgpass|git-credentials)$/i,
  /^(credentials|secrets?)(\.(json|ya?ml|toml|ini))?$/i,
  /^service[-_]?account.*\.json$/i,
];
const SECRET_DIRS = new Set([".ssh", ".gnupg", ".aws", ".azure", ".kube", ".docker"]);

export function isSensitive(rel: string, deny: string[] = []): boolean {
  const parts = rel.split("/");
  const name = parts[parts.length - 1] ?? "";
  if (parts.some((p) => SECRET_DIRS.has(p) || matchesName(p, deny))) return true;
  if (parts[0] === ".git" && parts[1] === "config") return true; // remotes can carry tokens
  return SECRET_NAMES.some((re) => re.test(name));
}

/** "node_modules" matches that name exactly; "*.log" matches the extension. */
export function matchesName(name: string, patterns: string[]): boolean {
  return patterns.some((p) => (p.startsWith("*.") ? name.endsWith(p.slice(1)) : name === p));
}
