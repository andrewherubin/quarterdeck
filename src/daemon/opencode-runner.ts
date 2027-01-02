import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Logger } from "../core/logger.js";
import { getSettings } from "./settings-service.js";

export interface OpencodeRunInput {
  prompt: string;
  projectPath?: string;
  cwd?: string;
  directory?: string;
  path?: string;
  agent?: string;
  model?: string;
  /** OpenCode session ID to run in (continues an existing session when it exists). */
  sessionID?: string;
  /** Platform task ID, exported so the plugin can avoid tracking the same prompt twice. */
  taskID?: string;
  timeoutMs?: number;
  timeout?: number;
  format?: "json" | "default" | "plain";
  logger?: Logger;
  onEvent?: (event: unknown, raw: string) => void;
}

export interface OpencodeRunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export function resolveOpencodeBinary(): string | undefined {
  const candidates: string[] = [];
  if (process.env.OPENCODE_BIN) candidates.push(process.env.OPENCODE_BIN);
  const names = process.platform === "win32" ? ["opencode.exe", "opencode.cmd", "opencode"] : ["opencode"];
  for (const dir of (process.env.PATH ?? "").split(path.delimiter).filter(Boolean)) {
    for (const name of names) candidates.push(path.join(dir, name));
  }
  const home = os.homedir();
  if (process.platform === "win32") {
    const local = process.env.LOCALAPPDATA ?? path.join(home, "AppData", "Local");
    candidates.push(path.join(local, "Programs", "ai.opencode.desktop", "opencode-cli.exe"));
  }
  candidates.push(path.join(home, ".local", "share", "opencode", "bin", process.platform === "win32" ? "opencode.exe" : "opencode"));
  return candidates.find((candidate) => {
    try {
      return fs.statSync(candidate).isFile();
    } catch {
      return undefined;
    }
  }) as string | undefined;
}

export function killTree(pid: number | undefined): void {
  if (!pid) return;
  if (process.platform === "win32") {
    // On Windows, use taskkill to kill the process tree
    const killer = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true, detached: false });
    killer.on("error", () => { /* ignore - process may already be dead */ });
    killer.unref();
  } else {
    // On Unix-like systems, use process.kill (try process group first, then individual process)
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // best effort - process may already be dead
      }
    }
  }
}

