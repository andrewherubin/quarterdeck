import type { DatabaseSync } from "node:sqlite";
import { parseLogLevel, type LogLevel } from "../core/logger.js";

export interface PlatformSettings {
  allowPaid: boolean;
  localModel: string;
  lmsContextLength: number;
  outputReserve: number;
  localFallback: boolean;
  manualModel: string;
  retentionDays: number;
  warnThreshold: number;
  criticalThreshold: number;
  logLevel: LogLevel;
  logRetentionDays: number;
  bugfixRepoPath: string;
  maxConcurrentTasks: number;
  taskTimeoutMs: number;
}

const KEY = "platform.settings";
const VALID_LEVELS: readonly LogLevel[] = ["debug", "info", "warn", "error"];

export function defaultSettings(): PlatformSettings {
  const retentionRaw = Number(process.env.QUARTERDECK_LOG_RETENTION_DAYS ?? 30);
  const contextRaw = Number(process.env.SMART_ROUTER_LMS_CONTEXT ?? 0);
  const timeoutRaw = Number(process.env.QUARTERDECK_TASK_TIMEOUT_MS ?? 1800000);
  return {
    allowPaid: process.env.SMART_ROUTER_ALLOW_PAID !== "0",
    localModel: process.env.SMART_ROUTER_LOCAL_MODEL || "",
    lmsContextLength: Number.isFinite(contextRaw) && contextRaw >= 0 ? Math.round(contextRaw) : 0,
    outputReserve: Number(process.env.SMART_ROUTER_OUTPUT_RESERVE ?? 4096) || 4096,
    localFallback: ["1", "true", "yes", "on"].includes((process.env.SMART_ROUTER_LOCAL_FALLBACK ?? "").trim().toLowerCase()),
    manualModel: process.env.SMART_ROUTER_MANUAL_MODEL || "",
    retentionDays: 90,
    warnThreshold: 0.8,
    criticalThreshold: 0.95,
    logLevel: parseLogLevel(process.env.QUARTERDECK_LOG_LEVEL, "info"),
    logRetentionDays: Number.isFinite(retentionRaw) && retentionRaw >= 1 ? Math.round(retentionRaw) : 30,
    bugfixRepoPath: (process.env.QUARTERDECK_REPO_PATH ?? "").trim(),
    maxConcurrentTasks: Number(process.env.QUARTERDECK_MAX_CONCURRENT ?? 8) || 8,
    taskTimeoutMs: clampTimeout(timeoutRaw, 1800000),
  };
}

/** Clamp timeout to safe range: 5 minutes to 4 hours. */
function clampTimeout(value: number, fallback: number): number {
  const min = 5 * 60 * 1000; // 5 minutes
  const max = 4 * 60 * 60 * 1000; // 4 hours
  if (!Number.isFinite(value) || value < min || value > max) return fallback;
  return Math.round(value);
}

export function getSettings(db: DatabaseSync): PlatformSettings {
  const defaults = defaultSettings();
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(KEY) as { value?: string } | undefined;
  if (!row?.value) return defaults;
  try {
    const stored = JSON.parse(row.value) as Partial<PlatformSettings>;
    return { ...defaults, ...stored };
  } catch {
    return defaults;
  }
}

export function updateSettings(db: DatabaseSync, patch: Partial<PlatformSettings>): PlatformSettings {
  const current = getSettings(db);
  const next: PlatformSettings = { ...current };
  if (typeof patch.allowPaid === "boolean") next.allowPaid = patch.allowPaid;
  if (typeof patch.localModel === "string") next.localModel = patch.localModel;
  if (typeof patch.lmsContextLength === "number" && Number.isFinite(patch.lmsContextLength)) next.lmsContextLength = Math.round(patch.lmsContextLength);
  if (typeof patch.outputReserve === "number" && Number.isFinite(patch.outputReserve)) next.outputReserve = Math.round(patch.outputReserve);
  if (typeof patch.localFallback === "boolean") next.localFallback = patch.localFallback;
  if (typeof patch.manualModel === "string") next.manualModel = patch.manualModel;
  if (typeof patch.retentionDays === "number" && Number.isFinite(patch.retentionDays)) next.retentionDays = Math.round(patch.retentionDays);
  if (typeof patch.warnThreshold === "number" && Number.isFinite(patch.warnThreshold)) next.warnThreshold = patch.warnThreshold;
  if (typeof patch.criticalThreshold === "number" && Number.isFinite(patch.criticalThreshold)) next.criticalThreshold = patch.criticalThreshold;
  if (typeof patch.logLevel === "string") {
    const normalized = patch.logLevel.trim().toLowerCase();
    if ((VALID_LEVELS as readonly string[]).includes(normalized)) next.logLevel = normalized as LogLevel;
  }
  if (typeof patch.logRetentionDays === "number" && Number.isFinite(patch.logRetentionDays) && patch.logRetentionDays >= 1) {
    next.logRetentionDays = Math.round(patch.logRetentionDays);
  }
  if (typeof patch.bugfixRepoPath === "string") next.bugfixRepoPath = patch.bugfixRepoPath.trim();
  if (typeof patch.maxConcurrentTasks === "number" && Number.isFinite(patch.maxConcurrentTasks) && patch.maxConcurrentTasks >= 1) {
    next.maxConcurrentTasks = Math.round(patch.maxConcurrentTasks);
  }
  if (typeof patch.taskTimeoutMs === "number" && Number.isFinite(patch.taskTimeoutMs)) {
    next.taskTimeoutMs = clampTimeout(patch.taskTimeoutMs, next.taskTimeoutMs);
  }
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(KEY, JSON.stringify(next), Date.now());
  return next;
}
