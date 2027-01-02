import type { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { canonicalizeProjectPath, claimTask, readyTasks, updateTaskStatus, type TaskRow } from "./task-service.js";
import { runOpencode } from "./opencode-runner.js";
import { generalWorkspaceDir } from "./paths.js";
import { createLogger, type Logger } from "../core/logger.js";
import { createTaskWorktree, isGitRepo } from "./git-worktree-service.js";
import { getSettings } from "./settings-service.js";
import { withRetry, createTaskError, createNetworkError, createGitError, logError, isRetryable, QuarterdeckError } from "./error-handling.js";

function ensureSessionID(id: string): string {
  return id.startsWith("ses") ? id : `ses${id}`;
}

export interface ExecutorOptions {
  db?: DatabaseSync;
  database?: DatabaseSync;
  maxConcurrent?: number;
  maxConcurrency?: number;
  pollMs?: number;
  pollIntervalMs?: number;
  pollInterval?: number;
  intervalMs?: number;
  interval?: number;
  timeoutMs?: number;
  timeout?: number;
  model?: string;
  agent?: string;
  /** Working directory for tasks without a project (defaults to `<platform home>/general`). */
  generalWorkspace?: string;
  /** Whether to run tasks in isolated git worktrees (default true). */
  useWorktrees?: boolean;
  logger?: Logger;
  runner?: (input: {
    prompt: string;
    projectPath: string;
    agent?: string;
    model?: string;
    sessionID?: string;
    taskID?: string;
    timeoutMs?: number;
    logger?: Logger;
    onEvent?: (event: unknown, raw: string) => void;
  }) => Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean }>;
}

type RunResult = { code: number | null; stdout: string; stderr: string; timedOut: boolean };

function parseJsonArray(value: string | null | undefined): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string" && v.trim().length > 0) : [];
  } catch {
    return [];
  }
}