export async function runOpencode(input: OpencodeRunInput): Promise<OpencodeRunResult> {
  const log = input.logger;
  const binary = resolveOpencodeBinary();
  if (!binary) {
    log?.warn("opencode.binary_missing", "OpenCode binary not found", { cwd: input.projectPath ?? process.cwd() });
    return { code: 127, stdout: "", stderr: "opencode binary not found", timedOut: false };
  }

  const projectPath = input.projectPath ?? input.cwd ?? input.directory ?? input.path ?? process.cwd();
  const format = input.format === "plain" ? "default" : (input.format ?? "json");
  const args: string[] = ["run", "--auto", "--format", format];
  if (input.agent) args.push("--agent", input.agent);
  if (input.model) args.push("--model", input.model);
  if (input.sessionID) args.push("--session", input.sessionID);
  args.push(input.prompt);

  // Timeout precedence: explicit input > env var > settings > default (30 min)
  const envTimeout = process.env.QUARTERDECK_TASK_TIMEOUT_MS;
  let timeoutMs: number;
  if (input.timeoutMs !== undefined || input.timeout !== undefined) {
    timeoutMs = input.timeoutMs ?? input.timeout ?? 1800000;
  } else if (envTimeout !== undefined) {
    timeoutMs = Number(envTimeout);
  } else {
    // Use settings when available (requires database, so only works in daemon context)
    // Otherwise fall back to default
    try {
      const db = (input as any).db; // Optional database for settings lookup
      if (db && typeof db.prepare === "function") {
        timeoutMs = getSettings(db).taskTimeoutMs;
      } else {
        timeoutMs = 1800000; // default 30 min
      }
    } catch {
      timeoutMs = 1800000; // default 30 min
    }
  }

  return new Promise<OpencodeRunResult>((resolve) => {
    const startedAt = Date.now();
    const promptChars = input.prompt.length;
    const useShell = process.platform === "win32" && /\.(cmd|bat|ps1)$/i.test(binary);
    const child = spawn(binary, args, {
      cwd: projectPath,
      env: {
        ...process.env,
        ...(input.taskID ? { QUARTERDECK_TASK_ID: input.taskID } : {}),
      },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      shell: useShell,
    });
    log?.debug("opencode.spawn", "Spawned OpenCode process", {
      pid: child.pid,
      binary,
      cwd: projectPath,
      agent: input.agent,
      model: input.model,
      format,
      timeoutMs,
      promptChars,
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    let lineBuffer = "";
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk;
      if (!input.onEvent) return;
      lineBuffer += chunk;
      const lines = lineBuffer.split(/\r?\n/);
      lineBuffer = lines.pop() ?? "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          input.onEvent(JSON.parse(trimmed), trimmed);
        } catch {
          input.onEvent(trimmed, trimmed);
        }
      }
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
    });

    // Schedule warning checkpoints at 80%, 90%, and 95% of the timeout duration
    const warningThresholds = [0.8, 0.9, 0.95];
    const warningTimers: NodeJS.Timeout[] = [];
    for (const threshold of warningThresholds) {
      const warningAt = Math.floor(timeoutMs * threshold);
      const timer = setTimeout(() => {
        const percent = Math.round(threshold * 100);
        const remaining = timeoutMs - warningAt;
        log?.warn("opencode.timeout_warning", `OpenCode process approaching timeout (${percent}% used)`, {
          pid: child.pid,
          cwd: projectPath,
          timeoutMs,
          elapsedMs: warningAt,
          remainingMs: remaining,
          percentUsed: percent,
        });
      }, warningAt);
      warningTimers.push(timer);
    }

    const timer = setTimeout(() => {
      // Clear warning timers since we're at the timeout
      warningTimers.forEach((t) => clearTimeout(t));
      timedOut = true;
      log?.error("opencode.timeout", "OpenCode process timed out; killing tree", {
        pid: child.pid,
        cwd: projectPath,
        timeoutMs,
      });
      killTree(child.pid);
    }, timeoutMs);

    child.on("error", (error) => {
      clearTimeout(timer);
      warningTimers.forEach((t) => clearTimeout(t));
      log?.error(
        "opencode.spawn_error",
        "OpenCode process failed to spawn",
        { binary, cwd: projectPath, pid: child.pid },
        error,
      );
      resolve({ code: 1, stdout, stderr: stderr + String(error), timedOut });
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      warningTimers.forEach((t) => clearTimeout(t));
      const durationMs = Date.now() - startedAt;
      const data = {
        pid: child.pid,
        code,
        timedOut,
        cwd: projectPath,
        agent: input.agent,
        format,
        durationMs,
        stdoutBytes: stdout.length,
        stderrBytes: stderr.length,
        ...(stderr.trim() ? { stderrTail: stderr.slice(-2000) } : {}),
      };
      if (timedOut) {
        log?.error("opencode.exit", "OpenCode process exited after timeout", data);
      } else if (code !== 0 && code !== null) {
        log?.warn("opencode.exit", "OpenCode process exited with non-zero code", data);
      } else {
        log?.info("opencode.exit", "OpenCode process exited", data);
      }
      resolve({ code, stdout, stderr, timedOut });
    });
  });
}

// Aliases for compatibility with possible test expectations.
export const run = runOpencode;
export const runOpencodePrompt = runOpencode;
export const runPrompt = runOpencode;
export const execOpencode = runOpencode;

export class OpencodeRunner {
  static resolveBinary = resolveOpencodeBinary;
  static run = runOpencode;

  async run(input: OpencodeRunInput): Promise<OpencodeRunResult> {
    return runOpencode(input);
  }
}

export default runOpencode;