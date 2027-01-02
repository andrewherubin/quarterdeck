export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: "initial_schema",
    sql: `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  path TEXT NOT NULL UNIQUE,
  settings TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  parent_task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  root_task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  goal TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  priority INTEGER NOT NULL DEFAULT 0,
  agent TEXT,
  scope TEXT NOT NULL DEFAULT '{}',
  acceptance TEXT NOT NULL DEFAULT '{}',
  budget TEXT NOT NULL DEFAULT '{}',
  policy TEXT NOT NULL DEFAULT '{}',
  result TEXT,
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  completed_at INTEGER,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS task_dependencies (
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  depends_on_task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  PRIMARY KEY (task_id, depends_on_task_id)
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  agent TEXT,
  parent_session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
  model_provider TEXT,
  model_id TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS decisions (
  id TEXT PRIMARY KEY,
  session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
  task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  request_kind TEXT NOT NULL,
  chosen_provider TEXT NOT NULL,
  chosen_model TEXT NOT NULL,
  chosen_tier TEXT NOT NULL,
  reason TEXT NOT NULL,
  origin TEXT NOT NULL DEFAULT 'user',
  estimated_input_tokens INTEGER NOT NULL,
  output_reserve INTEGER NOT NULL,
  context_window INTEGER NOT NULL,
  utilization REAL NOT NULL,
  rejected TEXT NOT NULL DEFAULT '[]',
  local_lease TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS model_calls (
  id TEXT PRIMARY KEY,
  decision_id TEXT REFERENCES decisions(id) ON DELETE SET NULL,
  session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
  task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  agent TEXT,
  request_kind TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  tier TEXT NOT NULL,
  origin TEXT NOT NULL DEFAULT 'user',
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  reasoning_tokens INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  reported_cost REAL,
  estimated_cost REAL NOT NULL DEFAULT 0,
  latency_ms INTEGER,
  finish_reason TEXT,
  status TEXT NOT NULL DEFAULT 'ok',
  error_kind TEXT,
  started_at INTEGER NOT NULL,
  completed_at INTEGER
);

CREATE TABLE IF NOT EXISTS failures (
  id TEXT PRIMARY KEY,
  model_call_id TEXT REFERENCES model_calls(id) ON DELETE SET NULL,
  session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
  task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  status INTEGER,
  reason TEXT NOT NULL,
  cooldown_until INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS cooldowns (
  key TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  reason TEXT NOT NULL,
  hits INTEGER NOT NULL DEFAULT 1,
  started_at INTEGER NOT NULL,
  until INTEGER NOT NULL,
  last_hit_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS issues (
  key TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  kind TEXT NOT NULL,
  provider_id TEXT,
  model_id TEXT,
  task_class TEXT,
  reason TEXT NOT NULL,
  hits INTEGER NOT NULL DEFAULT 1,
  first_seen_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  until INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  resolution TEXT,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS model_task_stats (
  model_key TEXT NOT NULL,
  task_class TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  calls INTEGER NOT NULL DEFAULT 0,
  successes INTEGER NOT NULL DEFAULT 0,
  failures INTEGER NOT NULL DEFAULT 0,
  delegation_successes INTEGER NOT NULL DEFAULT 0,
  delegation_failures INTEGER NOT NULL DEFAULT 0,
  total_latency_ms INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (model_key, task_class, window_start)
);

CREATE TABLE IF NOT EXISTS local_leases (
  slot TEXT PRIMARY KEY,
  holder_session_id TEXT,
  holder_request_id TEXT,
  agent TEXT,
  acquired_at INTEGER NOT NULL,
  renewed_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS usage_daily (
  day TEXT NOT NULL,
  project_id TEXT,
  task_id TEXT,
  agent TEXT,
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  tier TEXT NOT NULL,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  reasoning_tokens INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  reported_cost REAL NOT NULL DEFAULT 0,
  estimated_cost REAL NOT NULL DEFAULT 0,
  calls INTEGER NOT NULL DEFAULT 0,
  failures INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, project_id, task_id, agent, provider_id, model_id, tier)
);

CREATE TABLE IF NOT EXISTS usage_limits (
  source TEXT NOT NULL,
  provider_id TEXT,
  window TEXT NOT NULL,
  percent REAL NOT NULL,
  limited INTEGER NOT NULL DEFAULT 0,
  resets_at INTEGER NOT NULL,
  raw TEXT NOT NULL DEFAULT '{}',
  fetched_at INTEGER NOT NULL,
  PRIMARY KEY (source, provider_id, window)
);

CREATE TABLE IF NOT EXISTS budgets (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  scope_id TEXT,
  period TEXT NOT NULL,
  metric TEXT NOT NULL,
  limit_value REAL NOT NULL,
  warn_threshold REAL NOT NULL DEFAULT 0.8,
  critical_threshold REAL NOT NULL DEFAULT 0.95,
  enforce TEXT NOT NULL DEFAULT 'warn',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS alerts (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  severity TEXT NOT NULL,
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  data TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  read_at INTEGER,
  dismissed_at INTEGER
);

CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  aggregate_type TEXT,
  aggregate_id TEXT,
  data TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS plugin_instances (
  id TEXT PRIMARY KEY,
  project_path TEXT NOT NULL,
  last_seen_at INTEGER NOT NULL,
  capabilities TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks(project_id);
CREATE INDEX IF NOT EXISTS idx_tasks_parent ON tasks(parent_task_id);
CREATE INDEX IF NOT EXISTS idx_tasks_root ON tasks(root_task_id);
CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);
CREATE INDEX IF NOT EXISTS idx_sessions_task ON sessions(task_id);
CREATE INDEX IF NOT EXISTS idx_decisions_session ON decisions(session_id);
CREATE INDEX IF NOT EXISTS idx_decisions_task ON decisions(task_id);
CREATE INDEX IF NOT EXISTS idx_model_calls_session ON model_calls(session_id);
CREATE INDEX IF NOT EXISTS idx_model_calls_task ON model_calls(task_id);
CREATE INDEX IF NOT EXISTS idx_model_calls_provider_model ON model_calls(provider_id, model_id);
CREATE INDEX IF NOT EXISTS idx_failures_model ON failures(provider_id, model_id);
CREATE INDEX IF NOT EXISTS idx_issues_status ON issues(status);
CREATE INDEX IF NOT EXISTS idx_alerts_created ON alerts(created_at);
CREATE INDEX IF NOT EXISTS idx_events_created ON events(created_at);
`,
  },
  {
    version: 2,
    name: "tasks_optional_project",
    sql: `
CREATE TABLE tasks_new (
  id TEXT PRIMARY KEY,
  project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  parent_task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  root_task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  goal TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  priority INTEGER NOT NULL DEFAULT 0,
  agent TEXT,
  scope TEXT NOT NULL DEFAULT '{}',
  acceptance TEXT NOT NULL DEFAULT '{}',
  budget TEXT NOT NULL DEFAULT '{}',
  policy TEXT NOT NULL DEFAULT '{}',
  result TEXT,
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  completed_at INTEGER,
  updated_at INTEGER NOT NULL
);

INSERT INTO tasks_new
  (id, project_id, parent_task_id, root_task_id, title, goal, status, priority, agent,
   scope, acceptance, budget, policy, result, created_at, started_at, completed_at, updated_at)
SELECT
  id, project_id, parent_task_id, root_task_id, title, goal, status, priority, agent,
  scope, acceptance, budget, policy, result, created_at, started_at, completed_at, updated_at
FROM tasks;

DROP TABLE tasks;
ALTER TABLE tasks_new RENAME TO tasks;

CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks(project_id);
CREATE INDEX IF NOT EXISTS idx_tasks_parent ON tasks(parent_task_id);
CREATE INDEX IF NOT EXISTS idx_tasks_root ON tasks(root_task_id);
CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);
`,
  },
  {
    version: 3,
    name: "diagnostics",
    sql: `
CREATE TABLE IF NOT EXISTS diagnostics (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'bugfix',
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  query TEXT NOT NULL DEFAULT '{}',
  summary TEXT NOT NULL DEFAULT '{}',
  bundle_path TEXT,
  task_id TEXT,
  status TEXT NOT NULL DEFAULT 'created',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_diagnostics_created ON diagnostics(created_at);
`,
  },
  {
    version: 4,
    name: "performance_indexes",
    sql: `
-- Indexes for metrics and usage queries
CREATE INDEX IF NOT EXISTS idx_model_calls_started ON model_calls(started_at);
CREATE INDEX IF NOT EXISTS idx_model_calls_tier ON model_calls(tier);
CREATE INDEX IF NOT EXISTS idx_model_calls_status ON model_calls(status);
CREATE INDEX IF NOT EXISTS idx_model_calls_agent ON model_calls(agent);
CREATE INDEX IF NOT EXISTS idx_model_calls_latency ON model_calls(latency_ms);

-- Composite indexes for common query patterns
CREATE INDEX IF NOT EXISTS idx_model_calls_status_started ON model_calls(status, started_at);
CREATE INDEX IF NOT EXISTS idx_model_calls_provider_started ON model_calls(provider_id, started_at);
CREATE INDEX IF NOT EXISTS idx_model_calls_tier_started ON model_calls(tier, started_at);

-- Indexes for decisions table
CREATE INDEX IF NOT EXISTS idx_decisions_created ON decisions(created_at);
CREATE INDEX IF NOT EXISTS idx_decisions_origin ON decisions(origin);
CREATE INDEX IF NOT EXISTS idx_decisions_kind ON decisions(request_kind);

-- Indexes for cooldowns (hot path for routing)
CREATE INDEX IF NOT EXISTS idx_cooldowns_until ON cooldowns(until);

-- Indexes for usage_daily aggregations
CREATE INDEX IF NOT EXISTS idx_usage_daily_day ON usage_daily(day);
CREATE INDEX IF NOT EXISTS idx_usage_daily_provider ON usage_daily(provider_id);
`,
  },
];
