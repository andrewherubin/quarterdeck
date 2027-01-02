import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openDatabase } from "../../../src/daemon/db.js";
import { Executor } from "../../../src/daemon/executor.js";
import { createLogService } from "../../../src/daemon/log-service.js";
import { createTask, ensureProject, getTask } from "../../../src/daemon/task-service.js";

let tempDir: string | undefined;

afterEach(() => {
  try {
    if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  } catch {
    // ignore
  }
  tempDir = undefined;
});

describe("executor logging", () => {
  it("logs task lifecycle, progress errors, and failure details", async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "qd-exec-log-"));
    const db = openDatabase(":memory:");
    ensureProject(db, path.join(tempDir, "proj"), "proj");
    const task = createTask(db, { projectPath: path.join(tempDir, "proj"), goal: "do work", agent: "coder" });
    const logs = createLogService({ home: tempDir, version: "1.0.0", level: "debug" });

    const executor = new Executor(db, {
      logger: logs.child("executor"),
      runner: async (input) => {
        input.onEvent?.({ type: "error", error: { message: "provider hiccup" } }, "");
        return { code: 2, stdout: "some output", stderr: "stderr detail here", timedOut: false };
      },
    });
    await executor.executeTask(task, path.join(tempDir, "proj"));

    const records = logs.query({ scope: "executor", limit: 100 });
    const events = records.map((r) => r.event);
    expect(events).toContain("task.started");
    expect(events).toContain("task.progress.error");
    expect(events).toContain("task.failed");
    const failed = records.find((r) => r.event === "task.failed");
    expect(failed?.data?.taskID).toBe(task.id);
    expect(String(failed?.data?.stderrTail)).toContain("stderr detail here");
    expect(getTask(db, task.id)?.status).toBe("failed");
    db.close();
  });

  it("logs thrown runner errors with stack traces", async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "qd-exec-log-"));
    const db = openDatabase(":memory:");
    ensureProject(db, path.join(tempDir, "proj"), "proj");
    const task = createTask(db, { projectPath: path.join(tempDir, "proj"), goal: "explode", agent: "coder" });
    const logs = createLogService({ home: tempDir, version: "1.0.0", level: "debug" });

    const executor = new Executor(db, {
      logger: logs.child("executor"),
      runner: async () => {
        throw new Error("runner exploded");
      },
    });
    await executor.executeTask(task, path.join(tempDir, "proj"));

    const failed = logs.query({ scope: "executor", q: "runner exploded" })[0];
    expect(failed?.level).toBe("error");
    expect(failed?.err?.message).toContain("runner exploded");
    expect(failed?.err?.stack).toContain("runner exploded");
    expect(getTask(db, task.id)?.status).toBe("failed");
    db.close();
  });

  it("logs retry events with attempt, nextRetryAt, and error details", async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "qd-exec-log-retry-"));
    const db = openDatabase(":memory:");
    ensureProject(db, path.join(tempDir, "proj"), "proj");
    const task = createTask(db, { projectPath: path.join(tempDir, "proj"), goal: "retry me", agent: "coder" });
    const logs = createLogService({ home: tempDir, version: "1.0.0", level: "debug" });

    const executor = new Executor(db, {
      logger: logs.child("executor"),
      runner: async (input) => {
        input.onEvent?.({
          type: "retry",
          attempt: 2,
          nextRetryAt: 1798816866019,
          error: {
            type: "provider.free-limit",
            message: "Free usage limit reached",
            status: 429,
            retryAfterMs: 4400000,
          },
        }, "");
        return { code: 0, stdout: "ok", stderr: "", timedOut: false };
      },
    });
    await executor.executeTask(task, path.join(tempDir, "proj"));

    const records = logs.query({ scope: "executor", limit: 100 });
    const retryRecord = records.find((r) => r.event === "task.progress.retry");
    expect(retryRecord).toBeDefined();
    expect(retryRecord?.data?.taskID).toBe(task.id);
    expect(retryRecord?.data?.attempt).toBe(2);
    expect(retryRecord?.data?.nextRetryAt).toBe(1798816866019);
    expect(retryRecord?.data?.errorType).toBe("provider.free-limit");
    expect(retryRecord?.data?.errorMessage).toBe("Free usage limit reached");
    expect(retryRecord?.data?.retryAfterMs).toBe(4400000);
    db.close();
  });
});