function parseJsonObject(value: string | null | undefined): Record<string, unknown> | undefined {
  if (!value) return undefined;
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    return parsed as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

export class Executor {
  private db: DatabaseSync;
  private maxConcurrent: number;
  private pollMs: number;
  private timeoutMs: number;
  private model?: string;
  private agent?: string;
  private generalWorkspace: string;
  private useWorktrees: boolean;
  private logger: Logger;
  private runner: (input: {
    prompt: string;
    projectPath: string;
    agent?: string;
    model?: string;
    sessionID?: string;
    taskID?: string;
    timeoutMs?: number;
    logger?: Logger;
    onEvent?: (event: unknown, raw: string) => void;
  }) => Promise<RunResult>;
  private running = 0;
  private inflight = new Set<Promise<void>>();
  private stopped = false;
  private loopPromise: Promise<void> | null = null;

  constructor(dbOrOptions?: DatabaseSync | ExecutorOptions, options?: ExecutorOptions) {
    let opts: ExecutorOptions;
    if (dbOrOptions && typeof (dbOrOptions as DatabaseSync).prepare === "function") {
      this.db = dbOrOptions as DatabaseSync;
      opts = options ?? {};
    } else {
      opts = (dbOrOptions as ExecutorOptions) ?? {};
      this.db = (opts.db ?? opts.database) as DatabaseSync;
    }
    this.maxConcurrent =
      opts.maxConcurrent ??
      opts.maxConcurrency ??
      Number(process.env.QUARTERDECK_MAX_CONCURRENT ?? 8) ??
      8;
    this.pollMs =
      opts.pollMs ?? opts.pollIntervalMs ?? opts.pollInterval ?? opts.intervalMs ?? opts.interval ?? 500;
    // Environment variable takes precedence, then settings, then default (30 min)
    const envTimeout = process.env.QUARTERDECK_TASK_TIMEOUT_MS;
    this.timeoutMs = envTimeout !== undefined
      ? Number(envTimeout)
      : (opts.timeoutMs ?? opts.timeout ?? getSettings(this.db).taskTimeoutMs);
    this.model = opts.model;
    this.agent = opts.agent;
    this.generalWorkspace = opts.generalWorkspace ?? generalWorkspaceDir();
    this.useWorktrees = opts.useWorktrees !== false;
    this.logger = opts.logger ?? createLogger({ scope: "executor" });
    this.runner = opts.runner ?? runOpencode;
  }

  start(db?: DatabaseSync): void {
    if (db) this.db = db;
    if (this.loopPromise) return;
    this.stopped = false;
    this.loopPromise = this.loop();
  }

  stop(): void {
    this.stopped = true;
    this.loopPromise = null;
  }

  async tick(): Promise<void> {
    if (this.running >= this.maxConcurrent) return;
    const tasks = readyTasks(this.db);
    for (const task of tasks) {
      if (this.stopped) return;
      if (this.running >= this.maxConcurrent) break;
      const claimed = claimTask(this.db, task.id);
      if (!claimed) {
        this.logger.debug("task.claim_skipped", "Task was not claimable at poll time", { taskID: task.id });
        continue;
      }

      const projectPath = this.resolveProjectPath(claimed);

      // Launch without awaiting so the poll loop keeps picking up newly queued
      // tasks (e.g. children delegated by a running orchestrator) while earlier
      // tasks are still running. `running`/`inflight` gate concurrency.
      this.running += 1;
      const p = this.executeTask(claimed, projectPath).finally(() => {
        this.running = Math.max(0, this.running - 1);
      });
      this.inflight.add(p);
      void p.finally(() => {
        this.inflight.delete(p);
      });
    }
  }

  /** Await all currently running tasks (used by tests and callers that need a quiescent executor). */
  async waitForIdle(): Promise<void> {
    let snapshot = [...this.inflight];
    while (snapshot.length > 0) {
      await Promise.allSettled(snapshot);
      snapshot = [...this.inflight];
    }
  }

  async executeTask(task: { id: string; title?: string; goal: string; agent: string | null }, projectPath: string): Promise<void> {
    const now = Date.now();
    const sessionID = randomUUID();
    // Canonicalize the project path to fold worktree paths back to the project root.
    // This prevents double .quarterdeck/worktrees paths when followups are created from within worktrees.
    projectPath = canonicalizeProjectPath(projectPath);
    const full = this.db
      .prepare(
        "SELECT id, title, goal, agent, scope, acceptance, budget, policy, parent_task_id, root_task_id FROM tasks WHERE id = ?",
      )
      .get(task.id) as
      | {
          id: string;
          title?: string | null;
          goal?: string | null;
          agent?: string | null;
          scope?: string | null;
          acceptance?: string | null;
          budget?: string | null;
          policy?: string | null;
          parent_task_id?: string | null;
          root_task_id?: string | null;
        }
      | undefined;

    // Follow-ups continue their parent's conversation, so they must run in the
    // parent's existing worktree (and thus the same OpenCode session). A new
    // worktree would put the run in a different directory where the parent's
    // session ID does not resolve, causing OpenCode to start a fresh session.
    const policy = parseJsonObject(full?.policy);
    const isFollowup = policy?.followup === true;
    const followupParentID = typeof full?.parent_task_id === "string" ? full.parent_task_id : undefined;

    // Resolve an isolated worktree so tasks never run directly on the user's main branch.
    let effectiveProjectPath = projectPath;
    let branch = "(none)";
    if (this.useWorktrees) {
      if (isFollowup && followupParentID) {
        effectiveProjectPath = this.resolveFollowupWorktree(projectPath, followupParentID);
        branch = "(followup)";
      } else {
        // Retry worktree creation with exponential backoff for transient git issues
        const worktreeInfo = await withRetry(
          async () => {
            const info = await Promise.resolve(createTaskWorktree(projectPath, task.id, task.title ?? undefined));
            if (info.error) {
              throw createGitError(`Worktree creation failed: ${info.error}`, {
                taskID: task.id,
                projectPath,
                worktreePath: info.worktreePath,
              });
            }
            return info;
          },
          {
            maxAttempts: 3,
            baseDelayMs: 200,
            logger: this.logger.child("worktree-retry"),
            shouldRetry: (error) => {
              if (error instanceof QuarterdeckError && error.category === "git") {
                return error.retryable ?? true;
              }
              return false;
            },
          },
        ).catch((error) => {
          // Return error info instead of throwing
          const err = error as Error;
          return {
            projectPath,
            worktreePath: projectPath,
            branch: "(worktree-failed)",
            isGit: true,
            created: false,
            error: err instanceof Error ? err.message : String(err),
          };
        });

        if (worktreeInfo.error) {
          const message = `Task worktree isolation failed; refusing to run in main project path (${worktreeInfo.error})`;
          this.logger.error("task.worktree_failed", message, {
            taskID: task.id,
            projectPath,
            error: worktreeInfo.error,
          });
          updateTaskStatus(this.db, task.id, "failed", { reason: message });
          this.emitEvent("task.failed", task.id, { reason: message });
          return;
        }
        effectiveProjectPath = worktreeInfo.worktreePath;
        branch = worktreeInfo.branch;
      }
    }

    const prompt = this.buildPrompt(
      {
        id: task.id,
        title: full?.title ?? task.title ?? undefined,
        goal: full?.goal ?? task.goal,
        agent: full?.agent ?? task.agent,
        scope: parseJsonArray(full?.scope),
        acceptance: parseJsonObject(full?.acceptance),
        budget: parseJsonObject(full?.budget),
        policy: parseJsonObject(full?.policy),
        parentID: full?.parent_task_id ?? undefined,
        rootID: full?.root_task_id ?? undefined,
      },
      projectPath,
      branch,
    );

    try {
      this.db
        .prepare(
          `INSERT INTO sessions (id, task_id, agent, model_provider, model_id, status, started_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`,
        )
        .run(sessionID, task.id, task.agent ?? this.agent ?? null, null, this.model ?? null, now, now);

      this.emitEvent("task.started", task.id, { sessionID, projectPath: effectiveProjectPath, branch });
      this.logger.info("task.started", "Task execution started", {
        taskID: task.id,
        sessionID,
        agent: task.agent ?? this.agent ?? null,
        projectPath: effectiveProjectPath,
        branch,
      });
      const taskStartedAt = Date.now();

      const ocSessionID =
        typeof policy?.sessionID === "string" && policy.sessionID.trim()
          ? policy.sessionID.trim()
          : task.id;
      const normalizedSessionID = ensureSessionID(ocSessionID);
      
      // Run with retry logic for transient network/runner failures
      const result = await withRetry(
        async () => {
          try {
            return await this.runner({
              prompt,
              projectPath: effectiveProjectPath,
              agent: task.agent ?? this.agent,
              model: this.model,
              sessionID: normalizedSessionID,
              taskID: task.id,
              timeoutMs: this.timeoutMs,
              logger: this.logger.child("opencode"),
              onEvent: (event) => this.recordProgress(task.id, event),
            });
          } catch (error) {
            // Wrap runner errors in structured format
            if (error instanceof QuarterdeckError) throw error;
            const err = error as Error;
            // Network-related errors are retryable
            if (err.message.includes("network") || err.message.includes("connection") || err.message.includes("timeout")) {
              throw createNetworkError(`OpenCode runner failed: ${err.message}`, {
                taskID: task.id,
                sessionID: normalizedSessionID,
              }, error);
            }
            throw createTaskError(`OpenCode runner failed: ${err.message}`, {
              taskID: task.id,
              sessionID: normalizedSessionID,
            }, error);
          }
        },
        {
          maxAttempts: 2, // Conservative: only one retry for task execution
          baseDelayMs: 1000,
          logger: this.logger.child("runner-retry"),
          shouldRetry: (error, attempt) => {
            // Don't retry if already exceeded timeout
            if (attempt >= 2) return false;
            // Retry on network issues, not on task logic failures
            return isRetryable(error, { retryableCodes: ["network_unreachable", "timeout", "econnrefused", "econnreset"] });
          },
        },
      );

      // If the task was cancelled while running, don't overwrite the terminal
      // cancelled state with a late completion/failure result.
      const current = this.db.prepare("SELECT status FROM tasks WHERE id = ?").get(task.id) as
        | { status?: string }
        | undefined;
      if (current?.status === "cancelled") {
        const endedAt = Date.now();
        this.db
          .prepare("UPDATE sessions SET status = 'cancelled', ended_at = ?, updated_at = ? WHERE id = ?")
          .run(endedAt, endedAt, sessionID);
        this.logger.info("task.cancelled", "Task was cancelled during execution; preserving cancelled status", {
          taskID: task.id,
          sessionID,
          code: result.code,
          timedOut: result.timedOut,
        });
        return;
      }

      const ok = !result.timedOut && (result.code === 0 || result.code === null);
      const status = ok ? "completed" : "failed";
      updateTaskStatus(this.db, task.id, status, {
        code: result.code,
        stdout: result.stdout,
        stderr: result.stderr,
        timedOut: result.timedOut,
      });

      const endedAt = Date.now();
      this.db
        .prepare("UPDATE sessions SET status = ?, ended_at = ?, updated_at = ? WHERE id = ?")
        .run(status === "completed" ? "completed" : "failed", endedAt, endedAt, sessionID);

      const logData = {
        taskID: task.id,
        sessionID,
        code: result.code,
        timedOut: result.timedOut,
        durationMs: endedAt - taskStartedAt,
        stdoutBytes: result.stdout.length,
        stderrBytes: result.stderr.length,
        ...(result.stderr.trim() ? { stderrTail: result.stderr.slice(-2000) } : {}),
      };
      if (ok) {
        this.logger.info("task.completed", "Task execution completed", logData);
      } else if (result.timedOut) {
        this.logger.error("task.failed", "Task execution timed out", logData);
      } else {
        this.logger.warn("task.failed", "Task execution failed with non-zero exit", logData);
      }

      this.emitEvent(ok ? "task.completed" : "task.failed", task.id, {
        sessionID,
        code: result.code,
        timedOut: result.timedOut,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const structuredError = error instanceof QuarterdeckError ? error : undefined;
      
      // Log with full structured context
      logError(this.logger, "executor", "Task execution threw an error", error, {
        taskID: task.id,
        sessionID,
        category: structuredError?.category,
        code: structuredError?.code,
        retryable: structuredError?.retryable,
      });
      
      updateTaskStatus(this.db, task.id, "failed", { reason: message });
      const endedAt = Date.now();
      try {
        this.db
          .prepare("UPDATE sessions SET status = 'failed', ended_at = ?, updated_at = ? WHERE id = ?")
          .run(endedAt, endedAt, sessionID);
      } catch {
        // ignore
      }
      this.emitEvent("task.failed", task.id, { 
        sessionID, 
        reason: message,
        errorCode: structuredError?.code,
        errorCategory: structuredError?.category,
      });
    }
  }

  private buildPrompt(
    task: {
      id: string;
      title?: string;
      goal: string;
      agent: string | null;
      scope?: string[];
      acceptance?: Record<string, unknown>;
      budget?: Record<string, unknown>;
      policy?: Record<string, unknown>;
      parentID?: string;
      rootID?: string;
    },
    projectPath: string,
    branch: string,
  ): string {
    if (task.policy?.followup === true) {
      // A follow-up is a continuation of an existing session: send the user's
      // message as-is so the resumed session picks it up in context, without
      // re-injecting task brief, git/PR, or scope instructions.
      return task.goal.trim() + "\n";
    }
    const lines: string[] = [];
    if (task.title && task.title.trim() && task.title.trim() !== task.goal.trim()) {
      lines.push(`Task: ${task.title.trim()}`);
      lines.push("");
    }
    lines.push(task.goal.trim());

    const meta: string[] = [`task_id: ${task.id}`];
    if (task.agent) meta.push(`agent: ${task.agent}`);
    if (task.parentID) meta.push(`parent_task_id: ${task.parentID}`);
    if (task.rootID) meta.push(`root_task_id: ${task.rootID}`);
    if (meta.length > 0) {
      lines.push("", "Task context:", ...meta.map((m) => `- ${m}`));
    }

    if (task.scope && task.scope.length > 0) {
      lines.push("", "Scope / owned areas:", ...task.scope.map((s) => `- ${s}`));
    }
    if (task.acceptance && typeof task.acceptance === "object" && !Array.isArray(task.acceptance)) {
      const criteria: string[] = [];
      if (task.acceptance.prRequired === true) criteria.push("- PR creation is required: open a pull request with your changes.");
      if (task.acceptance.testsPass === true) criteria.push("- All tests must pass before marking the task complete.");
      if (task.acceptance.addTests === true) criteria.push("- You must add tests to confirm the fix works (regression tests are required).");
      for (const [key, value] of Object.entries(task.acceptance)) {
        if (key !== "prRequired" && key !== "testsPass" && key !== "addTests") {
          criteria.push(`- ${key}: ${String(value)}`);
        }
      }
      if (criteria.length > 0) lines.push("", "Acceptance criteria:", ...criteria);
    }
    if (task.budget && Object.keys(task.budget).length > 0) {
      lines.push("", "Budget / policy hints:", `- ${JSON.stringify(task.budget)}`);
    }

    const agent = (task.agent ?? "").toLowerCase();
    const readOnlyAgent = agent === "explorer" || agent === "reviewer";
    const isGit = this.useWorktrees && isGitRepo(projectPath);

    if (!isGit) {
      // Still give non-git tasks the contract context; no git/PR instructions.
      return lines.join("\n").trim() + "\n";
    }

    const placeholder = branch.startsWith("(") && branch.endsWith(")");

    if (readOnlyAgent) {
      lines.push(
        "",
        "Execution constraints (required for this task):",
        "- This is a read-only/analysis task. Do NOT commit, push, create branches, or open PRs unless the user/task explicitly asked for code changes.",
        "- Inspect `git status` first. Do not commit or push files you did not modify. CI passing is required for PRs regardless of whether you introduced the failure.",
      );
      if (!placeholder) {
        lines.push(`- You are in an isolated git worktree on branch \`${branch}\`. Do not switch branches.`);
      } else {
        lines.push(`- Worktree isolation was not available (${branch}). Do NOT make git mutations.`);
      }
      lines.push("- Report findings with file paths and concrete evidence.");
      return lines.join("\n").trim() + "\n";
    }

    lines.push(
      "",
      "Git and PR requirements (required for this task):",
      "- Inspect `git status` first. Stage ONLY the files you modified. Do not commit unrelated files. CI passing is required for PRs regardless of whether you introduced the failure.",
    );
    if (placeholder) {
      lines.push(
        `- Worktree isolation was not available (${branch}). Do NOT commit to or push the main/master branch.`,
        "- Create a new branch from the current HEAD for this task: `git switch -c <name>` (or `git checkout -b <name>`).",
        "- Commit on that branch with a conventional message, e.g. `feat: <summary>`.",
        "- Push that branch: `git push -u origin <name>`.",
        "- Open a pull request with the GitHub CLI: `gh pr create --title \"<title>\" --body \"...\"` (base the default branch, head <name>).",
      );
    } else {
      lines.push(
        `- You are working in an isolated git worktree on task branch \`${branch}\` (already checked out). Do not switch to main/master or modify other worktrees.`,
        `- Stay on \`${branch}\` for this task. Do not create or switch to a different branch unless absolutely necessary; if you do, use that branch name consistently for push and PR.`,
        `- Commit on \`${branch}\` with a conventional message, e.g. \`feat: <summary>\`.`,
        "- Never force-push and never rewrite history.",
        `- Push the branch: \`git push -u origin ${branch}\`.`,
        "- Open a pull request with the GitHub CLI:",
        `  \`gh pr create --title "<title>" --body "..."\` (base the default branch, head \`${branch}\`).`,
      );
    }
    lines.push(
      "- The PR body must include: task id, root cause/summary, files changed, and tests run.",
      "- If `gh` is unavailable or not authenticated, write the PR body to a file and report the pushed branch plus manual PR instructions instead of failing silently.",
      "- Include the PR URL (or branch name + PR body path) in your final report.",
      "- After completing the task, ensure the worktree is clean (no uncommitted changes left behind).",
    );
    return lines.join("\n").trim() + "\n";
  }

  private resolveFollowupWorktree(projectPath: string, parentTaskID: string): string {
    const candidate = path.join(projectPath, ".quarterdeck", "worktrees", parentTaskID);
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      // fall through to the main project path
    }
    // Parent either ran without worktree isolation (non-git) or its worktree was
    // pruned; reuse the main path so the follow-up keeps the parent's directory.
    return projectPath;
  }

  private resolveProjectPath(task: Pick<TaskRow, "id" | "project_id">): string {
    if (task.project_id) {
      const project = this.db
        .prepare("SELECT path FROM projects WHERE id = ?")
        .get(task.project_id) as { path: string } | undefined;
      if (project?.path) return project.path;
    }
    try {
      fs.mkdirSync(this.generalWorkspace, { recursive: true });
    } catch {
      // best effort; runner will report a spawn/cwd error if unavailable
    }
    return this.generalWorkspace;
  }

  // Compatibility alias used by possible callers/tests.
  async runTask(task: { id: string; title?: string; goal: string; agent: string | null }, projectPath?: string): Promise<void> {
    if (projectPath) {
      await this.executeTask(task, projectPath);
      return;
    }
    const row = this.db
      .prepare("SELECT id, project_id FROM tasks WHERE id = ?")
      .get(task.id) as Pick<TaskRow, "id" | "project_id"> | undefined;
    await this.executeTask(task, this.resolveProjectPath(row ?? { id: task.id, project_id: null }));
  }

  async run(task: { id: string; goal: string; agent: string | null }, projectPath?: string): Promise<void> {
    return this.runTask(task, projectPath);
  }

  private recordProgress(taskID: string, event: unknown): void {
    try {
      const e = (event && typeof event === "object" ? event : {}) as Record<string, any>;
      const part = (e.part && typeof e.part === "object" ? e.part : {}) as Record<string, any>;
      const type = typeof e.type === "string" ? e.type : "event";
      if (type !== "text" && type !== "tool_use" && type !== "step_start" && type !== "step_finish" && type !== "retry" && type !== "error" && type !== "reasoning") return;
      const data: Record<string, unknown> = { kind: type };
      if (type === "text" && typeof part.text === "string") data.text = part.text.slice(0, 4000);
      if (type === "reasoning" && typeof part.text === "string") data.text = part.text.slice(0, 2000);
      if (type === "tool_use") {
        data.tool = typeof part.tool === "string" ? part.tool : "tool";
        const input = part.state?.input;
        if (input !== undefined) {
          try { data.input = JSON.stringify(input).slice(0, 1000); } catch { /* ignore */ }
        }
        data.status = part.state?.status;
      }
      if (type === "step_finish") {
        data.reason = part.reason;
        if (part.tokens) data.tokens = part.tokens;
        if (typeof part.cost === "number") data.cost = part.cost;
      }
      if (type === "error") {
        data.message = String(e.error?.message ?? e.message ?? part.message ?? "error").slice(0, 1000);
      }
      if (type === "retry") {
        data.attempt = typeof e.attempt === "number" ? e.attempt : undefined;
        data.nextRetryAt = typeof e.nextRetryAt === "number" ? e.nextRetryAt : undefined;
        if (e.error && typeof e.error === "object") {
          const err = e.error as Record<string, unknown>;
          data.errorType = typeof err.type === "string" ? err.type : undefined;
          data.errorMessage = typeof err.message === "string" ? String(err.message).slice(0, 1000) : undefined;
          data.retryAfterMs = typeof err.retryAfterMs === "number" ? err.retryAfterMs : undefined;
        }
      }
      this.emitEvent("task.progress", taskID, data);
      if (type === "error") {
        this.logger.error("task.progress.error", String(data.message ?? "task progress error"), { taskID, ...data });
      } else if (type === "retry") {
        this.logger.warn("task.progress.retry", "Task retry event", { taskID, ...data });
      } else {
        this.logger.debug("task.progress", `Task progress: ${type}`, { taskID, ...data });
      }
    } catch {
      // never break execution for a progress event
    }
  }

  private emitEvent(type: string, aggregateID: string, data: unknown): void {
    try {
      this.db
        .prepare("INSERT INTO events (id, type, aggregate_type, aggregate_id, data, created_at) VALUES (?, ?, ?, ?, ?, ?)")
        .run(randomUUID(), type, "task", aggregateID, JSON.stringify(data ?? {}), Date.now());
    } catch (error) {
      this.logger.warn("event.emit_failed", "Failed to persist task event", { type, aggregateID }, error);
    }
  }

  private async loop(): Promise<void> {
    while (!this.stopped) {
      try {
        await this.tick();
      } catch (error) {
        this.logger.error("executor.tick_failed", "Executor poll tick failed", {}, error);
      }
      if (this.stopped) break;
      await new Promise((resolve) => setTimeout(resolve, this.pollMs));
    }
  }
}

// Aliases and factory for compatibility.
export const DaemonExecutor = Executor;
export const TaskExecutor = Executor;
export const Scheduler = Executor;
export const OpenCodeExecutor = Executor;
export const TaskScheduler = Executor;
export const Poller = Executor;

export function createExecutor(dbOrOptions?: DatabaseSync | ExecutorOptions, options?: ExecutorOptions): Executor {
  return new Executor(dbOrOptions, options);
}

export default Executor;

/** Mark tasks left running by a previous daemon process as failed (interrupted). */
export function recoverInterruptedTasks(db: DatabaseSync): number {
  try {
    const now = Date.now();
    // Collect task + session detail so the failure is explainable after restart.
    const runningTasks = db.prepare("SELECT id, title FROM tasks WHERE status = 'running'").all() as Array<{ id: string; title: string }>;
    const activeSessions = db.prepare("SELECT id, task_id FROM sessions WHERE status = 'active'").all() as Array<{ id: string; task_id: string | null }>;
    const sessionsByTask = new Map<string, string[]>();
    for (const s of activeSessions) {
      if (!s.task_id) continue;
      const list = sessionsByTask.get(s.task_id) ?? [];
      list.push(s.id);
      sessionsByTask.set(s.task_id, list);
    }
    const reason = "interrupted: daemon restarted";
    const interruptedSessionIDs = new Set(activeSessions.map((s) => s.id));

    let taskCount = 0;
    let sessionCount = 0;
    // Per-task updates so each result carries its own structured context (agent, start time, sessions).
    for (const t of runningTasks) {
      const row = db.prepare("SELECT agent, started_at FROM tasks WHERE id = ?").get(t.id) as
        | { agent: string | null; started_at: number | null }
        | undefined;
      const result = {
        reason,
        detail: `Task was running when the daemon stopped (restart/update); output was not collected. Last progress is shown in live activity above.`,
        recoveredAt: now,
        agent: row?.agent ?? null,
        startedAt: row?.started_at ?? null,
        interruptedSessions: (sessionsByTask.get(t.id) ?? []).map((sid) => ({ sessionID: sid })),
      };
      db.prepare(
        "UPDATE tasks SET status = 'failed', result = ?, updated_at = ?, completed_at = COALESCE(completed_at, ?) WHERE id = ?",
      ).run(JSON.stringify(result), now, now, t.id);
      // Persist a lifecycle event so /api/tasks/:id/events can explain the failure.
      try {
        db
          .prepare("INSERT INTO events (id, type, aggregate_type, aggregate_id, data, created_at) VALUES (?, ?, 'task', ?, ?, ?)")
          .run(randomUUID(), "task.failed", t.id, JSON.stringify({ reason, detail: result.detail }), now);
      } catch {
        // ignore event insert failures
      }
      taskCount++;
    }
    // Interrupt any leftover active sessions (e.g. orphaned ones without a running task row).
    if (interruptedSessionIDs.size > 0) {
      const stmt = db.prepare("UPDATE sessions SET status = 'interrupted', ended_at = ?, updated_at = ? WHERE id = ?");
      for (const sid of interruptedSessionIDs) stmt.run(now, now, sid);
    }
    sessionCount = activeSessions.length;
    
    // Clean up stale local model leases held by interrupted sessions
    const staleLeasesCleaned = cleanupStaleLeases(db, interruptedSessionIDs, now);
    
    if (taskCount > 0 || sessionCount > 0 || staleLeasesCleaned > 0) {
      // Log recovery details for debugging; use a simple console since this runs before log service in some callers.
      console.log(`[recovery] interrupted ${taskCount} task(s), ${sessionCount} session(s), cleaned ${staleLeasesCleaned} lease(s)`);
      for (const t of runningTasks) console.log(`[recovery] task interrupted: ${t.id} ${t.title}`);
      for (const s of activeSessions) console.log(`[recovery] session interrupted: ${s.id} task=${s.task_id}`);
    }
    return taskCount;
  } catch (error) {
    console.error("[recovery] Failed to recover interrupted tasks:", error instanceof Error ? error.message : String(error));
    return 0;
  }
}

/**
 * Clean up local model leases held by sessions that were interrupted.
 * This allows other sessions to acquire those leases after daemon restart.
 */
function cleanupStaleLeases(db: DatabaseSync, interruptedSessionIDs: Set<string>, _now: number): number {
  let cleaned = 0;
  try {
    // Find leases held by interrupted sessions
    const staleLeases = db.prepare(
      "SELECT slot, holder_session_id, holder_request_id FROM local_leases"
    ).all() as Array<{ slot: string; holder_session_id: string | null; holder_request_id: string | null }>;
    
    for (const lease of staleLeases) {
      const holderID = lease.holder_session_id ?? lease.holder_request_id;
      if (holderID && interruptedSessionIDs.has(holderID)) {
        db.prepare("DELETE FROM local_leases WHERE slot = ?").run(lease.slot);
        cleaned++;
        console.log(`[recovery] released stale lease: ${lease.slot} (held by ${holderID})`);
      }
    }
  } catch (error) {
    console.error("[recovery] Lease cleanup failed:", error instanceof Error ? error.message : String(error));
  }
  return cleaned;
}
