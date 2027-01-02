import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { openDatabase } from "../../../src/daemon/db.js";
import { Executor, recoverInterruptedTasks } from "../../../src/daemon/executor.js";
import { createTask, getTask } from "../../../src/daemon/task-service.js";
import { updateSettings } from "../../../src/daemon/settings-service.js";

describe("executor", () => {
  it("runs general tasks in the general workspace", async () => {
    const db = openDatabase(":memory:");
    const generalWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), "quarterdeck-general-"));
    try {
      const task = createTask(db, { goal: "general task" });
      const seen: Array<{ projectPath: string; agent?: string; prompt: string }> = [];
      const executor = new Executor(db, {
        generalWorkspace,
        runner: async (input) => {
          seen.push({ projectPath: input.projectPath, agent: input.agent, prompt: input.prompt });
          return { code: 0, stdout: "", stderr: "", timedOut: false };
        },
      });

      await executor.tick();
      await executor.waitForIdle();

      expect(seen).toHaveLength(1);
      expect(seen[0].projectPath).toBe(generalWorkspace);
      expect(seen[0].agent).toBe("quick");
      expect(seen[0].prompt).toContain("general task");
      expect(seen[0].prompt).not.toContain("Open a pull request");
      expect(getTask(db, task.id)?.status).toBe("completed");
    } finally {
      fs.rmSync(generalWorkspace, { recursive: true, force: true });
    }
  });

  it("fails instead of running in the main project path when worktree isolation fails", async () => {
    const db = openDatabase(":memory:");
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "qd-exec-repo-"));
    try {
      execFileSync("git", ["init", "-b", "main"], { cwd: repo, stdio: "ignore" });
      execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo, stdio: "ignore" });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: repo, stdio: "ignore" });
      fs.writeFileSync(path.join(repo, "README.md"), "hello\n", "utf8");
      execFileSync("git", ["add", "README.md"], { cwd: repo, stdio: "ignore" });
      execFileSync("git", ["commit", "-m", "init"], { cwd: repo, stdio: "ignore" });

      // Make main dirty so the old code would have fallen back to main; and also
      // block the worktree path so creation fails, triggering the safety guard.
      fs.writeFileSync(path.join(repo, "README.md"), "dirty\n", "utf8");

      const task = createTask(db, { goal: "do not touch main", projectPath: repo, agent: "coder" });
      const blockedPath = path.join(repo, ".quarterdeck", "worktrees", task.id);
      fs.mkdirSync(path.dirname(blockedPath), { recursive: true });
      fs.writeFileSync(blockedPath, "not a directory", "utf8");

      const seen: string[] = [];
      const executor = new Executor(db, {
        runner: async (input) => {
          seen.push(input.projectPath);
          return { code: 0, stdout: "", stderr: "", timedOut: false };
        },
      });

      await executor.tick();
      await executor.waitForIdle();

      expect(seen).toHaveLength(0);
      const updated = getTask(db, task.id);
      expect(updated?.status).toBe("failed");
      expect(String(updated?.result ?? "")).toContain("refusing to run in main project path");
      // Main worktree content remains untouched by the executor.
      expect(fs.readFileSync(path.join(repo, "README.md"), "utf8")).toBe("dirty\n");
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  it("runs follow-up tasks in their parent's worktree and session", async () => {
    const db = openDatabase(":memory:");
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "qd-exec-followup-"));
    try {
      execFileSync("git", ["init", "-b", "main"], { cwd: repo, stdio: "ignore" });
      execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo, stdio: "ignore" });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: repo, stdio: "ignore" });
      fs.writeFileSync(path.join(repo, "README.md"), "hello\n", "utf8");
      execFileSync("git", ["add", "README.md"], { cwd: repo, stdio: "ignore" });
      execFileSync("git", ["commit", "-m", "init"], { cwd: repo, stdio: "ignore" });

      const captured: Array<{ projectPath: string; sessionID?: string; prompt: string }> = [];
      const runner = async (input: { projectPath: string; sessionID?: string; prompt: string }) => {
        captured.push({ projectPath: input.projectPath, sessionID: input.sessionID, prompt: input.prompt });
        return { code: 0, stdout: "", stderr: "", timedOut: false };
      };

      // Run the parent task to completion so its worktree exists.
      const parent = createTask(db, { goal: "initial work", projectPath: repo, agent: "coder" });
      const executor = new Executor(db, { runner });
      await executor.tick();
      await executor.waitForIdle();
      expect(getTask(db, parent.id)?.status).toBe("completed");

      const parentWorktree = path.join(repo, ".quarterdeck", "worktrees", parent.id);

      // Queue a follow-up that should continue the parent's session/worktree.
      const followup = createTask(db, {
        goal: "follow-up message",
        projectPath: repo,
        agent: "coder",
        parentTaskID: parent.id,
        policy: { sessionID: parent.id, followup: true },
      });
      await executor.tick();
      await executor.waitForIdle();

      expect(getTask(db, followup.id)?.status).toBe("completed");
      expect(captured).toHaveLength(2);
      const followupRun = captured[1];
      expect(followupRun.projectPath).toBe(parentWorktree);
      expect(followupRun.sessionID).toBe(`ses${parent.id}`);
      expect(followupRun.prompt).toBe("follow-up message\n");
      expect(followupRun.prompt).not.toContain("Open a pull request");
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  it("canonicalizes worktree paths for follow-up tasks created from within worktrees", async () => {
    const db = openDatabase(":memory:");
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "qd-exec-followup-wt-"));
    try {
      execFileSync("git", ["init", "-b", "main"], { cwd: repo, stdio: "ignore" });
      execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo, stdio: "ignore" });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: repo, stdio: "ignore" });
      fs.writeFileSync(path.join(repo, "README.md"), "hello\n", "utf8");
      execFileSync("git", ["add", "README.md"], { cwd: repo, stdio: "ignore" });
      execFileSync("git", ["commit", "-m", "init"], { cwd: repo, stdio: "ignore" });

      const captured: string[] = [];
      const runner = async (input: { projectPath: string }) => {
        captured.push(input.projectPath);
        return { code: 0, stdout: "", stderr: "", timedOut: false };
      };

      // Run the parent task to completion so its worktree exists.
      const parent = createTask(db, { goal: "initial work", projectPath: repo, agent: "coder" });
      const executor = new Executor(db, { runner });
      await executor.tick();
      await executor.waitForIdle();
      expect(getTask(db, parent.id)?.status).toBe("completed");

      const parentWorktree = path.join(repo, ".quarterdeck", "worktrees", parent.id);

      // Simulate a follow-up task created from within the worktree (e.g., via platform_delegate).
      // The projectPath would be the worktree path, not the repo root.
      const followup = createTask(db, {
        goal: "follow-up from worktree",
        projectPath: parentWorktree, // Worktree path, not repo root
        agent: "coder",
        parentTaskID: parent.id,
        policy: { sessionID: parent.id, followup: true },
      });
      await executor.tick();
      await executor.waitForIdle();

      expect(getTask(db, followup.id)?.status).toBe("completed");
      expect(captured).toHaveLength(2);
      // The follow-up should run in the parent's worktree, not a nested .quarterdeck path.
      const followupPath = captured[1];
      expect(followupPath).toBe(parentWorktree);
      // Ensure no double .quarterdeck path was created.
      expect(followupPath).not.toContain(".quarterdeck/.quarterdeck");
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  it("launches all ready tasks rather than blocking on the first", async () => {
    const db = openDatabase(":memory:");
    const generalWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), "quarterdeck-conc-"));
    try {
      const a = createTask(db, { goal: "task a" });
      const b = createTask(db, { goal: "task b" });

      let release: (() => void) | undefined;
      const gate = new Promise<void>((resolve) => { release = resolve; });

      const started: string[] = [];
      const executor = new Executor(db, {
        generalWorkspace,
        maxConcurrent: 8,
        runner: async (input) => {
          started.push(input.prompt);
          await gate;
          return { code: 0, stdout: "", stderr: "", timedOut: false };
        },
      });

      await executor.tick();

      // Both tasks were claimed and started without waiting for the first to finish.
      expect(started).toHaveLength(2);
      expect(getTask(db, a.id)?.status).toBe("running");
      expect(getTask(db, b.id)?.status).toBe("running");

      release?.();
      await executor.waitForIdle();
      expect(getTask(db, a.id)?.status).toBe("completed");
      expect(getTask(db, b.id)?.status).toBe("completed");
    } finally {
      fs.rmSync(generalWorkspace, { recursive: true, force: true });
    }
  });

  it("records structured failure details when recovery interrupts running tasks", () => {
    const db = openDatabase(":memory:");
    const project = createProject(db, "/tmp/recover-proj", "recover-proj");
    const task = createTask(db, { projectPath: "/tmp/recover-proj", goal: "interrupted work" });
    db.prepare("UPDATE tasks SET status = 'running', started_at = ? WHERE id = ?").run(Date.now(), task.id);
    db.prepare(
      `INSERT INTO sessions (id, task_id, agent, model_provider, model_id, status, started_at, updated_at)
       VALUES (?, ?, ?, NULL, NULL, 'active', ?, ?)`
    ).run("session-1", task.id, "orchestrator", Date.now(), Date.now());

    const count = recoverInterruptedTasks(db);
    expect(count).toBe(1);

    const failed = getTask(db, task.id);
    expect(failed?.status).toBe("failed");
    const result = JSON.parse(failed?.result ?? "{}") as Record<string, unknown>;
    expect(result.reason).toBe("interrupted: daemon restarted");
    expect(typeof result.recoveredAt).toBe("number");
    expect(Array.isArray(result.interruptedSessions)).toBe(true);
    expect((result.interruptedSessions as Array<{ sessionID?: string }>).some((s) => s.sessionID === "session-1")).toBe(true);

    // A task.failed event must be persisted so the dashboard can explain the failure.
    const events = db
      .prepare("SELECT type, data FROM events WHERE aggregate_type = 'task' AND aggregate_id = ? ORDER BY created_at ASC")
      .all(task.id) as Array<{ type: string; data: string }>;
    const failedEvent = events.find((e) => e.type === "task.failed");
    expect(failedEvent).toBeDefined();
    const eventData = JSON.parse(failedEvent?.data ?? "{}") as Record<string, unknown>;
    expect(eventData.reason).toBe("interrupted: daemon restarted");
    expect(String(eventData.detail)).toContain("daemon");

    const session = db.prepare("SELECT status FROM sessions WHERE id = ?").get("session-1") as { status?: string } | undefined;
    expect(session?.status).toBe("interrupted");
    void project;
  });

  it("includes acceptance criteria object in prompt for bugfix tasks", async () => {
    const db = openDatabase(":memory:");
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "qd-exec-acceptance-"));
    try {
      execFileSync("git", ["init", "-b", "main"], { cwd: repo, stdio: "ignore" });
      execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo, stdio: "ignore" });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: repo, stdio: "ignore" });
      fs.writeFileSync(path.join(repo, "README.md"), "hello\n", "utf8");
      execFileSync("git", ["add", "README.md"], { cwd: repo, stdio: "ignore" });
      execFileSync("git", ["commit", "-m", "init"], { cwd: repo, stdio: "ignore" });

      createTask(db, {
        projectPath: repo,
        goal: "fix the bug",
        agent: "coder",
        acceptance: { prRequired: true, testsPass: true, addTests: true },
      });

      const captured: string[] = [];
      const executor = new Executor(db, {
        runner: async (input) => {
          captured.push(input.prompt);
          return { code: 0, stdout: "", stderr: "", timedOut: false };
        },
      });

      await executor.tick();
      await executor.waitForIdle();

      expect(captured).toHaveLength(1);
      const prompt = captured[0];
      expect(prompt).toContain("PR creation is required");
      expect(prompt).toContain("All tests must pass");
      expect(prompt).toContain("add tests to confirm the fix works");
      expect(prompt).toContain("fix the bug");
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  it("applies task timeout setting changes made after executor startup", async () => {
    const db = openDatabase(":memory:");
    const generalWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), "qd-exec-timeout-live-"));
    const savedEnv = process.env.QUARTERDECK_TASK_TIMEOUT_MS;
    delete process.env.QUARTERDECK_TASK_TIMEOUT_MS;
    try {
      // Executor starts with default 30 min settings.
      const seen: Array<number | undefined> = [];
      const executor = new Executor(db, {
        generalWorkspace,
        runner: async (input) => {
          seen.push(input.timeoutMs);
          return { code: 0, stdout: "", stderr: "", timedOut: false };
        },
      });

      // User changes the timeout window to 4 hours through the settings API while daemon is running.
      updateSettings(db, { taskTimeoutMs: 14400000 });

      const task = createTask(db, { goal: "long running task" });
      await executor.tick();
      await executor.waitForIdle();

      expect(seen).toEqual([14400000]);
      expect(getTask(db, task.id)?.status).toBe("completed");
    } finally {
      if (savedEnv !== undefined) process.env.QUARTERDECK_TASK_TIMEOUT_MS = savedEnv;
      fs.rmSync(generalWorkspace, { recursive: true, force: true });
    }
  });

  it("honors QUARTERDECK_TASK_TIMEOUT_MS over the platform settings", async () => {
    const db = openDatabase(":memory:");
    const generalWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), "qd-exec-timeout-env-"));
    const savedEnv = process.env.QUARTERDECK_TASK_TIMEOUT_MS;
    process.env.QUARTERDECK_TASK_TIMEOUT_MS = "7200000";
    try {
      updateSettings(db, { taskTimeoutMs: 1800000 });
      const seen: Array<number | undefined> = [];
      const executor = new Executor(db, {
        generalWorkspace,
        runner: async (input) => {
          seen.push(input.timeoutMs);
          return { code: 0, stdout: "", stderr: "", timedOut: false };
        },
      });

      const task = createTask(db, { goal: "env timeout task" });
      await executor.tick();
      await executor.waitForIdle();

      expect(seen).toEqual([7200000]);
      expect(getTask(db, task.id)?.status).toBe("completed");
    } finally {
      if (savedEnv !== undefined) {
        process.env.QUARTERDECK_TASK_TIMEOUT_MS = savedEnv;
      } else {
        delete process.env.QUARTERDECK_TASK_TIMEOUT_MS;
      }
      fs.rmSync(generalWorkspace, { recursive: true, force: true });
    }
  });
});

function createProject(db: ReturnType<typeof openDatabase>, pathValue: string, name: string): { id: string } {
  const now = Date.now();
  db.prepare("INSERT INTO projects (id, name, path, settings, created_at, updated_at) VALUES (?, ?, ?, '{}', ?, ?)").run(
    "proj-" + pathValue,
    name,
    pathValue,
    now,
    now,
  );
  return { id: "proj-" + pathValue };
}
