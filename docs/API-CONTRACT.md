# Quarterdeck API contract (v0.5)

Base: `http://127.0.0.1:4097` (configurable via `AGENT_PLATFORM_PORT`)

## Health & System

- `GET /api/health` → `{ status: "ok", version, pid, startedAt, home }`
  - Health check endpoint for monitoring daemon status.

## Projects

- `GET /api/projects` → `{ items: Project[] }` where `Project = { id, name, path, created_at, updated_at, stats: { total, active, completed, failed }, git?: GitSummary }`
- `POST /api/projects` `{ path, name? }` → `{ project }`
- `GET /api/projects/:id` → `{ project, stats, git: GitInfo, context: ContextInfo, tasks: Task[] }`
  - `GitInfo = { available, branch?, remote?, dirty?, changedFiles?, lastCommit?: { hash, message, date? }, status?, worktrees?: WorktreeEntry[] }`
  - `WorktreeEntry = { path, branch?, detached?, bare?, isMain?, prunable?, taskId?, active? }`
  - `ContextInfo = { agentsMd: boolean, skillsDir: boolean, skills: number, configFiles: string[], hasPackageJson: boolean, hasTests: boolean }`
- `POST /api/projects/:id/scan` → same shape as detail (fresh scan)
- `POST /api/projects/:id/git-sync` → `{ ok, result: GitHygieneResult, detail }` (safe hygiene: `git fetch --prune --tags`, ff-only local default branch when clean/on-default/not-diverged, delete merged local branches, remove stale worktrees for completed/failed/cancelled tasks; unmerged worktrees with local changes are preserved; never force-reset)
- `POST /api/projects/git-sync` → `{ ok, items: Array<{ project, result: GitHygieneResult }> }` (sync all registered projects)
- `POST /api/projects/:id/onboard` `{ mode?: "agent" | "local" }` → `{ task }`
  - mode "agent" (default): creates a task run by the orchestrator agent with a structured onboarding prompt
  - mode "local": ports minimal context files (AGENTS.md + skills) immediately, returns `{ task: null, applied: string[] }`
- `GET /api/projects/:id/github` → `{ github: GitHubContext }` (GitHub CI context for the project)
- `DELETE /api/projects/:id` → `{ ok: true }` (tasks in that project remain, with `project_id: null`)

## Tasks and Runs

