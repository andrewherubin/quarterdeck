import type { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createTask, type TaskRow } from "./task-service.js";
import { getSettings } from "./settings-service.js";
import type { LogService } from "./log-service.js";
import type { LogLevel, LogQuery, LogRecord } from "../core/logger.js";

export interface DiagnosticRow {
  id: string;
  kind: string;
  title: string;
  description: string;
  query: string;
  summary: string;
  bundle_path: string | null;
  task_id: string | null;
  status: string;
  created_at: number;
  updated_at: number;
  task_status?: string | null;
  task_title?: string | null;
  task_result?: string | null;
}

export interface BugfixInput {
  title?: string;
  description?: string;
  since?: number;
  until?: number;
  level?: LogLevel;
  scope?: string;
  q?: string;
  limit?: number;
  projectPath?: string;
  agent?: string;
  createPR?: boolean;
}

export interface BugfixSummary {
  total: number;
  window: { since: number; until: number; level: LogLevel };
  byLevel: Record<string, number>;
  byScope: Record<string, number>;
  byEvent: Record<string, number>;
}

export interface BugfixResult {
  diagnostic: DiagnosticRow;
  task: TaskRow;
  bundlePath: string;
}

export interface BuildBugfixPromptArgs {
  title: string;
  description: string;
  diagnosticId: string;
  repoPath: string;
  bundlePath: string;
  summary: BugfixSummary;
  query: LogQuery;
  logsDir: string;
  createPR: boolean;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function isDirectory(target: string): boolean {
  try {
    return fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
}

function resolveFromCwd(): string | undefined {
  try {
    const pkgPath = path.join(process.cwd(), "package.json");
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { name?: string };
    if (pkg.name === "quarterdeck") return process.cwd();
  } catch {
    // not the quarterdeck repo
  }
  return undefined;
}

export function resolveBugfixRepoPath(
  db: DatabaseSync,
  explicit?: string,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const candidates: string[] = [];
  if (typeof explicit === "string" && explicit.trim()) candidates.push(explicit.trim());
  const envPath = env.QUARTERDECK_REPO_PATH?.trim();
  if (envPath) candidates.push(envPath);
  try {
    const settingPath = getSettings(db).bugfixRepoPath?.trim();
    if (settingPath) candidates.push(settingPath);
  } catch {
    // ignore settings read errors
  }
  const fromCwd = resolveFromCwd();
  if (fromCwd) candidates.push(fromCwd);
  for (const candidate of candidates) {
    const resolved = path.resolve(candidate);
    if (isDirectory(resolved)) return resolved;
  }
  return undefined;
}

function truncateString(value: string, max: number): string {
  if (value.length <= max) return value;
  return `${value.slice(0, max)}…[truncated ${value.length - max} chars]`;
}

function clipTail(value: string, max: number): string {
  if (value.length <= max) return value;
  return `…[truncated ${value.length - max} chars]${value.slice(value.length - max)}`;
}

function summarizeRecords(records: LogRecord[], window: BugfixSummary["window"]): BugfixSummary {
  const byLevel: Record<string, number> = {};
  const byScope: Record<string, number> = {};
  const byEvent: Record<string, number> = {};
  for (const record of records) {
    byLevel[record.level] = (byLevel[record.level] ?? 0) + 1;
    byScope[record.scope] = (byScope[record.scope] ?? 0) + 1;
    const event = record.event ?? "(none)";
    byEvent[event] = (byEvent[event] ?? 0) + 1;
  }
  return { total: records.length, window, byLevel, byScope, byEvent };
}

export function buildExcerpt(records: LogRecord[], maxChars = 12_000): string {
  const lines: string[] = [];
  for (const record of records) {
    const when = new Date(record.ts).toISOString();
    const eventPart = record.event ? ` ${record.event}` : "";
    let line = `[${when}] ${record.level.toUpperCase()} ${record.scope}${eventPart} — ${record.msg}`;
    if (record.data !== undefined) {
      let dataText = "";
      try {
        dataText = JSON.stringify(record.data);
      } catch {
        dataText = String(record.data);
      }
      if (dataText) line += ` data=${truncateString(dataText, 500)}`;
    }
    if (record.err) {
      line += ` error=${record.err.name ?? "Error"}: ${record.err.message}`;
      if (record.err.stack) line += `\n${truncateString(record.err.stack, 600)}`;
    }
    lines.push(line);
  }
  const joined = lines.join("\n");
  if (joined.length <= maxChars) return joined;
  return `…[earlier excerpt truncated]\n${clipTail(joined, maxChars)}`;
}

export function buildBugfixPrompt(args: BuildBugfixPromptArgs): string {
  const shortId = args.diagnosticId.slice(0, 8);
  const branch = `fix/qd-${shortId}`;
  const sinceIso = new Date(args.summary.window.since).toISOString();
  const untilIso = new Date(args.summary.window.until).toISOString();
  const level = args.summary.window.level;
  const logArgs = [
    `--level ${level}`,
    `--since ${args.summary.window.since}`,
    `--until ${args.summary.window.until}`,
    args.query.scope ? `--scope ${JSON.stringify(args.query.scope)}` : "",
    args.query.q ? `--q ${JSON.stringify(args.query.q)}` : "",
    `--limit ${args.query.limit ?? 300}`,
  ]
    .filter(Boolean)
    .join(" ");
  const apiParams = new URLSearchParams();
  apiParams.set("since", String(args.summary.window.since));
  apiParams.set("until", String(args.summary.window.until));
  apiParams.set("level", level);
  if (args.query.scope) apiParams.set("scope", args.query.scope);
  if (args.query.q) apiParams.set("q", args.query.q);
  if (args.query.limit) apiParams.set("limit", String(args.query.limit));
  const lines: string[] = [
    `Fix a bug in the Quarterdeck repository at: ${args.repoPath}`,
    "",
    `Bug title: ${args.title}`,
    args.description ? `Bug description: ${args.description}` : "",
    "",
    `Diagnostic id: ${args.diagnosticId}`,
    `Diagnostic bundle (metadata only, no bundled logs): ${args.bundlePath}`,
    `Log window: ${sinceIso} → ${untilIso} (min level ${level})`,
    `Matching records: ${args.summary.total} (levels: ${JSON.stringify(args.summary.byLevel)}, scopes: ${JSON.stringify(args.summary.byScope)})`,
    "",
    "Log evidence (search as needed; logs are NOT bundled):",
    `- CLI: \`agentos logs ${logArgs}\``,
    `- API: \`GET /api/logs?${apiParams.toString()}\``,
    `- On-disk log dir: ${args.logsDir}`,
    "- Narrow the search (scope/q/level/window) to the relevant events; do not paste large raw dumps into context.",
    "",
    "Your job:",
    "1. Read the diagnostic bundle metadata and search the logs as needed. Trace the failure to a concrete root cause with file:line evidence; do not guess.",
    "2. Add a focused regression test that reproduces the problem, then confirm it passes after your fix.",
    "3. Implement the smallest safe fix that follows existing repository patterns. Avoid unrelated refactors.",
    "4. Run the repository checks that apply: `npm run typecheck`, `npm test`, and `npm run ui:build` if the UI changed (use the repo's equivalents for other projects). Fix failures you introduced.",
    "5. Report the root cause, files changed, tests added, and any residual risks.",
    "",
  ];

  if (args.createPR) {
    lines.push(
      "Git and PR requirements (required for this task):",
      "- Inspect `git status` first. Stage ONLY the files you modified. Do not commit unrelated files. CI passing is required for PRs regardless of whether you introduced the failure.",
      `- Create a new branch from the current HEAD: \`git switch -c ${branch}\` (or \`git checkout -b ${branch}\`).`,
      `- Commit with a conventional message, e.g. \`fix: ${args.title}\`.`,
      "- Never force-push and never rewrite history.",
      `- Push the branch: \`git push -u origin ${branch}\`.`,
      "- Open a pull request with the GitHub CLI:",
      `  \`gh pr create --title "fix: ${args.title.replace(/"/g, '\\"')}" --body "..."\` (base the default branch, head ${branch}).`,
      "- The PR body must include: diagnostic id and log window, root cause with evidence, fix summary, and tests run.",
      `- If \`gh\` is unavailable or not authenticated, write the PR body to \`${path.join(path.dirname(args.bundlePath), `PR-${shortId}.md`)}\` and report the pushed branch plus manual PR instructions instead of failing silently.`,
      "- Include the PR URL (or branch name + PR body path) in your final report.",
      "",
    );
  } else {
    lines.push(
      "Do not push branches or open a pull request for this task. Keep changes local and report the patch summary plus verification results.",
      "",
    );
  }

  lines.push(
    "Constraints:",
    "- Stay focused on the reported bug; do not commit unrelated files or generated artifacts.",
    "- If the evidence is insufficient, state exactly what additional logs/inputs are needed instead of inventing a fix.",
    "- Preserve this app's own logging quality: new code paths should log useful structured context where appropriate.",
  );
  return lines.join("\n");
}

interface FailedTaskEvidence {
  id: string;
  title: string;
  status: string;
  agent: string | null;
  updated_at: number;
  result: string;
}

interface AlertEvidence {
  id: string;
  type: string;
  severity: string;
  title: string;
  message: string;
  created_at: number;
}

function gatherFailedTasks(db: DatabaseSync): FailedTaskEvidence[] {
  try {
    const rows = db
      .prepare(
        "SELECT id, title, status, agent, updated_at, result FROM tasks WHERE status = 'failed' ORDER BY updated_at DESC LIMIT 10",
      )
      .all() as Array<{
      id: string;
      title: string;
      status: string;
      agent: string | null;
      updated_at: number;
      result: string | null;
    }>;
    return rows.map((row) => ({
      id: row.id,
      title: row.title,
      status: row.status,
      agent: row.agent,
      updated_at: row.updated_at,
      result: truncateString(row.result ?? "", 4_000),
    }));
  } catch {
    return [];
  }
}

function gatherAlerts(db: DatabaseSync): AlertEvidence[] {
  try {
    return db
      .prepare(
        "SELECT id, type, severity, title, message, created_at FROM alerts WHERE dismissed_at IS NULL ORDER BY created_at DESC LIMIT 20",
      )
      .all() as unknown as AlertEvidence[];
  } catch {
    return [];
  }
}

export function createBugfixTask(
  db: DatabaseSync,
  logs: LogService,
  input: BugfixInput = {},
  options: { home?: string; version?: string; now?: () => number } = {},
): BugfixResult {
  const repoPath = resolveBugfixRepoPath(db, input.projectPath);
  if (!repoPath) {
    throw new Error(
      "repo_not_found: set QUARTERDECK_REPO_PATH or settings.bugfixRepoPath (or run from the quarterdeck repo)",
    );
  }
  if (!fs.existsSync(path.join(repoPath, ".git"))) {
    throw new Error(`not_a_git_repo: ${repoPath} is not a git repository`);
  }

  const now = (options.now ?? (() => Date.now()))();
  const home = options.home ?? logs.home;
  const version = options.version ?? logs.version;
  const since = input.since ?? now - DAY_MS;
  const until = input.until ?? now;
  const level: LogLevel = input.level ?? "warn";
  const query: LogQuery = {
    since,
    until,
    level,
    ...(input.scope ? { scope: input.scope } : {}),
    ...(input.q ? { q: input.q } : {}),
    limit: input.limit ?? 300,
  };

  const newestFirst = logs.query(query);
  const chronological = [...newestFirst].reverse();
  const summary = summarizeRecords(chronological, { since, until, level });
  const title = input.title?.trim() || input.description?.trim().slice(0, 80) || "Bug from logs";
  const description = input.description?.trim() ?? "";
  const createPR = input.createPR !== false;

  const diagnosticId = randomUUID();
  const diagnosticsDir = path.join(home, "diagnostics");
  const bundlePath = path.join(diagnosticsDir, `${diagnosticId}.json`);

  const bundle = {
    diagnosticId,
    generatedAt: now,
    title,
    description,
    query,
    version,
    home,
    summary,
    // Logs are intentionally NOT bundled; the agent searches them as needed via the query above.
    logsIncluded: false,
    failedTasks: gatherFailedTasks(db),
    alerts: gatherAlerts(db),
  };
  try {
    fs.mkdirSync(diagnosticsDir, { recursive: true });
    fs.writeFileSync(bundlePath, JSON.stringify(bundle, null, 2), "utf8");
  } catch (error) {
    // A bundle is best-effort; the task can still search logs via agentos logs / the logs API.
    logs.log("warn", "bugfix", "bugfix.bundle_failed", "Failed to write diagnostic bundle", { bundlePath }, error);
  }

  const summaryWithEvents = summary;
  db.prepare(
    `INSERT INTO diagnostics
     (id, kind, title, description, query, summary, bundle_path, task_id, status, created_at, updated_at)
     VALUES (?, 'bugfix', ?, ?, ?, ?, ?, NULL, 'queued', ?, ?)`,
  ).run(
    diagnosticId,
    title,
    description,
    JSON.stringify(query),
    JSON.stringify(summaryWithEvents),
    bundlePath,
    now,
    now,
  );

  const prompt = buildBugfixPrompt({
    title,
    description,
    diagnosticId,
    repoPath,
    bundlePath,
    summary: summaryWithEvents,
    query,
    logsDir: logs.dir,
    createPR,
  });

  const task = createTask(db, {
    projectPath: repoPath,
    goal: prompt,
    title: `Fix: ${title}`.slice(0, 120),
    agent: input.agent ?? "coder",
    scope: { diagnosticsId: diagnosticId, bundlePath, createPR },
    acceptance: { prRequired: createPR, testsPass: true, addTests: true },
    policy: { kind: "bugfix", diagnosticsId: diagnosticId, createPR, repoPath },
  });

  db.prepare("UPDATE diagnostics SET task_id = ?, updated_at = ? WHERE id = ?").run(task.id, now, diagnosticId);

  try {
    db.prepare(
      "INSERT INTO events (id, type, aggregate_type, aggregate_id, data, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    ).run(
      randomUUID(),
      "bugfix.created",
      "diagnostic",
      diagnosticId,
      JSON.stringify({ taskID: task.id, title, createPR, bundlePath, summary: summaryWithEvents }),
      now,
    );
  } catch {
    // best effort
  }

  const diagnostic = getDiagnostic(db, diagnosticId);
  if (!diagnostic) {
    throw new Error("diagnostic_insert_failed");
  }
  return { diagnostic, task, bundlePath };
}

const DIAGNOSTIC_SELECT = `
  SELECT d.*, t.status AS task_status, t.title AS task_title, t.result AS task_result
  FROM diagnostics d
  LEFT JOIN tasks t ON t.id = d.task_id
`;

export function listDiagnostics(db: DatabaseSync, limit = 50): DiagnosticRow[] {
  const effective = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 50;
  return db
    .prepare(`${DIAGNOSTIC_SELECT} ORDER BY d.created_at DESC LIMIT ?`)
    .all(effective) as unknown as DiagnosticRow[];
}

export function getDiagnostic(db: DatabaseSync, id: string): DiagnosticRow | undefined {
  return db.prepare(`${DIAGNOSTIC_SELECT} WHERE d.id = ?`).get(id) as unknown as DiagnosticRow | undefined;
}
