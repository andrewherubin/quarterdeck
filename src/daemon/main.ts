import http from "node:http";
import fs, { mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openDatabase } from "./db.js";
import { handleRequest } from "./api.js";
import { serveStatic } from "./static.js";
import { Executor, recoverInterruptedTasks } from "./executor.js";
import { createLogService } from "./log-service.js";
import { getSettings } from "./settings-service.js";
import { parseLogLevel } from "../core/logger.js";
import { ensureGeneralWorkspaceDir, platformHome } from "./paths.js";
import { classifyListenError } from "./listen-errors.js";

function legacyHome(): string {
  // Only the OS-default legacy location; AGENT_PLATFORM_HOME always points at the new home.
  if (process.platform === "win32") {
    return path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"), "opencode-agent-platform");
  }
  return path.join(os.homedir(), ".local", "share", "opencode-agent-platform");
}

function migrateLegacyHome(newHome: string): void {
  try {
    if (fs.existsSync(path.join(newHome, "platform.db"))) return;
    const oldHome = legacyHome();
    if (!fs.existsSync(oldHome)) return;
    fs.mkdirSync(newHome, { recursive: true });
    for (const entry of fs.readdirSync(oldHome)) {
      const from = path.join(oldHome, entry);
      const to = path.join(newHome, entry);
      try {
        if (fs.statSync(from).isFile()) fs.copyFileSync(from, to);
      } catch { /* ignore */ }
    }
    console.log(`migrated legacy data from ${oldHome} -> ${newHome}`);
  } catch {
    // migration is best-effort
  }
}

function readVersion(): string {
  const fromEnv = (process.env.AGENT_PLATFORM_VERSION ?? "").trim();
  if (fromEnv) return fromEnv;
  const candidates: string[] = [];
  try {
    candidates.push(fileURLToPath(new URL("../package.json", import.meta.url)));
  } catch {
    // ignore
  }
  candidates.push(path.resolve(process.cwd(), "package.json"));
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (typeof resourcesPath === "string") {
    candidates.push(path.join(resourcesPath, "package.json"));
  }
  for (const pkgPath of candidates) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { version?: string };
      if (pkg.version) return pkg.version;
    } catch {
      // try next candidate
    }
  }
  return "0.0.0";
}

const home = platformHome();
migrateLegacyHome(home);
mkdirSync(home, { recursive: true });
const generalWorkspace = ensureGeneralWorkspaceDir(home);
const dbPath = process.env.AGENT_PLATFORM_DB ?? path.join(home, "platform.db");
const db = openDatabase(dbPath);
const port = Number(process.env.AGENT_PLATFORM_PORT ?? 4097);
const startedAt = Date.now();
const version = readVersion();

const settings = getSettings(db);
const logs = createLogService({
  home,
  version,
  level: parseLogLevel(process.env.QUARTERDECK_LOG_LEVEL ?? settings.logLevel, "info"),
  retentionDays: Number(process.env.QUARTERDECK_LOG_RETENTION_DAYS ?? settings.logRetentionDays) || settings.logRetentionDays,
});

const recovered = recoverInterruptedTasks(db);
if (recovered > 0) {
  logs.log("info", "daemon", "tasks.recovered_interrupted", "Recovered interrupted tasks on startup", {
    count: recovered,
  });
}
const executor = new Executor(db, {
  maxConcurrent: settings.maxConcurrentTasks,
  pollMs: 500,
  generalWorkspace,
  useWorktrees: true,
  logger: logs.child("executor"),
  timeoutMs: settings.taskTimeoutMs,
});

logs.log("info", "daemon", "daemon.starting", "Quarterdeck daemon starting", {
  version,
  pid: process.pid,
  port,
  dbPath,
  home,
  logDir: logs.dir,
  logLevel: logs.level,
  recoveredInterruptedTasks: recovered,
});

const server = http.createServer((req, res) => {
  const requestStartedAt = Date.now();
  const method = (req.method ?? "GET").toUpperCase();
  let pathname = req.url ?? "/";
  try {
    pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
  } catch {
    // keep raw url
  }

  res.on("finish", () => {
    try {
      if (!pathname.startsWith("/api/")) return;
      const status = res.statusCode;
      const durationMs = Date.now() - requestStartedAt;
      const level = status >= 500 ? "error" : status >= 400 ? "warn" : method === "GET" ? "debug" : "info";
      logs.log(level, "http", "http.request", `${method} ${pathname} ${status}`, {
        method,
        pathname,
        status,
        durationMs,
      });
    } catch {
      // never let request logging break a response
    }
  });

  void (async () => {
    // Serve built UI static files (ui/dist) before API/404 handling.
    if (await serveStatic(req, res)) return;
    await handleRequest(req, res, db, { startedAt, home, version, logs });
  })().catch((error) => {
    logs.log("error", "http", "http.unhandled", "Unhandled request error", { method, pathname }, error);
    if (!res.headersSent) {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ code: "internal_error", message: "Internal server error" }));
    } else {
      res.end();
    }
    console.error("Unhandled request error:", error);
  });
});

// Handle bind failures without an uncaught exception. A second daemon that tries
// to bind the port after the plugin/CLI/desktop raced to start one another used to
// crash here (EADDRINUSE), which marked every in-flight task — including delegated
// subagent tasks — as "interrupted: daemon restarted". Resolve the race cleanly.
server.on("error", (error) => {
  const err = error as NodeJS.ErrnoException;
  void (async () => {
    try {
      const outcome = await classifyListenError(err, port);
      if (outcome === "already_running") {
        logs.log("info", "daemon", "daemon.already_running", "Another Quarterdeck daemon already owns the port; exiting cleanly", { port });
        console.log(`Quarterdeck daemon already running on 127.0.0.1:${port}; exiting.`);
        process.exit(0);
        return;
      }
      if (outcome === "port_conflict") {
        logs.log("error", "daemon", "daemon.port_conflict", "Port is in use by a non-Quarterdeck process", { port });
        console.error(`Port ${port} is already in use by another process. Set AGENT_PLATFORM_PORT to a different port and retry.`);
        process.exit(1);
        return;
      }
    } catch {
      // fall through to the generic handler below
    }
    logs.log("error", "daemon", "daemon.listen_failed", "Daemon failed to bind port", { port, code: err?.code, message: err?.message }, error);
    console.error(`Daemon failed to bind 127.0.0.1:${port}${err?.code ? ` (${err.code})` : ""}: ${err?.message ?? String(error)}`);
    process.exit(1);
  })();
});

server.listen(port, "127.0.0.1", () => {
  executor.start();
  logs.log("info", "daemon", "daemon.listening", `Quarterdeck daemon listening on 127.0.0.1:${port}`, {
    port,
    dbPath,
    recovered,
    version,
  });
  console.log(`Quarterdeck daemon listening on 127.0.0.1:${port} db=${dbPath}${recovered ? ` recovered=${recovered}` : ""}`);
});

process.on("uncaughtExceptionMonitor", (error) => {
  logs.log("error", "daemon", "daemon.uncaught_exception", "Uncaught exception in daemon process", {}, error);
});

const shutdown = (): void => {
  logs.log("info", "daemon", "daemon.stopping", "Quarterdeck daemon shutting down", { pid: process.pid });
  try {
    executor.stop();
  } catch {
    // ignore
  }
  try {
    db.close();
  } catch {
    // ignore
  }
  server.close(() => process.exit(0));
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
