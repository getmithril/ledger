#!/usr/bin/env node
//
// Everything this project runs, in one terminal.
//
// Two long-running processes, and neither is optional:
//
//   engine   `convex dev` at the root — the Ledger. Accounts, organizations
//            and books all live here; `web/` has no deployment of its own.
//   web      `next dev` in web/ — the screens.
//
// IT USED TO BE THREE. The app kept a second Convex deployment for sign-ins and
// for the per-organization keys it held to reach this one. Identity moved to
// the Ledger, which is what removed both, and there is nothing left in `web/`
// for a Convex process to serve.
//
// WHICH SHAPE IS DERIVED, not asked: a `LEDGER_API_KEY` in `web/.env.local`
// means solo — one key, one person, no accounts. Anything else is the accounts
// shape. The difference no longer changes what runs, only what the screens do.
//
// `setup.mjs` is the first-run script — it bootstraps an organization and
// writes the env. This is the every-morning one: it starts what is there and
// changes nothing.
//
// Ctrl-C stops all of them together, which is the whole point.

import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const webDir = join(root, "web");

const children = [];
let shuttingDown = false;

function log(label, message) {
  process.stdout.write(`\x1b[1m${label}\x1b[0m ${message}\n`);
}

function fail(message, hint) {
  process.stderr.write(`\n\x1b[31m✖\x1b[0m ${message}\n`);
  if (hint) process.stderr.write(`  ${hint}\n`);
  shutdown(1);
}

/** Parse a dotenv file. Not a dependency, for the same reason as in setup.mjs:
 *  these are two files we write ourselves. */
function readEnv(file) {
  if (!existsSync(file)) return {};
  const out = {};
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (m) out[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
  return out;
}

/**
 * Start one process and keep it for shutdown.
 *
 * Output is prefixed and interleaved rather than cleared or boxed: the reason
 * to run these together is to see the Convex push error and the Next.js compile
 * error in the same scroll, in the order they happened.
 */
function start(label, command, args, options = {}) {
  const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], ...options });
  children.push({ label, child });
  const prefix = `\x1b[2m${label.padEnd(8)} │\x1b[0m `;
  for (const stream of [child.stdout, child.stderr]) {
    let buffered = "";
    stream.setEncoding("utf8");
    stream.on("data", (chunk) => {
      buffered += chunk;
      const lines = buffered.split("\n");
      buffered = lines.pop() ?? "";
      for (const line of lines) if (line.trim()) process.stdout.write(prefix + line + "\n");
    });
  }
  child.on("error", (e) => fail(`Couldn't start ${label}: ${e.message}`));
  child.on("exit", (code) => {
    // One dying takes the rest with it. A half-running stack is the state this
    // script exists to prevent, and leaving two processes up after the third
    // died just means the next error is somewhere else.
    if (shuttingDown) return;
    if (code === 0) log(label, "exited.");
    else process.stderr.write(`\n\x1b[31m✖\x1b[0m ${label} exited (${code}).\n`);
    shutdown(code ?? 0);
  });
  return child;
}

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const { child } of children) child.kill("SIGINT");
  // The children are given a moment to stop on their own — a Convex backend
  // killed mid-write is a backend that spends the next start recovering.
  setTimeout(() => process.exit(code), 300).unref();
}

process.on("SIGINT", () => {
  process.stdout.write("\n");
  log("stopping", `${children.map((c) => c.label).join(", ")}`);
  shutdown(0);
});
process.on("SIGTERM", () => shutdown(0));

// ── what to run ───────────────────────────────────────────────────────────────

if (!existsSync(join(webDir, "node_modules"))) {
  fail(
    "web/node_modules is missing.",
    "Run `npm install` in web/ first, or `npm run setup` for the whole thing.",
  );
}

const solo = Boolean(readEnv(join(webDir, ".env.local")).LEDGER_API_KEY);

// The package manager the web app is actually using. Somebody who runs `bun
// dev` has a bun.lock; running `npm run dev` for them would resolve a different
// tree and, worse, silently work most of the time.
const webRunner = existsSync(join(webDir, "bun.lock")) || existsSync(join(webDir, "bun.lockb"))
  ? "bun"
  : "npm";

log("dev", solo ? "solo — engine + web, no accounts" : "accounts — engine + web");

start("engine", "npx", ["convex", "dev"], { cwd: root });
start("web", webRunner, ["run", "dev"], { cwd: webDir });
