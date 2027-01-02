import fs from "node:fs";
import path from "node:path";
import { formatErrorForUser } from "../daemon/error-handling.js";

const DEFAULT_BASE_URL = process.env.AGENT_PLATFORM_URL || "http://127.0.0.1:4097";

type Json = Record<string, unknown>;

function out(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

function usage(): string {
  return `agentos - quarterdeck CLI

Usage:
  agentos daemon status
  agentos run "<prompt>" [--project <path>] [--agent <name>] [--model provider/model] [--wait]
  agentos task list [--project <path>] [--status <status>]
  agentos task show <id>
  agentos task cancel <id>
  agentos task retry <id>
  agentos projects sync [--id <projectId>]
  agentos logs [--level debug|info|warn|error] [--since 24h] [--scope <prefix>] [--q <text>] [--limit <n>]
  agentos logs export [--out <path>] [same filters as logs]
  agentos bugfix "<description>" [--title <title>] [--since 24h] [--level warn] [--project <path>] [--agent <name>] [--no-pr] [--wait]
  agentos usage
  agentos alerts
  agentos ui
  agentos help

Time filters accept durations (24h, 7d, 45m, 30s, 500ms) or epoch milliseconds.
The logs --level flag is a minimum severity (warn returns warn + error).

Environment:
  AGENT_PLATFORM_URL  Daemon base URL (default: http://127.0.0.1:4097)`;
}

async function request(path: string, init?: RequestInit): Promise<unknown> {
  const url = `${DEFAULT_BASE_URL}${path}`;
  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      headers: {
        ...(init?.body ? { "content-type": "application/json" } : {}),
        ...(init?.headers ?? {}),
      },
      signal: AbortSignal.timeout(30000), // 30 second timeout for all requests
    });
  } catch (error) {
    const userError = formatErrorForUser(error);
    console.error(`Error: ${userError.message}`);
    if (userError.details) {
      console.error(`Details: ${userError.details}`);
    }
    if (userError.suggestion) {
      console.error(`Hint: ${userError.suggestion}`);
    }
    process.exit(1);
  }

  const text = await res.text();
  let body: unknown = text;
  if (text.length > 0) {
    try {
      body = JSON.parse(text);
    } catch {
      // keep raw text
    }
  }

  if (!res.ok) {
    // Extract user-friendly error from response body
    let errorMessage = `Request failed with status ${res.status} ${res.statusText}`;
    if (body && typeof body === "object" && "message" in body) {
      errorMessage = String(body.message);
    }
    const userError = formatErrorForUser(new Error(errorMessage));
    console.error(`Error: ${userError.message}`);
    if (userError.details) {
      console.error(`Details: ${userError.details}`);
    }
    if (userError.suggestion) {
      console.error(`Hint: ${userError.suggestion}`);
    }
    process.exit(1);
  }
  return body;
}

function parseFlags(argv: string[]): { _: string[]; flags: Record<string, string | boolean> } {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--wait") {
      flags.wait = true;
      continue;
    }
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i++;
      }
      continue;
    }
    positional.push(arg);
  }
  return { _: positional, flags };
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isTerminalStatus(status: string | undefined): boolean {
  return status === "completed" || status === "failed" || status === "cancelled";
}

function parseTime(value: string | boolean | undefined, flagName: string): number | undefined {
  if (value === undefined || typeof value === "boolean") return undefined;
  const raw = String(value).trim().toLowerCase();
  const withUnit = /^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/.exec(raw);
  if (withUnit) {
    const amount = Number(withUnit[1]);
    const multiplier =
      withUnit[2] === "ms"
        ? 1
        : withUnit[2] === "s"
          ? 1_000
          : withUnit[2] === "m"
            ? 60_000
            : withUnit[2] === "h"
              ? 3_600_000
              : 86_400_000;
    return Date.now() - Math.round(amount * multiplier);
  }
  if (/^\d+$/.test(raw)) {
    const n = Number(raw);
    return n >= 1e11 ? n : Date.now() - n * 3_600_000;
  }
  console.error(`Error: Invalid value for --${flagName}: ${value}`);
  console.error(`Hint: Use formats like 24h, 7d, 45m, 30s, 500ms, or epoch milliseconds`);
  process.exit(1);
}

