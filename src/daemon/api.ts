import type { IncomingMessage, ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type {
  ApiError,
  CallReport,
  DecisionReport,
  HealthResponse,
  IssueReportRequest,
  LeaseAcquireRequest,
  LeaseReleaseRequest,
  LeaseRenewRequest,
} from "../shared/protocol.js";
import { insertCall, insertDecision, summarizeCalls } from "./usage-service.js";
import {
  dismissAlert,
  evaluateUsageLimits,
  listAlerts,
  markAlertRead,
  upsertUsageLimit,
} from "./limits-service.js";
import {
  createBudget,
  deleteBudget,
  evaluateBudgets,
  getBudget,
  getBudgetStatus,
  listBudgets,
} from "./budget-service.js";
import { DASHBOARD_HTML } from "./dashboard.js";
import { handleExtendedRoutes } from "./extended-routes.js";
import type { LogService } from "./log-service.js";
import { overviewMetrics, listProjectsWithStats } from "./metrics-service.js";
import { generalWorkspaceDir } from "./paths.js";
import {
  acquireLease,
  clearCooldown,
  clearIssue,
  listCooldowns,
  listIssues,
  upsertCooldown,
  releaseLease,
  renewLease,
  reportIssue,
  resolveIssue,
  getModelHealthSnapshot,
} from "./router-service.js";
import {
  cancelTask,
  claimTask,
  dismissTask,
  createTask,
  ensureProject,
  getTask,
  handoff,
  listTasks,
  readyTasks,
  retryTask,
  taskTree,
  updateTaskStatus,
} from "./task-service.js";

export interface ApiContext {
  startedAt: number;
  home: string;
  version: string;
  logs?: LogService;
}

const MAX_BODY_BYTES = 1024 * 1024;

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

function sendError(res: ServerResponse, status: number, code: string, message: string, details?: unknown): void {
  const body: ApiError = { code, message };
  if (details !== undefined) body.details = details;
  sendJson(res, status, body);
}

function readBody(req: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        reject(new Error("body_too_large"));
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  const body = await readBody(req);
  if (body.length === 0) return {} as T;
  try {
    return JSON.parse(body.toString("utf8")) as T;
  } catch {
    throw new Error("invalid_json");
  }
}

function getUrl(req: IncomingMessage): URL {
  const host = req.headers.host ?? "127.0.0.1";
  return new URL(req.url ?? "/", `http://${host}`);
}

function methodNotAllowed(res: ServerResponse): void {
  sendError(res, 405, "method_not_allowed", "Method not allowed");
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** Optional project path; the internal general workspace counts as "no project". */
function asProjectPath(value: unknown): string | undefined {
  const candidate = asString(value);
  if (!candidate) return undefined;
  try {
    const normalize = (p: string): string => {
      const resolved = path.resolve(p);
      return process.platform === "win32" ? resolved.toLowerCase() : resolved;
    };
    if (normalize(candidate) === normalize(generalWorkspaceDir())) return undefined;
  } catch {
    // fall through and keep the supplied path
  }
  return candidate;
}

function asNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function requireString(value: unknown, name: string): string {
  if (typeof value === "string" && value.trim() !== "") return value;
  throw new Error(`missing_or_invalid_${name}`);
}

function requireNumber(value: unknown, name: string): number {
  const n = asNumber(value);
  if (n === undefined) throw new Error(`missing_or_invalid_${name}`);
  return n;
}

export async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  db: DatabaseSync,
  ctx?: ApiContext,
): Promise<void> {
  const method = (req.method ?? "GET").toUpperCase();
  const url = getUrl(req);
  const pathname = url.pathname;

  try {
    if (
      await handleExtendedRoutes(req, res, db, {
        method,
        pathname,
        url,
        version: ctx?.version ?? "0.0.0",
        logs: ctx?.logs,
      })
    )
      return;

    if ((pathname === "/" || pathname === "/index.html") && method === "GET") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(DASHBOARD_HTML);
      return;
    }

    if (pathname === "/api/usage/summary" && method === "GET") {
      const since = asNumber(url.searchParams.get("since") ?? undefined);
      const summary = summarizeCalls(db, since);
      sendJson(res, 200, { summary });
      return;
    }

    if (pathname === "/api/alerts" && method === "GET") {
      // Opportunistically evaluate budgets so alerts surface without a manual trigger.
      try { evaluateBudgets(db); } catch { /* best effort */ }
      const unread = url.searchParams.get("unread") === "1";
      const items = listAlerts(db, unread);
      sendJson(res, 200, { items });
      return;
    }

    const alertReadMatch = pathname.match(/^\/api\/alerts\/([^/]+)\/read$/);
    if (alertReadMatch && method === "POST") {
      markAlertRead(db, alertReadMatch[1]);
      sendJson(res, 200, { ok: true });
      return;
    }

    const alertDismissMatch = pathname.match(/^\/api\/alerts\/([^/]+)\/dismiss$/);
    if (alertDismissMatch && method === "POST") {
      dismissAlert(db, alertDismissMatch[1]);
      sendJson(res, 200, { ok: true });
      return;
    }

    if (pathname === "/api/limits" && method === "POST") {
      const body = await readJsonBody<{
        source?: unknown;
        providerID?: unknown;
        window?: unknown;
        percent?: unknown;
        limited?: unknown;
        resetsAt?: unknown;
        raw?: unknown;
      }>(req);
      upsertUsageLimit(db, {
        source: requireString(body.source, "source"),
        providerID: asString(body.providerID),
        window: requireString(body.window, "window"),
        percent: requireNumber(body.percent, "percent"),
        limited: body.limited === true,
        resetsAt: requireNumber(body.resetsAt, "resetsAt"),
        raw: body.raw,
      });
      sendJson(res, 200, { ok: true });
      return;
    }

    if (pathname === "/api/limits/evaluate" && method === "POST") {
      const body = await readJsonBody<{ warnAt?: unknown; criticalAt?: unknown }>(req);
      const created = evaluateUsageLimits(db, asNumber(body.warnAt) ?? 0.8, asNumber(body.criticalAt) ?? 0.95);
      sendJson(res, 200, { created });
      return;
    }

    if (pathname === "/api/budgets" && method === "GET") {
      const items = listBudgets(db).map((budget) => ({ ...budget, status: getBudgetStatus(db, budget) }));
      sendJson(res, 200, { items });
      return;
    }

    if (pathname === "/api/budgets" && method === "POST") {
      const body = await readJsonBody<{
        scope?: unknown;
        scopeID?: unknown;
        period?: unknown;
        metric?: unknown;
        limit?: unknown;
        warnThreshold?: unknown;
        criticalThreshold?: unknown;
        enforce?: unknown;
      }>(req);
      const budget = createBudget(db, {
        scope: requireString(body.scope, "scope"),
        scopeID: asString(body.scopeID) ?? null,
        period: requireString(body.period, "period"),
        metric: requireString(body.metric, "metric"),
        limit: requireNumber(body.limit, "limit"),
        warnThreshold: asNumber(body.warnThreshold),
        criticalThreshold: asNumber(body.criticalThreshold),
        enforce: asString(body.enforce),
      });
      sendJson(res, 201, { budget, status: getBudgetStatus(db, budget) });
      return;
    }

    if (pathname === "/api/budgets/evaluate" && method === "POST") {
      const result = evaluateBudgets(db);
      sendJson(res, 200, result);
      return;
    }

    const budgetMatch = pathname.match(/^\/api\/budgets\/([^/]+)$/);
    if (budgetMatch && method === "GET") {
      const budget = getBudget(db, budgetMatch[1]);
      if (!budget) {
        sendError(res, 404, "not_found", "Budget not found");
        return;
      }
      sendJson(res, 200, { budget, status: getBudgetStatus(db, budget) });
      return;
    }

    if (budgetMatch && method === "DELETE") {
      const deleted = deleteBudget(db, budgetMatch[1]);
      if (!deleted) {
        sendError(res, 404, "not_found", "Budget not found");
        return;
      }
      sendJson(res, 200, { ok: true, id: budgetMatch[1] });
      return;
    }

    if (pathname === "/api/plugin_instances" && method === "GET") {
      const rows = db.prepare("SELECT * FROM plugin_instances ORDER BY last_seen_at DESC").all();
      sendJson(res, 200, { items: rows });
      return;
    }

    if (pathname === "/api/plugin_instances/register" && method === "POST") {
      const body = await readJsonBody<{ id?: unknown; projectPath?: unknown; capabilities?: unknown }>(req);
      const id = asString(body.id) ?? randomUUID();
      const projectPath = requireString(body.projectPath, "projectPath");
      const caps = body.capabilities ?? {};
      const now = Date.now();
      db.prepare(
        `INSERT INTO plugin_instances (id, project_path, last_seen_at, capabilities)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET project_path=excluded.project_path, last_seen_at=excluded.last_seen_at, capabilities=excluded.capabilities`,
      ).run(id, projectPath, now, JSON.stringify(caps));
      sendJson(res, 200, { id, ok: true });
      return;
    }

    if (method === "GET" && pathname === "/api/health") {
      const uptime = Date.now() - (ctx?.startedAt ?? Date.now());
      const body: HealthResponse & { uptime?: number; checks?: Record<string, unknown> } = {
        status: "ok",
        version: ctx?.version ?? "0.1.0",
        pid: process.pid,
        startedAt: ctx?.startedAt ?? Date.now(),
        home: ctx?.home ?? "",
        uptime,
      };
      
      // Add diagnostic checks for monitoring
      try {
        const checks: Record<string, { status: string; message?: string }> = {};
        
        // Database health check
        try {
          db.prepare("SELECT 1").get();
          checks.database = { status: "ok" };
        } catch (error) {
          checks.database = { 
            status: "error", 
            message: error instanceof Error ? error.message : "database check failed",
          };
        }
        
        // Task queue health check
        try {
          const runningCount = db.prepare("SELECT COUNT(*) as count FROM tasks WHERE status = 'running'").get() as { count: number };
          const queuedCount = db.prepare("SELECT COUNT(*) as count FROM tasks WHERE status = 'queued'").get() as { count: number };
          checks.tasks = { 
            status: "ok",
            message: `running: ${runningCount.count}, queued: ${queuedCount.count}`,
          };
        } catch (error) {
          checks.tasks = { status: "degraded", message: "task stats unavailable" };
        }
        
        // Model health check (cooldowns and issues)
        try {
          const modelHealth = getModelHealthSnapshot(db);
          const activeCooldowns = modelHealth.cooldowns.filter(c => c.until > Date.now()).length;
          const activeIssues = modelHealth.issues.filter(i => i.until > Date.now() && i.status === "open").length;
          checks.models = {
            status: activeIssues > 0 ? "degraded" : "ok",
            message: `active cooldowns: ${activeCooldowns}, active issues: ${activeIssues}`,
          };
        } catch (error) {
          checks.models = { status: "degraded", message: "model health unavailable" };
        }
        
        // Lease health check
        try {
          const activeLeases = db.prepare("SELECT COUNT(*) as count FROM local_leases WHERE expires_at > ?").all(Date.now()) as Array<{ count: number }>;
          checks.leases = {
            status: "ok",
            message: `active: ${activeLeases[0]?.count ?? 0}`,
          };
        } catch (error) {
          checks.leases = { status: "degraded", message: "lease stats unavailable" };
        }
        
        body.checks = checks;
        
        // Determine overall status based on checks
        const hasError = Object.values(checks).some(c => c.status === "error");
        const hasDegraded = Object.values(checks).some(c => c.status === "degraded");
        if (hasError) {
          body.status = "unhealthy" as any;
        } else if (hasDegraded) {
          body.status = "degraded" as any;
        }
      } catch {
        // Ignore check failures; keep basic health
      }
      
      sendJson(res, 200, body);
      return;
    }

    // Enhanced health check for monitoring systems
    if (method === "GET" && pathname === "/api/health/detailed") {
      const uptime = Date.now() - (ctx?.startedAt ?? Date.now());
      const now = Date.now();
      
      try {
        // Gather comprehensive diagnostics
        const diagnostics = {
          status: "ok",
          version: ctx?.version ?? "0.1.0",
          pid: process.pid,
          uptime,
          startedAt: ctx?.startedAt,
          timestamp: now,
          metrics: {} as Record<string, unknown>,
          issues: [] as Array<{ code: string; message: string; severity: "warning" | "error" }>,
        };
        
        // Task metrics
        try {
          const taskStats = db.prepare(`
            SELECT status, COUNT(*) as count 
            FROM tasks 
            GROUP BY status
          `).all() as Array<{ status: string; count: number }>;
          const taskCounts: Record<string, number> = {};
          for (const row of taskStats) taskCounts[row.status] = row.count;
          diagnostics.metrics.tasks = taskCounts;
          
          // Check for stuck tasks (running > 2x timeout)
          const settings = { taskTimeoutMs: 1800000 }; // default 30 min
          try {
            // Would need to import getSettings here, using default for now
          } catch { /* ignore */ }
          const stuckThreshold = now - (settings.taskTimeoutMs * 2);
          const stuckTasks = db.prepare(
            "SELECT id, started_at FROM tasks WHERE status = 'running' AND started_at < ?"
          ).all(stuckThreshold) as Array<{ id: string; started_at: number }>;
          if (stuckTasks.length > 0) {
            diagnostics.issues.push({
              code: "STUCK_TASKS",
              message: `${stuckTasks.length} task(s) running longer than expected`,
              severity: "warning",
            });
          }
        } catch (error) {
          diagnostics.issues.push({
            code: "TASK_METRICS_ERROR",
            message: error instanceof Error ? error.message : "Failed to get task metrics",
            severity: "error",
          });
        }
        
        // Session metrics
        try {
          const sessionStats = db.prepare(`
            SELECT status, COUNT(*) as count 
            FROM sessions 
            GROUP BY status
          `).all() as Array<{ status: string; count: number }>;
          const sessionCounts: Record<string, number> = {};
          for (const row of sessionStats) sessionCounts[row.status] = row.count;
          diagnostics.metrics.sessions = sessionCounts;
        } catch (error) {
          diagnostics.issues.push({
            code: "SESSION_METRICS_ERROR",
            message: error instanceof Error ? error.message : "Failed to get session metrics",
            severity: "warning",
          });
        }
        
        // Model health
        try {
          const modelHealth = getModelHealthSnapshot(db);
          diagnostics.metrics.modelCooldowns = modelHealth.cooldowns.length;
          diagnostics.metrics.modelIssues = modelHealth.issues.length;
          if (modelHealth.issues.length > 0) {
            diagnostics.issues.push({
              code: "MODEL_ISSUES",
              message: `${modelHealth.issues.length} active model issue(s)`,
              severity: "warning",
            });
          }
        } catch (error) {
          diagnostics.issues.push({
            code: "MODEL_HEALTH_ERROR",
            message: error instanceof Error ? error.message : "Failed to get model health",
            severity: "warning",
          });
        }
        
        // Lease health
        try {
          const activeLeases = db.prepare(
            "SELECT slot, holder_session_id, expires_at FROM local_leases WHERE expires_at > ?"
          ).all(now) as Array<{ slot: string; holder_session_id: string | null; expires_at: number }>;
          diagnostics.metrics.activeLeases = activeLeases.length;
        } catch (error) {
          diagnostics.issues.push({
            code: "LEASE_METRICS_ERROR",
            message: error instanceof Error ? error.message : "Failed to get lease metrics",
            severity: "warning",
          });
        }
        
        // Determine overall status
        if (diagnostics.issues.some(i => i.severity === "error")) {
          diagnostics.status = "unhealthy";
        } else if (diagnostics.issues.length > 0) {
          diagnostics.status = "degraded";
        }
        
        sendJson(res, 200, diagnostics);
      } catch (error) {
        sendError(res, 500, "internal_error", "Health check failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
      return;
    }

    if (pathname === "/api/cooldowns" && method === "GET") {
      const now = asNumber(url.searchParams.get("now") ?? undefined);
      const rows = listCooldowns(db, now);
      sendJson(res, 200, { items: rows, now: now ?? Date.now() });
      return;
    }

    if (pathname === "/api/cooldowns/report" && method === "POST") {
      const body = await readJsonBody<{
        key?: unknown;
        keys?: unknown;
        kind?: unknown;
        scope?: unknown;
        reason?: unknown;
        until?: unknown;
        hits?: unknown;
        assessment?: unknown;
      }>(req);
      // Support both the flattened protocol shape ({ keys, kind, reason, until, ... })
      // and the legacy single-key shape ({ key, scope, reason, until, hits }).
      let keys: string[] = [];
      if (Array.isArray(body.keys)) keys = body.keys.map((k) => String(k)).filter(Boolean);
      if (typeof body.key === "string" && body.key.trim()) keys.push(body.key.trim());
      // Back-compat: accept { keys, assessment, now } from older plugins.
      const assessment = (body.assessment && typeof body.assessment === "object") ? (body.assessment as Record<string, unknown>) : undefined;
      if (assessment && Array.isArray(assessment.keys)) {
        for (const k of assessment.keys as unknown[]) if (typeof k === "string" && k.trim()) keys.push(k.trim());
      }
      if (keys.length === 0) {
        sendError(res, 400, "bad_request", "missing required field: keys");
        return;
      }
      const scope = asString(body.scope) ?? asString(assessment?.scope) ?? "model";
      const reason = asString(body.reason) ?? asString(assessment?.reason) ?? asString(body.kind) ?? asString(assessment?.kind) ?? "reported";
      const untilRaw = body.until ?? assessment?.until;
      const until = requireNumber(untilRaw, "until");
      const hits = asNumber(body.hits) ?? asNumber(assessment?.hits);
      const unique = Array.from(new Set(keys));
      for (const key of unique) {
        upsertCooldown(db, { key, scope, reason, until, hits });
      }
      sendJson(res, 200, { ok: true, keys: unique });
      return;
    }

    if (pathname === "/api/cooldowns/clear" && method === "POST") {
      const body = await readJsonBody<{ key?: unknown }>(req);
      const key = requireString(body.key, "key");
      const cleared = clearCooldown(db, key);
      sendJson(res, 200, { cleared, key });
      return;
    }

    if (pathname === "/api/issues" && method === "GET") {
      const status = asString(url.searchParams.get("status") ?? undefined);
      const items = listIssues(db, status);
      sendJson(res, 200, { items });
      return;
    }

    if (pathname === "/api/issues/report" && method === "POST") {
      const body = await readJsonBody<Partial<IssueReportRequest>>(req);
      const report: IssueReportRequest = {
        key: requireString(body.key, "key"),
        kind: requireString(body.kind, "kind"),
        scope: requireString(body.scope, "scope"),
        providerID: asString(body.providerID),
        modelID: asString(body.modelID),
        taskClass: asString(body.taskClass),
        reason: requireString(body.reason, "reason"),
        until: requireNumber(body.until, "until"),
      };
      const item = reportIssue(db, report);
      sendJson(res, 200, { item });
      return;
    }

    if (pathname === "/api/issues/clear" && method === "POST") {
      const body = await readJsonBody<{ key?: unknown }>(req);
      const key = requireString(body.key, "key");
      const cleared = clearIssue(db, key);
      sendJson(res, 200, { cleared, key });
      return;
    }

    if (pathname === "/api/issues/resolve" && method === "POST") {
      const body = await readJsonBody<{ key?: unknown }>(req);
      const key = requireString(body.key, "key");
      const item = resolveIssue(db, key);
      if (!item) {
        sendError(res, 404, "not_found", "Issue not found");
        return;
      }
      sendJson(res, 200, { item });
      return;
    }

    if (pathname === "/api/local/lease" && method === "POST") {
      const body = await readJsonBody<Partial<LeaseAcquireRequest>>(req);
      const leaseReq: LeaseAcquireRequest = {
        slot: requireString(body.slot, "slot"),
        sessionID: requireString(body.sessionID, "sessionID"),
        requestID: requireString(body.requestID, "requestID"),
        agent: asString(body.agent),
        ttlMs: asNumber(body.ttlMs),
      };
      const result = acquireLease(db, leaseReq);
      sendJson(res, result.granted ? 200 : 409, result);
      return;
    }

    if (pathname === "/api/local/lease/renew" && method === "POST") {
      const body = await readJsonBody<Partial<LeaseRenewRequest>>(req);
      const leaseReq: LeaseRenewRequest = {
        slot: requireString(body.slot, "slot"),
        requestID: requireString(body.requestID, "requestID"),
        ttlMs: asNumber(body.ttlMs),
      };
      const result = renewLease(db, leaseReq);
      sendJson(res, result.granted ? 200 : 409, result);
      return;
    }

    if (pathname === "/api/local/lease/release" && method === "POST") {
      const body = await readJsonBody<Partial<LeaseReleaseRequest>>(req);
      const leaseReq: LeaseReleaseRequest = {
        slot: requireString(body.slot, "slot"),
        requestID: requireString(body.requestID, "requestID"),
      };
      const result = releaseLease(db, leaseReq);
      sendJson(res, 200, result);
      return;
    }

    if (pathname === "/api/decisions" && method === "POST") {
      const body = await readJsonBody<Partial<DecisionReport>>(req);
      const decision: DecisionReport = {
        id: requireString(body.id, "id"),
        sessionID: asString(body.sessionID),
        taskID: asString(body.taskID),
        requestKind: requireString(body.requestKind, "requestKind"),
        origin: requireString(body.origin, "origin"),
        chosenProvider: requireString(body.chosenProvider, "chosenProvider"),
        chosenModel: requireString(body.chosenModel, "chosenModel"),
        chosenTier: requireString(body.chosenTier, "chosenTier") as DecisionReport["chosenTier"],
        reason: requireString(body.reason, "reason"),
        estimatedInputTokens: requireNumber(body.estimatedInputTokens, "estimatedInputTokens"),
        outputReserve: requireNumber(body.outputReserve, "outputReserve"),
        contextWindow: requireNumber(body.contextWindow, "contextWindow"),
        utilization: requireNumber(body.utilization, "utilization"),
        rejected: Array.isArray(body.rejected) ? (body.rejected as DecisionReport["rejected"]) : [],
        localLease: asString(body.localLease),
        createdAt: requireNumber(body.createdAt, "createdAt"),
      };
      insertDecision(db, decision);
      sendJson(res, 200, { ok: true, id: decision.id });
      return;
    }

    if (pathname === "/api/calls" && method === "POST") {
      const body = await readJsonBody<Partial<CallReport>>(req);
      const call: CallReport = {
        id: requireString(body.id, "id"),
        decisionID: asString(body.decisionID),
        sessionID: asString(body.sessionID),
        taskID: asString(body.taskID),
        agent: asString(body.agent),
        requestKind: requireString(body.requestKind, "requestKind"),
        origin: requireString(body.origin, "origin"),
        providerID: requireString(body.providerID, "providerID"),
        modelID: requireString(body.modelID, "modelID"),
        tier: requireString(body.tier, "tier") as CallReport["tier"],
        inputTokens: requireNumber(body.inputTokens, "inputTokens"),
        outputTokens: requireNumber(body.outputTokens, "outputTokens"),
        reasoningTokens: requireNumber(body.reasoningTokens, "reasoningTokens"),
        cacheReadTokens: requireNumber(body.cacheReadTokens, "cacheReadTokens"),
        cacheWriteTokens: requireNumber(body.cacheWriteTokens, "cacheWriteTokens"),
        reportedCost: asNumber(body.reportedCost),
        estimatedCost: requireNumber(body.estimatedCost, "estimatedCost"),
        latencyMs: asNumber(body.latencyMs),
        finishReason: asString(body.finishReason),
        status: requireString(body.status, "status"),
        errorKind: asString(body.errorKind),
        startedAt: requireNumber(body.startedAt, "startedAt"),
        completedAt: asNumber(body.completedAt),
      };
      insertCall(db, call);
      sendJson(res, 200, { ok: true, id: call.id });
      return;
    }

    // Task & project endpoints
    if (pathname === "/api/projects" && method === "POST") {
      const body = await readJsonBody<{ path?: unknown; name?: unknown }>(req);
      const projectPath = requireString(body.path, "path");
      const project = ensureProject(db, projectPath, asString(body.name));
      sendJson(res, 200, { project });
      return;
    }

    if (pathname === "/api/projects" && method === "GET") {
      const items = listProjectsWithStats(db);
      sendJson(res, 200, { items });
      return;
    }

    if (pathname === "/api/metrics/overview" && method === "GET") {
      sendJson(res, 200, overviewMetrics(db));
      return;
    }

    if (pathname === "/api/decisions" && method === "GET") {
      const limit = asNumber(url.searchParams.get("limit") ?? undefined) ?? 100;
      const items = db.prepare("SELECT * FROM decisions ORDER BY created_at DESC LIMIT ?").all(limit);
      sendJson(res, 200, { items });
      return;
    }

    if (pathname === "/api/handoff" && method === "POST") {
      const body = await readJsonBody<{ projectPath?: unknown; goal?: unknown; title?: unknown; agent?: unknown; budget?: unknown }>(req);
      const projectPath = asProjectPath(body.projectPath);
      const goal = requireString(body.goal, "goal");
      const task = handoff(db, {
        projectPath,
        goal,
        title: asString(body.title),
        agent: asString(body.agent),
        budget: body.budget,
      });
      sendJson(res, 201, { task });
      return;
    }

    if (pathname === "/api/tasks" && method === "POST") {
      const body = await readJsonBody<{
        projectPath?: unknown;
        goal?: unknown;
        title?: unknown;
        agent?: unknown;
        parentTaskID?: unknown;
        dependsOn?: unknown;
        priority?: unknown;
        scope?: unknown;
        acceptance?: unknown;
        budget?: unknown;
        policy?: unknown;
      }>(req);
      const projectPath = asProjectPath(body.projectPath);
      const goal = requireString(body.goal, "goal");
      const task = createTask(db, {
        projectPath,
        goal,
        title: asString(body.title),
        agent: asString(body.agent),
        parentTaskID: asString(body.parentTaskID),
        dependsOn: Array.isArray(body.dependsOn) ? (body.dependsOn as string[]) : undefined,
        priority: asNumber(body.priority),
        scope: body.scope,
        acceptance: body.acceptance,
        budget: body.budget,
        policy: body.policy,
      });
      sendJson(res, 201, { task });
      return;
    }

    if (pathname === "/api/tasks" && method === "GET") {
      const projectPath = asString(url.searchParams.get("projectPath") ?? undefined);
      const status = asString(url.searchParams.get("status") ?? undefined);
      const rootTaskID = asString(url.searchParams.get("rootTaskID") ?? undefined);
      const items = listTasks(db, { projectPath, status, rootTaskID });
      sendJson(res, 200, { items });
      return;
    }

    if (pathname === "/api/run" && method === "POST") {
      const body = await readJsonBody<{ projectPath?: unknown; prompt?: unknown; goal?: unknown; agent?: unknown; model?: unknown }>(req);
      const projectPath = asProjectPath(body.projectPath);
      const prompt = requireString(body.prompt ?? body.goal, "prompt");
      const task = handoff(db, {
        projectPath,
        goal: prompt,
        agent: asString(body.agent),
      });
      sendJson(res, 201, { task });
      return;
    }

    if (pathname === "/api/calls" && method === "GET") {
      const limit = asNumber(url.searchParams.get("limit") ?? undefined) ?? 100;
      const items = db.prepare("SELECT * FROM model_calls ORDER BY started_at DESC LIMIT ?").all(limit);
      sendJson(res, 200, { items });
      return;
    }

    if (pathname === "/api/events" && method === "GET") {
      const limit = asNumber(url.searchParams.get("limit") ?? undefined) ?? 100;
      const rows = db
        .prepare("SELECT * FROM events ORDER BY created_at DESC LIMIT ?")
        .all(limit);
      sendJson(res, 200, { items: rows });
      return;
    }

    if (pathname === "/api/tasks/ready" && method === "GET") {
      const projectPath = asString(url.searchParams.get("projectPath") ?? undefined);
      const items = readyTasks(db, projectPath);
      sendJson(res, 200, { items });
      return;
    }

    const taskMatch = pathname.match(/^\/api\/tasks\/([^/]+)$/);
    if (taskMatch && method === "GET") {
      const task = getTask(db, taskMatch[1]);
      if (!task) {
        sendError(res, 404, "not_found", "Task not found");
        return;
      }
      sendJson(res, 200, { task });
      return;
    }

    const taskTreeMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/tree$/);
    if (taskTreeMatch && method === "GET") {
      const items = taskTree(db, taskTreeMatch[1]);
      sendJson(res, 200, { items });
      return;
    }

    const taskStatusMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/status$/);
    if (taskStatusMatch && method === "POST") {
      const body = await readJsonBody<{ status?: unknown; result?: unknown }>(req);
      const status = requireString(body.status, "status");
      const task = updateTaskStatus(db, taskStatusMatch[1], status, body.result);
      if (!task) {
        sendError(res, 404, "not_found", "Task not found");
        return;
      }
      sendJson(res, 200, { task });
      return;
    }

    const taskClaimMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/claim$/);
    if (taskClaimMatch && method === "POST") {
      const task = claimTask(db, taskClaimMatch[1]);
      if (!task) {
        sendError(res, 409, "not_claimable", "Task not claimable");
        return;
      }
      sendJson(res, 200, { task });
      return;
    }

    const taskCancelMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/cancel$/);
    if (taskCancelMatch && method === "POST") {
      cancelTask(db, taskCancelMatch[1]);
      const task = getTask(db, taskCancelMatch[1]);
      sendJson(res, 200, { task });
      return;
    }

    const taskDismissMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/dismiss$/);
    if (taskDismissMatch && method === "POST") {
      const task = dismissTask(db, taskDismissMatch[1]);
      if (!task) {
        sendError(res, 404, "not_found", "Task not found");
        return;
      }
      sendJson(res, 200, { task });
      return;
    }

    const taskRetryMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/retry$/);
    if (taskRetryMatch && method === "POST") {
      const task = retryTask(db, taskRetryMatch[1]);
      if (!task) {
        const existing = getTask(db, taskRetryMatch[1]);
        if (!existing) {
          sendError(res, 404, "not_found", "Task not found");
        } else {
          sendError(res, 409, "not_retryable", `Task cannot be retried (status: ${existing.status})`);
        }
        return;
      }
      sendJson(res, 200, { task });
      return;
    }

    const taskFollowupMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/followup$/);
    if (taskFollowupMatch && method === "POST") {
      const body = await readJsonBody<{ prompt?: unknown }>(req);
      const prompt = requireString(body.prompt, "prompt");
      const original = getTask(db, taskFollowupMatch[1]);
      if (!original) {
        sendError(res, 404, "not_found", "Task not found");
        return;
      }
      let projectPath: string | undefined;
      if (original.project_id) {
        const row = db
          .prepare("SELECT path FROM projects WHERE id = ?")
          .get(original.project_id) as { path: string } | undefined;
        projectPath = row?.path;
      }
      const task = createTask(db, {
        projectPath,
        goal: prompt,
        title: prompt.slice(0, 80),
        agent: original.agent ?? undefined,
        parentTaskID: original.id,
        policy: { sessionID: original.id, followup: true },
      });
      sendJson(res, 201, { task });
      return;
    }

    if (pathname.startsWith("/api/")) {
      if (method !== "GET" && method !== "POST") {
        methodNotAllowed(res);
        return;
      }
    }

    sendError(res, 404, "not_found", "Not found");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message === "body_too_large") {
      sendError(res, 413, "body_too_large", "Request body too large");
      return;
    }
    if (message === "invalid_json") {
      sendError(res, 400, "invalid_json", "Invalid JSON body");
      return;
    }
    if (message.startsWith("missing_or_invalid_")) {
      sendError(res, 400, "bad_request", message);
      return;
    }
    ctx?.logs?.log("error", "api", "api.request_failed", "API handler failed", { method, pathname }, error);
    sendError(res, 500, "internal_error", "Internal server error");
  }
}

