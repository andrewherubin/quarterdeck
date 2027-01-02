import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openDatabase } from "../../../src/daemon/db.js";
import type { DatabaseSync } from "node:sqlite";
import { createLogService } from "../../../src/daemon/log-service.js";
import {
  buildBugfixPrompt,
  createBugfixTask,
  getDiagnostic,
  listDiagnostics,
  resolveBugfixRepoPath,
} from "../../../src/daemon/bugfix-service.js";
import { createTask, ensureProject, updateTaskStatus } from "../../../src/daemon/task-service.js";
import { randomUUID } from "node:crypto";

describe("daemon bugfix service", () => {
  let tempRoot: string;
  let home: string;
  let repo: string;
  let db: DatabaseSync;
  let clock: number;
  let logs: ReturnType<typeof createLogService>;

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "qd-bugfix-"));
    home = path.join(tempRoot, "home");
    repo = path.join(tempRoot, "repo");
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
    db = openDatabase(":memory:");
    clock = Date.UTC(2026, 3, 1, 15, 0, 0);
    logs = createLogService({ home, version: "9.9.9", level: "debug", now: () => clock });

    logs.log("info", "daemon", "daemon.started", "started fine");
    clock += 100;
    logs.log("warn", "http", "http.request", "POST /api/run 500", { status: 500 });
    clock += 100;
    logs.log("error", "executor", "task.failed", "Task execution failed", { taskID: "t1" }, new Error("spawn failed"));
    clock += 100;
  });

  afterEach(() => {
    try {
      db.close();
    } catch {
      // ignore
    }
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  it("creates a diagnostic bundle and an agent task that opens a PR", () => {
    const result = createBugfixTask(
      db,
      logs,
      { description: "Tasks fail immediately on spawn", projectPath: repo },
      { home, version: "9.9.9", now: () => clock },
    );
    const { diagnostic, task, bundlePath } = result;

    expect(diagnostic.kind).toBe("bugfix");
    expect(diagnostic.title).toBe("Tasks fail immediately on spawn");
    expect(diagnostic.status).toBe("queued");
    expect(diagnostic.task_id).toBe(task.id);
    expect(diagnostic.bundle_path).toBe(bundlePath);
    expect(diagnostic.task_status).toBe("queued");

    const policy = JSON.parse(task.policy);
    expect(policy.kind).toBe("bugfix");
    expect(policy.diagnosticsId).toBe(diagnostic.id);
    expect(policy.createPR).toBe(true);
    expect(policy.repoPath).toBe(path.resolve(repo));
    expect(policy.origin).not.toBe("opencode");
    expect(task.agent).toBe("coder");
    expect(task.title).toBe("Fix: Tasks fail immediately on spawn");

    // Acceptance criteria includes addTests requirement.
    const acceptance = JSON.parse(task.acceptance);
    expect(acceptance.prRequired).toBe(true);
    expect(acceptance.testsPass).toBe(true);
    expect(acceptance.addTests).toBe(true);

    // Prompt has workflow/safety instructions and points to logs search (no bundled log dump).
    expect(task.goal).toContain(diagnostic.id);
    expect(task.goal).toContain(bundlePath);
    expect(task.goal).toContain(`fix/qd-${diagnostic.id.slice(0, 8)}`);
    expect(task.goal).toContain("gh pr create");
    expect(task.goal).toContain("npm run typecheck");
    expect(task.goal).toContain("Stage ONLY the files you modified");
    expect(task.goal).toContain("CI passing is required");
    expect(task.goal).toContain("search the logs as needed");
    expect(task.goal).toContain("logs are NOT bundled");
    expect(task.goal).toContain("agentos logs");
    expect(task.goal).toContain("--level warn");
    expect(task.goal).toContain("/api/logs?");
    expect(task.goal).toContain(logs.dir);
    // Test requirement is explicit, not soft.
    expect(task.goal).toContain("Add a focused regression test");
    expect(task.goal).toContain("tests added");
    expect(task.goal).not.toContain("whenever feasible");
    // Raw log payload should not be inlined in the prompt.
    expect(task.goal).not.toContain("spawn failed");
    expect(task.goal).not.toContain("Task execution failed");

    // Default minimum level is warn: info record excluded, warn + error included.
    const summary = JSON.parse(diagnostic.summary);
    expect(summary.total).toBe(2);
    expect(summary.byLevel).toEqual({ warn: 1, error: 1 });
    expect(summary.window.level).toBe("warn");

    // Bundle persisted with metadata/evidence sections, but NO bundled log records.
    const bundle = JSON.parse(fs.readFileSync(bundlePath, "utf8"));
    expect(bundle.diagnosticId).toBe(diagnostic.id);
    expect(bundle.logsIncluded).toBe(false);
    expect(bundle.logs).toBeUndefined();
    expect(bundle.query).toEqual(expect.objectContaining({ level: "warn", limit: 300 }));
    expect(bundle.summary.total).toBe(2);
    expect(Array.isArray(bundle.failedTasks)).toBe(true);
    expect(Array.isArray(bundle.alerts)).toBe(true);
    expect(bundle.version).toBe("9.9.9");

    const listed = listDiagnostics(db);
    expect(listed).toHaveLength(1);
    expect(listed[0].id).toBe(diagnostic.id);
    expect(listed[0].task_status).toBe("queued");
    expect(getDiagnostic(db, diagnostic.id)?.id).toBe(diagnostic.id);
  });

  it("includes failed tasks and open alerts in the bundle", () => {
    const project = ensureProject(db, repo, "quarterdeck");
    const failedTask = createTask(db, { projectPath: repo, goal: "do a thing" });
    updateTaskStatus(db, failedTask.id, "failed", { reason: "kaboom", stderr: "stack trace here" });
    expect(project.id).toBeTruthy();
    db.prepare(
      "INSERT INTO alerts (id, type, severity, title, message, data, created_at) VALUES (?, ?, ?, ?, ?, '{}', ?)",
    ).run(randomUUID(), "budget", "warning", "Budget near limit", "80% used", clock);

    const { bundlePath } = createBugfixTask(
      db,
      logs,
      { description: "check evidence", projectPath: repo },
      { home, now: () => clock },
    );
    const bundle = JSON.parse(fs.readFileSync(bundlePath, "utf8"));
    expect(bundle.failedTasks).toHaveLength(1);
    expect(bundle.failedTasks[0].id).toBe(failedTask.id);
    expect(bundle.failedTasks[0].result).toContain("kaboom");
    expect(bundle.alerts).toHaveLength(1);
    expect(bundle.alerts[0].type).toBe("budget");
  });

  it("respects an explicit info level and createPR false", () => {
    const { task, diagnostic } = createBugfixTask(
      db,
      logs,
      { title: "Include info logs", level: "info", projectPath: repo, createPR: false },
      { home, now: () => clock },
    );
    expect(JSON.parse(diagnostic.summary).total).toBe(3);
    expect(JSON.parse(task.policy).createPR).toBe(false);
    expect(task.goal).not.toContain("gh pr create");
    expect(task.goal).toContain("Do not push branches or open a pull request");
  });

  it("rejects a non-git directory and resolves repo paths", () => {
    const nonGit = path.join(tempRoot, "plain");
    fs.mkdirSync(nonGit, { recursive: true });
    expect(() =>
      createBugfixTask(db, logs, { description: "x", projectPath: nonGit }, { home, now: () => clock }),
    ).toThrow(/not_a_git_repo/);

    expect(resolveBugfixRepoPath(db, repo, {})).toBe(path.resolve(repo));
    expect(resolveBugfixRepoPath(db, path.join(tempRoot, "missing"), { QUARTERDECK_REPO_PATH: repo })).toBe(
      path.resolve(repo),
    );
  });

  it("throws repo_not_found when no checkout is configured", () => {
    const previous = process.cwd();
    try {
      process.chdir(tempRoot);
      const savedRepoEnv = process.env.QUARTERDECK_REPO_PATH;
      delete process.env.QUARTERDECK_REPO_PATH;
      try {
        expect(() =>
          createBugfixTask(db, logs, { description: "no repo" }, { home, now: () => clock }),
        ).toThrow(/repo_not_found/);
      } finally {
        if (savedRepoEnv !== undefined) process.env.QUARTERDECK_REPO_PATH = savedRepoEnv;
      }
    } finally {
      process.chdir(previous);
    }
  });

  it("builds a prompt that omits PR steps when createPR is false", () => {
    const prompt = buildBugfixPrompt({
      title: "Crash",
      description: "details",
      diagnosticId: "abcdef12-3456-7890-abcd-ef1234567890",
      repoPath: repo,
      bundlePath: path.join(home, "diagnostics", "x.json"),
      summary: {
        total: 1,
        window: { since: 1, until: 2, level: "warn" },
        byLevel: { warn: 1 },
        byScope: { daemon: 1 },
        byEvent: { x: 1 },
      },
      query: { since: 1, until: 2, level: "warn", scope: "daemon", q: "boom", limit: 50 },
      logsDir: path.join(home, "logs"),
      createPR: false,
    });
    expect(prompt).toContain("abcdef12-3456-7890-abcd-ef1234567890");
    expect(prompt).not.toContain("gh pr create");
    // Search instructions present; no bundled log excerpt.
    expect(prompt).toContain("search the logs as needed");
    expect(prompt).toContain("agentos logs --level warn");
    expect(prompt).toContain("--scope");
    expect(prompt).toContain("--q");
    expect(prompt).toContain("/api/logs?");
    expect(prompt).toContain("logs are NOT bundled");
    expect(prompt).not.toContain("Log evidence excerpt:");
  });
});