function logQueryParams(flags: Record<string, string | boolean>): URLSearchParams {
  const params = new URLSearchParams();
  const since = parseTime(flags.since, "since");
  if (since !== undefined) params.set("since", String(since));
  const until = parseTime(flags.until, "until");
  if (until !== undefined) params.set("until", String(until));
  const level = asString(flags.level);
  if (level) params.set("level", level);
  const scope = asString(flags.scope);
  if (scope) params.set("scope", scope);
  const q = asString(flags.q);
  if (q) params.set("q", q);
  const limitRaw = asString(flags.limit);
  if (limitRaw !== undefined) {
    if (!/^\d+$/.test(limitRaw.trim())) {
      console.error(`Error: Invalid value for --limit: ${limitRaw}`);
      console.error("Hint: Use a positive integer");
      process.exit(1);
    }
    params.set("limit", limitRaw.trim());
  }
  return params;
}

async function cmdLogs(argv: string[]): Promise<void> {
  const isExport = argv[0] === "export";
  const { flags } = parseFlags(isExport ? argv.slice(1) : argv);
  const params = logQueryParams(flags);
  if (isExport) {
    const body = (await request(`/api/logs/export?${params.toString()}`)) as Json;
    const outPath = asString(flags.out);
    if (outPath) {
      const resolved = path.resolve(outPath);
      fs.mkdirSync(path.dirname(resolved), { recursive: true });
      fs.writeFileSync(resolved, JSON.stringify(body, null, 2), "utf8");
      out({ written: resolved, counts: body.counts });
      return;
    }
    out(body);
    return;
  }
  const body = await request(`/api/logs?${params.toString()}`);
  out(body);
}

async function cmdBugfix(argv: string[]): Promise<void> {
  const { _, flags } = parseFlags(argv);
  const description = _.join(" ").trim();
  const title = asString(flags.title);
  if (!description && !title) {
    console.error("Error: Missing description or title");
    console.error("Hint: Usage: agentos bugfix \"<description>\" [--title <title>] [--since 24h] [--level warn] [--project <path>] [--no-pr] [--wait]");
    process.exit(1);
  }
  const payload: Record<string, unknown> = { createPR: flags["no-pr"] !== true };
  if (description) payload.description = description;
  if (title) payload.title = title;
  const since = parseTime(flags.since, "since");
  if (since !== undefined) payload.since = since;
  const until = parseTime(flags.until, "until");
  if (until !== undefined) payload.until = until;
  const level = asString(flags.level);
  if (level) payload.level = level;
  const scope = asString(flags.scope);
  if (scope) payload.scope = scope;
  const q = asString(flags.q);
  if (q) payload.q = q;
  const limitRaw = asString(flags.limit);
  if (limitRaw !== undefined) {
    if (!/^\d+$/.test(limitRaw.trim())) {
      console.error(`Error: Invalid value for --limit: ${limitRaw}`);
      console.error("Hint: Use a positive integer");
      process.exit(1);
    }
    payload.limit = Number(limitRaw);
  }
  const project = asString(flags.project);
  if (project) payload.projectPath = project;
  const agent = asString(flags.agent);
  if (agent) payload.agent = agent;

  const created = (await request("/api/bugfix", { method: "POST", body: JSON.stringify(payload) })) as Json;
  const task = (created.task ?? created) as Json;
  const taskId = asString(task.id);
  if (flags.wait !== true || !taskId) {
    out(created);
    return;
  }

  for (;;) {
    const current = (await request(`/api/tasks/${encodeURIComponent(taskId)}`)) as Json;
    const currentTask = (current.task ?? current) as Json;
    const status = asString(currentTask.status);
    if (isTerminalStatus(status)) {
      out(current);
      if (status !== "completed") process.exit(1);
      return;
    }
    await sleep(1500);
  }
}

async function cmdDaemonStatus(): Promise<void> {
  const health = await request("/api/health");
  out(health);
}

async function cmdRun(argv: string[]): Promise<void> {
  const { _, flags } = parseFlags(argv);
  const prompt = _[0];
  const project = asString(flags.project);
  const agent = asString(flags.agent);
  const model = asString(flags.model);
  const wait = flags.wait === true;

  if (!prompt) {
    console.error("Error: Missing prompt");
    console.error("Hint: Usage: agentos run \"<prompt>\" [--project <path>] [--agent <name>] [--model provider/model] [--wait]");
    process.exit(1);
  }

  const payload: Record<string, unknown> = {
    goal: prompt,
  };
  if (project) payload.projectPath = project;
  if (agent) payload.agent = agent;
  if (model) payload.policy = { model };

  const created = (await request("/api/handoff", {
    method: "POST",
    body: JSON.stringify(payload),
  })) as Json;
  const task = (created.task ?? created) as Json;
  const taskId = asString(task.id);

  if (!wait || !taskId) {
    out(created);
    return;
  }

  // Poll until terminal.
  const pollMs = 1500;
  for (;;) {
    const current = (await request(`/api/tasks/${encodeURIComponent(taskId)}`)) as Json;
    const currentTask = (current.task ?? current) as Json;
    const status = asString(currentTask.status);
    if (isTerminalStatus(status)) {
      out(current);
      if (status !== "completed") process.exit(1);
      return;
    }
    await sleep(pollMs);
  }
}