- `projectPath` is optional on task/run endpoints. When omitted (or equal to the internal general workspace), the task is created with `project_id: null`.
- Tasks without a project default to the `general` agent when no `agent` is supplied; the daemon executor runs them in `<platform home>/general`.
- `POST /api/run` `{ projectPath?, prompt, agent?, model? }` → `{ task }`
- `POST /api/tasks` `{ projectPath?, goal, title?, agent?, parentTaskID?, dependsOn?, priority?, scope?, acceptance?, budget?, policy? }` → `{ task }`
- `POST /api/handoff` `{ projectPath?, goal, title?, agent?, budget? }` → `{ task }`
- `GET /api/tasks?projectPath=&status=&rootTaskID=` → `{ items: Task[] }` (`projectPath` filter matches registered projects; omit it to include general tasks)
- `GET /api/tasks/ready` → `{ items: Task[] }` (tasks ready for execution: deps satisfied, not blocked)
- `POST /api/tasks/:id/cancel` → `{ task }`
- `POST /api/tasks/:id/followup` `{ prompt }` → `{ task }` (creates a follow-up task that continues the original task's OpenCode session)
- `POST /api/tasks/:id/status` `{ status, result?, error? }` → `{ task }` (used by plugin to update task status)
- `GET /api/tasks/:id/events?limit=300` → `{ items: Event[] }` (task event stream for UI)

## Settings

- `GET /api/settings` → `{ settings: { allowPaid, localModel, lmsContextLength, outputReserve, localFallback, manualModel, retentionDays, warnThreshold, criticalThreshold, logLevel, logRetentionDays, bugfixRepoPath } }`
- `PUT /api/settings` partial object → `{ settings }`

## Metrics & Usage

- `GET /api/metrics/overview` → `{ daily, byProject, failuresByKind, latency, tierShare, byCategory, byProvider, overview: { totals, successRate, cacheHitRate }, recentCalls }`
- `GET /api/metrics/timeseries?days=7` → `{ days: [{ day, calls, tokens, cost, failures }] }`
- `GET /api/usage/summary?since=` → `{ summary: UsageSummary }` (token/cost rollup since timestamp)
- `GET /api/calls?since=&until=&limit=` → `{ items: CallRecord[] }` (raw model call records)
- `GET /api/decisions` → `{ items: RoutingDecision[] }` (routing decisions for UI)
- `POST /api/decisions` `{ decision }` → `{ ok: true }` (record routing decision from plugin)
- `POST /api/calls` `{ call }` → `{ ok: true }` (record model call from plugin)
- `GET /api/events?aggregate_type=&aggregate_id=&limit=` → `{ items: Event[] }` (event stream)

## Limits, Budgets & Alerts

- `POST /api/limits` `{ source, providerID?, window, percent, limited, resetsAt, raw? }` → `{ ok: true }` (record usage limit from provider)
- `POST /api/limits/evaluate` `{ warnAt?, criticalAt? }` → `{ created: Alert[] }` (evaluate limits and create alerts)
- `GET /api/limits` → `{ items: LimitRecord[] }` (current usage limits)
- `GET /api/budgets` → `{ items: BudgetWithStatus[] }` (budgets with current status)
- `GET /api/budgets/:id` → `{ budget, status }`
- `POST /api/budgets` `{ scope, scopeID?, period, metric, limit, warnThreshold?, criticalThreshold?, enforce? }` → `201 { budget, status }`
- `DELETE /api/budgets/:id` → `{ ok: true, id }`
- `POST /api/budgets/evaluate` → `{ alerts: Alert[], evaluations: BudgetEvaluation[] }` (evaluate all budgets)
- `GET /api/alerts` → `{ items: Alert[] }` (all alerts; `?unread=1` for unread only)
- `POST /api/alerts/:id/read` → `{ ok: true }` (mark alert as read)
- `POST /api/alerts/:id/dismiss` → `{ ok: true }` (dismiss alert)

## Cooldowns & Issues

- `GET /api/cooldowns?now=` → `{ items: Cooldown[], now }` (active cooldowns)
- `POST /api/cooldowns/report` `{ keys, kind?, scope, reason, until, hits? }` → `{ ok: true, keys }` (report failure cooldown)
- `POST /api/cooldowns/clear` `{ key }` → `{ cleared, key }` (clear cooldown)
- `GET /api/issues?status=` → `{ items: Issue[] }` (durable issue registry; status: `open`, `resolved`)
- `POST /api/issues/report` `{ key, kind, scope, providerID?, modelID?, taskClass?, reason, until }` → `{ item }`
- `POST /api/issues/clear` `{ key }` → `{ cleared, key }`
- `POST /api/issues/resolve` `{ key }` → `{ item }` (mark issue resolved after successful recovery)

## Local Model Leases

- `POST /api/local/lease` `{ slot, sessionID, requestID, agent?, ttlMs? }` → `{ lease: Lease | null }` (acquire local model lease)
- `POST /api/local/lease/renew` `{ slot, sessionID, requestID, ttlMs? }` → `{ ok: true }` (renew lease)
- `POST /api/local/lease/release` `{ slot, sessionID, requestID }` → `{ ok: true }` (release lease)

## Plugin Instances

- `GET /api/plugin_instances` → `{ items: PluginInstance[] }` (connected OpenCode processes)
- `POST /api/plugin_instances/register` `{ id?, projectPath, capabilities? }` → `{ id, ok: true }` (register plugin instance)

## Durable Logs

- `GET /api/logs?since&until&level&scope&q&limit` → `{ items: LogRecord[], dir, level, retentionDays }`
  - `limit` default 200 (max 2000); items newest-first
  - `level` is minimum severity (`warn` returns warn + error); omit for all levels
  - `scope` matches exact or dot-prefixed children (`executor` matches `executor.run`)
  - `LogRecord = { ts, level: debug|info|warn|error, scope, event?, msg, data?, err?: { name?, message, stack?, code? }, pid?, version?, source? }`
- `POST /api/logs` `{ records: LogRecord[] }` (or a single record) → `{ ok: true, count }` — used by plugin forwarding
- `GET /api/logs/stats` → `{ stats: { dir, level, retentionDays, files: [{ name, size, modifiedAt }], totalBytes } }`
- `GET /api/logs/export?since&until&level&scope&q&limit` → `{ generatedAt, version, home, platform, query, counts: { total, byLevel, byScope }, items }`
  - `download=1` serves the JSON as an attachment (`quarterdeck-logs-<ts>.json`)

## Diagnostics & Agent Bug Fixes

- `POST /api/bugfix` `{ title?, description?, since?, until?, level?, scope?, q?, limit?, projectPath?, agent?, createPR? }` → `201 { diagnostic, task }`
  - Creates `<home>/diagnostics/<id>.json` and a `diagnostics` row; creates a claimable task on the Quarterdeck repo (agent default `coder`, policy `{ kind: "bugfix", diagnosticsId, createPR, repoPath }`)
  - Errors: `400 repo_not_found` (no checkout configured/found) or `400 not_a_git_repo`
  - Defaults: last 24h, minimum level `warn`, limit 300, `createPR: true`
- `GET /api/diagnostics?limit=50` → `{ items: DiagnosticRow[] }` (row + `task_status`, `task_title`, `task_result`)
- `GET /api/diagnostics/:id` → `{ diagnostic }`

## Update

- `GET /api/update/check` → `{ currentVersion, latestVersion, updateAvailable, url, publishedAt, assets: [{ name, size, url }] }`
  - Fetches GitHub releases (`HELM_REPO` env, default `andrewherubin/quarterdeck`); never throws (returns `error` field on failure)
  - `currentVersion` comes from the daemon process (`AGENT_PLATFORM_VERSION`, the app's `package.json`, or the build)
  - In-place upgrade (desktop): the Electron preload exposes `window.quarterdeck.updater.install()` and `onProgress(cb)`. The shell downloads the release `.exe` from the check result, verifies its size, runs it with `/S --updated --force-run` (NSIS in-place update), and quits so the installer can relaunch the app. Browsers have no desktop bridge and fall back to opening the installer download URL.

## GitHub Integration

- `GET /api/github/context?projectPath=` → `{ github: GitHubContext }` (GitHub CI context for platform tools)

## OpenCode-Originated Tasks

- Tasks created by the OpenCode plugin include `policy.origin = "opencode"`. The daemon executor MUST NOT claim tasks whose `policy.origin === "opencode"`.
- Plugin updates its tasks via `POST /api/tasks/:id/status`.

## Error Responses

All endpoints return errors in the format:

```json
{
  "code": "error_code",
  "message": "Human-readable error message"
}
```

Common error codes:

- `not_found` (404): Resource not found
- `bad_request` (400): Invalid request parameters
- `repo_not_found` (400): Quarterdeck repo checkout not configured
- `not_a_git_repo` (400): Target path is not a git repository
- `logs_unavailable` (503): Log service not available
- `missing_or_invalid_<field>` (400): Required field missing or invalid
