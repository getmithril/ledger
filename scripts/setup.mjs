#!/usr/bin/env node
//
// One command from an empty checkout to books on screen.
//
// The README describes three steps — start the engine, get a key, open the UI —
// and the third is the one that gets dropped. Not because it is hard, but
// because by then the API answers and the job looks done. That is a reading
// failure no amount of prose fixes: something working to a goal stops when the
// goal appears met. So the three steps are one command, and the command is not
// finished until a browser can show the books.
//
// Nothing here is required. Every step is a thing you can do by hand, in the
// order the README gives, and this file exists only so that "set it up" cannot
// end two thirds of the way through.
//
// It refuses rather than overwrites. A checkout that already has a deployment
// or a configured `web/` is one where the interesting state is the state
// already there.

import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const webDir = join(root, "web");
const rootEnv = join(root, ".env.local");
const webEnv = join(webDir, ".env.local");

const children = [];
let shuttingDown = false;

function log(step, message) {
  process.stdout.write(`\x1b[1m${step}\x1b[0m ${message}\n`);
}

function fail(message, hint) {
  process.stderr.write(`\n\x1b[31m✖\x1b[0m ${message}\n`);
  if (hint) process.stderr.write(`  ${hint}\n`);
  shutdown(1);
}

/**
 * Parse a dotenv file into an object.
 *
 * Deliberately not a dependency: this reads two files we write ourselves, and
 * the setup script for a project whose selling point is "no account, no
 * container" should not need an install to run.
 */
function readEnv(file) {
  if (!existsSync(file)) return {};
  const out = {};
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (m) out[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
  return out;
}

/** Run a child to completion, inheriting stdio. Rejects on a non-zero exit. */
function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: "inherit", ...options });
    child.on("error", reject);
    child.on("exit", (code) =>
      code === 0 ? resolve() : reject(new Error(`${command} ${args.join(" ")} exited ${code}`)),
    );
  });
}

/**
 * Start a long-running child and keep it for shutdown.
 *
 * Its output is prefixed rather than swallowed, because when this goes wrong it
 * goes wrong inside one of these two processes and a silent script would leave
 * nothing to read.
 */
function start(label, command, args, options = {}) {
  const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], ...options });
  children.push({ label, child });
  const prefix = `\x1b[2m${label} │\x1b[0m `;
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
  child.on("exit", (code) => {
    if (!shuttingDown && code !== 0) fail(`${label} exited (${code}).`);
  });
  return child;
}

/** Poll until `check` returns truthy, or give up. */
async function waitFor(what, check, { timeoutMs = 180_000, everyMs = 500 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const result = await check();
    if (result) return result;
    if (Date.now() > deadline) fail(`Timed out waiting for ${what}.`);
    await new Promise((r) => setTimeout(r, everyMs));
  }
}

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const { child } of children) child.kill("SIGINT");
  process.exit(code);
}

process.on("SIGINT", () => {
  process.stdout.write("\n");
  log("stopping", "backend and web server");
  shutdown(0);
});
process.on("SIGTERM", () => shutdown(0));

// ── 1. The engine ─────────────────────────────────────────────────────────────

// CONVEX_AGENT_MODE=anonymous only decides the FIRST run — it skips the login
// prompt and runs the backend locally. Once .env.local names a deployment that
// deployment wins, which is why an already-configured checkout is left alone.
const existingDeployment = readEnv(rootEnv).CONVEX_DEPLOYMENT;
if (existingDeployment) {
  log("1/3", `using the deployment already in .env.local (${existingDeployment})`);
} else {
  log("1/3", "starting a local backend — no account, no container");
}

if (!existsSync(join(root, "node_modules"))) {
  log("1/3", "installing dependencies");
  await run("npm", ["install"], { cwd: root });
}

start("convex", "npx", ["convex", "dev"], {
  cwd: root,
  env: { ...process.env, CONVEX_AGENT_MODE: "anonymous" },
});

// The ports are chosen at startup from whatever is free, so the URL is read out
// of the file the CLI writes rather than assumed.
const ledgerUrl = await waitFor("the backend to write .env.local", () => {
  const url = readEnv(rootEnv).CONVEX_SITE_URL;
  return url && url.length > 0 ? url : null;
});

await waitFor(`${ledgerUrl}/v1/discover to answer`, async () => {
  try {
    const response = await fetch(`${ledgerUrl}/v1/discover`);
    return response.ok;
  } catch {
    return false;
  }
});
log("1/3", `API is up at ${ledgerUrl}`);

// ── 2. A key ──────────────────────────────────────────────────────────────────

// Reused when web/ already holds one, because a key is shown exactly once: only
// a hash of it is stored, so bootstrapping a second organization would strand
// the books of the first behind a key nobody has.
const existingWebEnv = readEnv(webEnv);
let apiKey = existingWebEnv.LEDGER_API_KEY;

if (apiKey) {
  log("2/3", "reusing the key already in web/.env.local");
} else {
  const name = process.env.LEDGER_ORG_NAME || "My books";
  const response = await fetch(`${ledgerUrl}/v1/bootstrap`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok || !body?.api_key) {
    fail(
      `POST /v1/bootstrap answered HTTP ${response.status}.`,
      body?.error?.message ?? "The backend is running but would not create an organization.",
    );
  }
  apiKey = body.api_key;
  log("2/3", `organization "${name}" created — its key is going into web/.env.local`);
}

// ── 3. The screen ─────────────────────────────────────────────────────────────

// The KEY is what decides the mode (`web/next.config.mjs`), so it is what this
// checks: a `web/.env.local` without one is configured for the accounts shape,
// where each person's key is minted at sign-up instead.
if (existsSync(webEnv) && !existingWebEnv.LEDGER_API_KEY) {
  fail(
    "web/.env.local exists but has no LEDGER_API_KEY, so it is configured for accounts mode.",
    "That is the team shape and this script sets up the solo one. See web/README.md.",
  );
}

if (!existsSync(webEnv)) {
  writeFileSync(webEnv, `LEDGER_URL=${ledgerUrl}\nLEDGER_API_KEY=${apiKey}\n`);
} else if (existingWebEnv.LEDGER_URL !== ledgerUrl) {
  // Left alone on purpose: it points at a different Ledger, and picking for
  // them would silently swap which books the screen shows.
  log("3/3", `web/.env.local points at ${existingWebEnv.LEDGER_URL}, not ${ledgerUrl} — leaving it`);
}

if (!existsSync(join(webDir, "node_modules"))) {
  log("3/3", "installing the web dependencies");
  await run("npm", ["install"], { cwd: webDir });
}

log("3/3", "starting the UI");
const web = start("web", "npm", ["run", "dev"], { cwd: webDir });

// Next prints the address it actually bound, which is not always 3000 — it
// takes PORT, and refuses outright if another dev server already has this
// directory. Read it rather than announcing one that might be wrong. The
// listener goes on before the wait, or the line it is waiting for is gone by
// the time it is listening.
let webAddress = null;
web.stdout.on("data", (chunk) => {
  const m = /(https?:\/\/localhost:\d+)/.exec(String(chunk));
  if (m && !webAddress) webAddress = m[1];
});

const address = await waitFor("the UI to come up", () => webAddress, { timeoutMs: 120_000 });
process.stdout.write(
  `\n\x1b[32m✔\x1b[0m Ledger is running.\n` +
    `  API   ${ledgerUrl}/v1\n` +
    `  Books ${address}\n\n` +
    `  This mode has no authentication — anyone who can open that page can read\n` +
    `  these books, which is why both halves are on loopback.\n\n` +
    `  Ctrl-C stops both.\n`,
);