async function cmdTaskList(argv: string[]): Promise<void> {
  const { flags } = parseFlags(argv);
  const project = asString(flags.project);
  const status = asString(flags.status);
  const params = new URLSearchParams();
  if (project) params.set("projectPath", project);
  if (status) params.set("status", status);
  const qs = params.toString();
  const body = await request(`/api/tasks${qs ? `?${qs}` : ""}`);
  out(body);
}

async function cmdTaskShow(argv: string[]): Promise<void> {
  const id = argv[0];
  if (!id) {
    console.error("Error: Missing task ID");
    console.error("Hint: Usage: agentos task show <id>");
    process.exit(1);
  }
  const body = await request(`/api/tasks/${encodeURIComponent(id)}`);
  out(body);
}

async function cmdTaskCancel(argv: string[]): Promise<void> {
  const id = argv[0];
  if (!id) {
    console.error("Error: Missing task ID");
    console.error("Hint: Usage: agentos task cancel <id>");
    process.exit(1);
  }
  const body = await request(`/api/tasks/${encodeURIComponent(id)}/cancel`, { method: "POST" });
  out(body);
}

async function cmdTaskRetry(argv: string[]): Promise<void> {
  const id = argv[0];
  if (!id) {
    console.error("Error: Missing task ID");
    console.error("Hint: Usage: agentos task retry <id>");
    process.exit(1);
  }
  const body = await request(`/api/tasks/${encodeURIComponent(id)}/retry`, { method: "POST" });
  out(body);
}

async function cmdUsage(): Promise<void> {
  const body = await request("/api/usage/summary");
  out(body);
}

async function cmdAlerts(): Promise<void> {
  const body = await request("/api/alerts");
  out(body);
}

async function cmdProjectsSync(argv: string[]): Promise<void> {
  const { flags } = parseFlags(argv);
  const id = asString(flags.id);
  if (id) {
    const body = await request(`/api/projects/${encodeURIComponent(id)}/git-sync`, { method: "POST" });
    out(body);
    return;
  }
  const body = await request("/api/projects/git-sync", { method: "POST" });
  out(body);
}

async function cmdUi(): Promise<void> {
  // Dashboard is served by the daemon at root.
  out({ url: DEFAULT_BASE_URL, dashboard: `${DEFAULT_BASE_URL}/` });
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length === 0 || args[0] === "help" || args[0] === "--help" || args[0] === "-h") {
    console.log(usage());
    process.exit(0);
  }

  const [a, b, ...rest] = args;
  const cmd = [a, b].filter(Boolean).join(" ");

  if (a === "daemon" && b === "status") {
    await cmdDaemonStatus();
    return;
  }
  if (a === "run") {
    await cmdRun(args.slice(1));
    return;
  }
  if (a === "task" && b === "list") {
    await cmdTaskList(rest);
    return;
  }
  if (a === "task" && b === "show") {
    await cmdTaskShow(rest);
    return;
  }
  if (a === "task" && b === "cancel") {
    await cmdTaskCancel(rest);
    return;
  }
  if (a === "task" && b === "retry") {
    await cmdTaskRetry(rest);
    return;
  }
  if ((a === "projects" || a === "project") && b === "sync") {
    await cmdProjectsSync(rest);
    return;
  }
  if (a === "usage") {
    await cmdUsage();
    return;
  }
  if (a === "logs") {
    await cmdLogs(args.slice(1));
    return;
  }
  if (a === "bugfix") {
    await cmdBugfix(args.slice(1));
    return;
  }
  if (a === "alerts") {
    await cmdAlerts();
    return;
  }
  if (a === "ui") {
    await cmdUi();
    return;
  }

  console.error(`Error: Unknown command '${cmd}'`);
  console.error("Hint: Run 'agentos help' for available commands");
  process.exit(1);
}

void main().catch((error) => {
  const userError = formatErrorForUser(error);
  console.error(`Error: ${userError.message}`);
  if (userError.details) {
    console.error(`Details: ${userError.details}`);
  }
  if (userError.suggestion) {
    console.error(`Hint: ${userError.suggestion}`);
  }
  process.exit(1);
});
