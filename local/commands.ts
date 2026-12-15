// Command classification and the agent's command policy. Pure functions shared by the local service (which
// enforces them) and the browser (which uses them to decide when to show an approval prompt).

export type CommandClass = "read" | "dev" | "network" | "install" | "destructive" | "system" | "publish" | "secrets" | "admin";
export const CLASS_ORDER: CommandClass[] = ["read", "dev", "network", "install", "destructive", "system", "publish", "secrets", "admin"];
export const CLASS_LABEL: Record<CommandClass, string> = {
  read: "Reads the project",
  dev: "Runs project code or tools",
  network: "Uses the network",
  install: "Downloads and installs packages",
  destructive: "Deletes or discards work",
  system: "Changes things outside the project",
  publish: "Publishes or deploys",
  secrets: "Can reveal credentials or secrets",
  admin: "Needs administrator rights",
};

export type Classified = { cls: CommandClass; reason: string };

const READ = new Set(["ls", "cat", "head", "tail", "wc", "grep", "rg", "ag", "tree", "pwd", "echo", "printf", "which", "type", "file", "stat", "du", "df", "diff", "cmp", "date", "whoami", "uname", "sort", "uniq", "cut", "tr", "jq", "less", "more", "basename", "dirname", "realpath", "true", "false", "test", "[", "cd", "nl", "column", "hostname"]);
const DEV = new Set(["node", "deno", "bun", "python", "python3", "ruby", "php", "java", "javac", "go", "cargo", "rustc", "make", "cmake", "tsc", "eslint", "prettier", "jest", "vitest", "mocha", "pytest", "ruff", "black", "mypy", "touch", "mkdir", "cp", "mv", "ln", "tee", "sed", "awk", "xargs", "tar", "zip", "unzip", "gzip", "gunzip", "dotnet", "swift", "gradle", "mvn", "sleep"]);
const NETWORK = new Set(["curl", "wget", "ssh", "scp", "sftp", "rsync", "nc", "ncat", "telnet", "ftp", "ping", "dig", "nslookup", "http", "https"]);
const SYSTEM = new Set(["brew", "apt", "apt-get", "yum", "dnf", "pacman", "port", "snap", "kill", "killall", "pkill", "open", "xdg-open", "osascript", "xattr", "launchctl", "systemctl", "service", "crontab", "defaults", "scutil", "networksetup", "pmset", "softwareupdate", "chsh", "chown", "chmod", "chgrp", "ufw", "iptables"]);
const ADMIN = new Set(["sudo", "su", "doas", "pkexec", "mkfs", "diskutil", "dd", "fdisk", "parted", "shutdown", "reboot", "halt", "poweroff", "visudo", "passwd", "useradd", "userdel", "usermod", "csrutil", "spctl", "nvram", "kextload"]);
const SECRET_CMDS = new Set(["env", "printenv", "security", "op", "pass", "gpg", "keychain", "secret-tool", "vault"]);
const SECRET_PATH = /(^|[\s"'=/])(~\/)?(\.ssh|\.aws|\.gnupg|\.kube|\.docker|\.azure|\.netrc|\.npmrc|\.pypirc|\.git-credentials|id_(rsa|ed25519|ecdsa|dsa)|\.env(?!\.(example|sample|template))(\.[\w.-]+)?|credentials(\.json)?|[\w-]+\.(pem|key|p12|pfx))(\b|$)/i;
const PACKAGE_MANAGERS = new Set(["npm", "pnpm", "yarn", "bun", "pip", "pip3", "poetry", "uv", "gem", "cargo", "go", "composer", "conda"]);
const INSTALL_VERBS = new Set(["install", "i", "add", "ci", "update", "upgrade", "up", "remove", "rm", "uninstall", "un", "dlx", "create", "init", "sync", "get", "require"]);

const rank = (c: CommandClass) => CLASS_ORDER.indexOf(c);
const max = (a: Classified, b: Classified) => (rank(b.cls) > rank(a.cls) ? b : a);

function words(segment: string): string[] {
  return [...segment.matchAll(/"((?:\\.|[^"])*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
}

function classifySegment(segment: string): Classified {
  let argv = words(segment.trim());
  while (argv.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(argv[0])) argv = argv.slice(1); // VAR=value cmd
  if (["time", "nohup", "exec", "command", "builtin", "nice"].includes(argv[0])) argv = argv.slice(1);
  if (!argv.length) return { cls: "read", reason: "empty" };
  const cmd = argv[0].split("/").pop()!;
  const args = argv.slice(1);
  const sub = args.find((a) => !a.startsWith("-")) ?? "";
  const text = argv.join(" ");

  if (ADMIN.has(cmd)) return { cls: "admin", reason: `${cmd} needs administrator rights` };
  if (SECRET_CMDS.has(cmd) || (cmd === "set" && !args.length) || (cmd === "export" && (args[0] === "-p" || !args.length))) return { cls: "secrets", reason: `${cmd} can print secrets` };
  if (SECRET_PATH.test(" " + args.join(" "))) return { cls: "secrets", reason: "touches a credentials file" };
  if (cmd === "gh" && /^auth\b/.test(args.join(" "))) return { cls: "secrets", reason: "gh auth can print tokens" };
  if (cmd === "git" && /\bconfig\b.*\b(credential|token|password)/i.test(text)) return { cls: "secrets", reason: "reads git credentials" };
  if (/^(npm|pnpm|yarn)$/.test(cmd) && /^(token|login|adduser|whoami)$/.test(sub)) return { cls: "secrets", reason: `${cmd} ${sub} handles account tokens` };

  // Publishing and deploying.
  if (cmd === "git" && sub === "push") return { cls: "publish", reason: "git push publishes commits" };
  if (/^(npm|pnpm|yarn|cargo|gem|twine|poetry)$/.test(cmd) && /^(publish|upload|release)$/.test(sub)) return { cls: "publish", reason: `${cmd} ${sub} publishes a package` };
  if (/^(vercel|netlify|firebase|fly|flyctl|heroku|wrangler|amplify|railway|surge|terraform|pulumi|kubectl|helm|serverless|sls)$/.test(cmd)) {
    if (/^(deploy|apply|destroy|delete|publish|up|push|release)$/.test(sub) || args.includes("--prod")) return { cls: "publish", reason: `${cmd} ${sub} deploys or changes live infrastructure` };
    return { cls: "network", reason: `${cmd} talks to a hosted service` };
  }
  if (cmd === "gh") return /^(pr|release|repo|issue|gist|workflow|secret|api)$/.test(sub) && !/^(list|view|status|diff|checks)$/.test(args[1] ?? "") ? { cls: "publish", reason: `gh ${sub} changes things on GitHub` } : { cls: "network", reason: "gh talks to GitHub" };
  if (cmd === "docker" && /^(push|login)$/.test(sub)) return { cls: "publish", reason: `docker ${sub}` };

  // Destructive.
  if (cmd === "rm" || cmd === "rmdir" || cmd === "shred" || cmd === "truncate" || cmd === "unlink") return { cls: "destructive", reason: `${cmd} deletes files` };
  if (cmd === "find" && args.some((a) => a === "-delete" || a === "-exec" || a === "-execdir")) return { cls: "destructive", reason: "find with -delete or -exec" };
  if (cmd === "git") {
    if (sub === "reset" && args.includes("--hard")) return { cls: "destructive", reason: "git reset --hard discards work" };
    if (sub === "clean") return { cls: "destructive", reason: "git clean deletes untracked files" };
    if ((sub === "checkout" || sub === "restore") && (args.includes(".") || args.includes("--"))) return { cls: "destructive", reason: `git ${sub} can discard changes` };
    if (sub === "branch" && args.some((a) => a === "-D" || a === "--delete")) return { cls: "destructive", reason: "deletes a branch" };
    if (sub === "stash" && /^(drop|clear)$/.test(args[1] ?? "")) return { cls: "destructive", reason: "drops stashed work" };
    if (/^(clone|fetch|pull|ls-remote|submodule)$/.test(sub)) return { cls: "network", reason: `git ${sub} uses the network` };
    if (/^(status|log|diff|show|branch|remote|rev-parse|blame|describe|tag|shortlog|ls-files|grep|config)$/.test(sub) && !(sub === "config" && args.length > 1 && !args.includes("--get") && !args.includes("--list"))) return { cls: "read", reason: `git ${sub}` };
    return { cls: "dev", reason: `git ${sub || ""}`.trim() };
  }

  // Packages.
  if (cmd === "npx" || cmd === "bunx" || cmd === "pnpx" || cmd === "uvx") return { cls: "install", reason: `${cmd} may download and run a package` };
  if (PACKAGE_MANAGERS.has(cmd)) {
    if (args.includes("-g") || args.includes("--global") || (cmd.startsWith("pip") && args.includes("--user"))) return { cls: "system", reason: "installs globally" };
    if (INSTALL_VERBS.has(sub) || (cmd === "yarn" && !sub)) return { cls: "install", reason: `${cmd} ${sub || "install"} downloads packages` };
    if (/^(--version|-v|ls|list|view|info|outdated|why|config)$/.test(sub) || args[0] === "--version") return { cls: "read", reason: `${cmd} ${sub}` };
    if (cmd === "go" && /^(build|test|run|vet|fmt)$/.test(sub)) return { cls: "dev", reason: `go ${sub}` };
    return { cls: "dev", reason: `${cmd} ${sub}`.trim() };
  }
  if (cmd === "pip" || cmd === "python" || cmd === "python3") {
    if (args[0] === "-m" && /^pip$/.test(args[1] ?? "") && /^(install|uninstall)$/.test(args[2] ?? "")) return { cls: "install", reason: "pip installs packages" };
  }

  if (SYSTEM.has(cmd)) return { cls: "system", reason: `${cmd} affects the system or other programs` };
  if (NETWORK.has(cmd)) return { cls: "network", reason: `${cmd} uses the network` };
  if (cmd === "sed" && args.some((a) => /^-i/.test(a))) return { cls: "dev", reason: "edits files in place" };
  if (cmd === "find") return { cls: "read", reason: "find" };
  if (READ.has(cmd)) return { cls: "read", reason: cmd };
  if (DEV.has(cmd)) return { cls: "dev", reason: cmd };
  return { cls: "dev", reason: `${cmd} (not recognised; treated as running project code)` };
}

/** The most consequential class across every part of the line (&&, ||, ;, |, subshells). */
export function classify(command: string): Classified {
  let out: Classified = { cls: "read", reason: "empty" };
  if (/\|\s*(sudo\s+)?(sh|bash|zsh|dash|fish|python3?|node|perl|ruby)\b(?!\s+\S+\.\w+)/.test(command)) out = max(out, { cls: "system", reason: "pipes downloaded or generated code into a shell" });
  if (/(^|[^\d&])>{1,2}\s*["']?(~|\/(?!dev\/null))/.test(command)) out = max(out, { cls: "system", reason: "writes to a file outside the project" });
  if (/(^|[^\d&])>{1,2}\s*["']?\.\.\//.test(command)) out = max(out, { cls: "system", reason: "writes to a file outside the project" });
  if (/(^|[^\d&>])>{1,2}(?!&)\s*["']?(?!\/dev\/null)[^\s&|;]/.test(command)) out = max(out, { cls: "dev", reason: "writes a file" });
  const inner = [...command.matchAll(/\$\(([^()]*)\)|`([^`]*)`/g)].map((m) => m[1] ?? m[2]);
  for (const part of [command, ...inner].flatMap((c) => c.split(/&&|\|\||;|\||\n|&(?!>)/))) {
    if (part.trim()) out = max(out, classifySegment(part.replace(/\$\([^()]*\)|`[^`]*`/g, " ").replace(/[()]/g, " ")));
  }
  return out;
}
