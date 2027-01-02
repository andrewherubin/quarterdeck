import { useCallback, useEffect, useRef, useState } from "react";

interface LogRecord {
  ts: number;
  level: string;
  scope: string;
  event?: string;
  msg: string;
  data?: unknown;
  err?: { name?: string; message: string; stack?: string; code?: string | number };
  pid?: number;
  version?: string;
  source?: string;
}

interface DiagnosticRow {
  id: string;
  kind: string;
  title: string;
  description: string;
  query: string;
  summary: string;
  bundle_path?: string | null;
  task_id?: string | null;
  status: string;
  created_at: number;
  updated_at: number;
  task_status?: string | null;
  task_title?: string | null;
}

interface LogsResponse {
  items: LogRecord[];
  dir: string;
  level: string;
  retentionDays: number;
}

async function getJson<T>(path: string): Promise<T> {
  const r = await fetch(path, { headers: { Accept: "application/json" } });
  if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
  return (await r.json()) as T;
}

async function postJson<T>(path: string, body: unknown): Promise<T> {
  const r = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json", Accept: "application/json" },
    body: JSON.stringify(body),
  });
  if (!r.ok) {
    let msg = `${r.status} ${r.statusText}`;
    try {
      const j = (await r.json()) as any;
      msg = j?.message || msg;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
  return (await r.json()) as T;
}

const fmtTime = (ts?: number | null) =>
  ts ? `${new Date(ts).toLocaleDateString()} ${new Date(ts).toLocaleTimeString()}` : "—";

const pillForLevel = (level: string) => {
  const normalized = (level || "info").toLowerCase();
  if (normalized === "error") return "pill bad";
  if (normalized === "warn") return "pill warn";
  if (normalized === "info") return "pill free";
  return "pill";
};

function sinceFor(window: string): number | undefined {
  const now = Date.now();
  switch (window) {
    case "1h":
      return now - 60 * 60 * 1000;
    case "6h":
      return now - 6 * 60 * 60 * 1000;
    case "24h":
      return now - 24 * 60 * 60 * 1000;
    case "7d":
      return now - 7 * 24 * 60 * 60 * 1000;
    default:
      return undefined;
  }
}

function filterParams(options: {
  level: string;
  sinceWindow: string;
  scope: string;
  q: string;
  limit?: number;
}): URLSearchParams {
  const params = new URLSearchParams();
  const since = sinceFor(options.sinceWindow);
  if (since !== undefined) params.set("since", String(since));
  if (options.level) params.set("level", options.level);
  if (options.scope.trim()) params.set("scope", options.scope.trim());
  if (options.q.trim()) params.set("q", options.q.trim());
  if (options.limit) params.set("limit", String(options.limit));
  return params;
}

export function LogsPage({ onOpenTask }: { onOpenTask: (taskId: string) => void }) {
  const [level, setLevel] = useState("error"); // Default to errors only
  const [sinceWindow, setSinceWindow] = useState("24h");
  const [scope, setScope] = useState("");
  const [q, setQ] = useState("");
  const [records, setRecords] = useState<LogRecord[]>([]);
  const [meta, setMeta] = useState<{ dir: string; level: string; retentionDays: number } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [exporting, setExporting] = useState(false);
  const [exportMsg, setExportMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const [diagnostics, setDiagnostics] = useState<DiagnosticRow[]>([]);
  const [description, setDescription] = useState("");
  const [title, setTitle] = useState("");
  const [projectPath, setProjectPath] = useState("");
  const [createPR, setCreatePR] = useState(true);
  const [busy, setBusy] = useState(false);
  const [formMsg, setFormMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [lastTaskId, setLastTaskId] = useState("");

  const inFlight = useRef(false);

  // Minimal mode: show only recent errors/warns by default
  const [minimalMode, setMinimalMode] = useState(true);

  // Debounce free-text filters so typing doesn't fire a request per keystroke.
  // Level / time-window changes stay immediate via their direct deps below.
  const [debouncedQ, setDebouncedQ] = useState(q);
  const [debouncedScope, setDebouncedScope] = useState(scope);
  useEffect(() => { const id = setTimeout(() => setDebouncedQ(q), 300); return () => clearTimeout(id); }, [q]);
  useEffect(() => { const id = setTimeout(() => setDebouncedScope(scope), 300); return () => clearTimeout(id); }, [scope]);

  const loadLogs = useCallback(async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setLoading(true);
    try {
      // Minimal mode: limit to 50 records, error level only
      const limit = minimalMode ? 50 : 300;
      const effectiveLevel = minimalMode ? "error" : level;
      const params = filterParams({ level: effectiveLevel, sinceWindow, scope: debouncedScope, q: debouncedQ, limit });
      const data = await getJson<LogsResponse>(`/api/logs?${params.toString()}`);
      setRecords(data.items || []);
      setMeta({ dir: data.dir, level: data.level, retentionDays: data.retentionDays });
      setError("");
    } catch (err) {
      setError(String(err));
    } finally {
      inFlight.current = false;
      setLoading(false);
    }
  }, [level, sinceWindow, debouncedScope, debouncedQ, minimalMode]);

  const loadDiagnostics = useCallback(async () => {
    try {
      const limit = minimalMode ? 5 : 20;
      const data = await getJson<{ items: DiagnosticRow[] }>(`/api/diagnostics?limit=${limit}`);
      setDiagnostics(data.items || []);
    } catch {
      // diagnostics list is best-effort
    }
  }, [minimalMode]);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  useEffect(() => {
    // Reduced polling interval for better performance
    const id = setInterval(() => void loadLogs(), 30_000);
    return () => clearInterval(id);
  }, [loadLogs]);

  useEffect(() => {
    void loadDiagnostics();
    // Reduced polling interval for diagnostics
    const id = setInterval(() => void loadDiagnostics(), 60_000);
    return () => clearInterval(id);
  }, [loadDiagnostics]);

  async function exportLogs() {
    setExporting(true);
    setExportMsg(null);
    try {
      const params = filterParams({ level, sinceWindow, scope, q, limit: 2000 });
      const res = await fetch(`/api/logs/export?${params.toString()}`, { headers: { Accept: "application/json" } });
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
      const text = await res.text();
      const blob = new Blob([text], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `quarterdeck-logs-${Date.now()}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setExportMsg({ kind: "ok", text: "Logs exported successfully." });
    } catch (err) {
      setExportMsg({ kind: "error", text: String(err) });
      setError(String(err));
    } finally {
      setExporting(false);
    }
  }

  async function createBugfix(e: React.FormEvent) {
    e.preventDefault();
    setFormMsg(null);
    setLastTaskId("");
    if (!description.trim() && !title.trim()) {
      setFormMsg({ kind: "error", text: "Enter a bug description (or title) first." });
      return;
    }
    setBusy(true);
    try {
      const since = sinceFor(sinceWindow);
      const body: Record<string, unknown> = {
        description: description.trim() || undefined,
        title: title.trim() || undefined,
        createPR,
      };
      if (since !== undefined) body.since = since;
      if (level) body.level = level;
      if (scope.trim()) body.scope = scope.trim();
      if (q.trim()) body.q = q.trim();
      if (projectPath.trim()) body.projectPath = projectPath.trim();
      const result = await postJson<{ diagnostic: DiagnosticRow; task: { id: string } }>("/api/bugfix", body);
      setFormMsg({
        kind: "ok",
        text: `Bugfix task created (diagnostic ${result.diagnostic.id.slice(0, 8)}, task ${result.task.id.slice(0, 8)}).`,
      });
      setLastTaskId(result.task.id);
      setDescription("");
      setTitle("");
      await loadDiagnostics();
    } catch (err) {
      setFormMsg({ kind: "error", text: String(err) });
    } finally {
      setBusy(false);
    }
  }

  const summary = meta
    ? `Log dir: ${meta.dir} · ${records.length} shown · min level ${meta.level} · retention ${meta.retentionDays}d`
    : "";

  return (
    <div className="grid">
      <div className="card">
        <div className="cardHeader">
          <div>
            <h2 className="cardTitle">Durable logs</h2>
            <p className="cardSub">{summary || "Structured JSONL logs from daemon, executor, plugin, and desktop."}</p>
          </div>
          <div className="split">
            <label className="muted small" style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <input
                type="checkbox"
                checked={minimalMode}
                onChange={(e) => setMinimalMode(e.target.checked)}
                style={{ width: "auto" }}
              />
              Minimal view
            </label>
            <button type="button" className="btn ghost" onClick={() => void loadLogs()} disabled={loading}>
              {loading ? "Loading..." : "Reload"}
            </button>
            <button type="button" className="btn" onClick={() => void exportLogs()} disabled={exporting}>
              {exporting ? "Exporting..." : "Export JSON"}
            </button>
          </div>
          {exportMsg && <div className={`msg ${exportMsg.kind}`}>{exportMsg.text}</div>}
        </div>
        <div className="formGrid">
          <div>
            <label>Minimum level</label>
            <select value={level} onChange={(e) => setLevel(e.target.value)}>
              <option value="">All levels (debug+)</option>
              <option value="debug">debug</option>
              <option value="info">info</option>
              <option value="warn">warn</option>
              <option value="error">error</option>
            </select>
          </div>
          <div>
            <label>Time window</label>
            <select value={sinceWindow} onChange={(e) => setSinceWindow(e.target.value)}>
              <option value="1h">Last hour</option>
              <option value="6h">Last 6 hours</option>
              <option value="24h">Last 24 hours</option>
              <option value="7d">Last 7 days</option>
              <option value="all">All time</option>
            </select>
          </div>
          <div>
            <label>Scope prefix</label>
            <input value={scope} onChange={(e) => setScope(e.target.value)} placeholder="e.g. executor, plugin, http" />
          </div>
          <div>
            <label>Search (message, event, data)</label>
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="substring search" />
          </div>
        </div>
        {error && <div className="msg error">{error}</div>}
        {minimalMode && (
          <div className="msg small" style={{ marginTop: 12, background: "#1a2332", border: "1px solid #3a4a6b" }}>
            <strong>Minimal view active:</strong> Showing last 50 error-level records. Uncheck "Minimal view" or adjust filters to see more.
          </div>
        )}
      </div>

      <div className="grid twoEven">
        <div className="card">
          <div className="cardHeader">
            <div>
              <h2 className="cardTitle">Fix with agent</h2>
              <p className="cardSub">
                Bundles the filtered logs and starts a coder task that fixes the bug and opens a PR (uses the current filters above).
              </p>
            </div>
          </div>
          <form onSubmit={createBugfix} className="formGrid">
            <div className="full">
              <label>Bug description</label>
              <textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="What went wrong? Include steps to reproduce, expected vs actual behavior, and anything you noticed."
              />
            </div>
            <div>
              <label>Title (optional)</label>
              <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="short bug title" />
            </div>
            <div>
              <label>Repository path (optional)</label>
              <input
                value={projectPath}
                onChange={(e) => setProjectPath(e.target.value)}
                placeholder="defaults to the quarterdeck checkout"
              />
            </div>
            <div style={{ display: "flex", alignItems: "end", gap: 10 }}>
              <label style={{ display: "flex", alignItems: "center", gap: 8, margin: 0 }}>
                <input
                  type="checkbox"
                  checked={createPR}
                  onChange={(e) => setCreatePR(e.target.checked)}
                  style={{ width: "auto" }}
                />
                Create PR
              </label>
            </div>
            <div className="full split">
              <button className="btn primary" type="submit" disabled={busy}>
                {busy ? "Creating..." : "Create bugfix task"}
              </button>
              {lastTaskId && (
                <button className="btn ghost" type="button" onClick={() => onOpenTask(lastTaskId)}>
                  Open in Agents
                </button>
              )}
            </div>
          </form>
          {formMsg && <div className={`msg ${formMsg.kind}`}>{formMsg.text}</div>}
        </div>

        <div className="card">
          <div className="cardHeader">
            <div>
              <h2 className="cardTitle">Recent diagnostics</h2>
              <p className="cardSub">Log bundles attached to agent bugfix tasks.</p>
            </div>
            <button className="btn ghost" onClick={() => void loadDiagnostics()}>
              Reload
            </button>
          </div>
          <div className="list">
            {diagnostics.length === 0 && <div className="empty">No bugfix diagnostics yet.</div>}
            {diagnostics.map((d) => (
              <div
                key={d.id}
                className="listItem"
                style={{ cursor: d.task_id ? "pointer" : "default" }}
                onClick={() => d.task_id && onOpenTask(d.task_id)}
              >
                <div className="listTop">
                  <div className="listTitle">{d.title}</div>
                  <div className="split">
                    <span className={pillForLevel(d.task_status === "failed" ? "error" : d.task_status === "completed" ? "info" : "warn")}>
                      {d.task_status || d.status}
                    </span>
                  </div>
                </div>
                <div className="listMeta">
                  {fmtTime(d.created_at)} · diagnostic {d.id.slice(0, 8)}
                  {d.bundle_path ? ` · ${d.bundle_path}` : ""}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="card">
        <div className="cardHeader">
          <div>
            <h2 className="cardTitle">Log records</h2>
            <p className="cardSub">Newest first. Click details to inspect structured data and stack traces.</p>
          </div>
        </div>
        <div className="tableWrap">
          <table>
            <thead>
              <tr>
                <th>Time</th>
                <th>Level</th>
                <th>Scope</th>
                <th>Event</th>
                <th>Message</th>
              </tr>
            </thead>
            <tbody>
              {records.length === 0 && (
                <tr>
                  <td colSpan={5} className="empty">
                    {loading ? "Loading logs..." : "No log records match the current filters."}
                  </td>
                </tr>
              )}
              {records.map((record, index) => (
                <tr key={`${record.ts}-${index}`}>
                  <td className="mono" style={{ whiteSpace: "nowrap" }}>{fmtTime(record.ts)}</td>
                  <td>
                    <span className={pillForLevel(record.level)}>{record.level}</span>
                  </td>
                  <td className="mono">{record.scope}</td>
                  <td className="mono">{record.event || "—"}</td>
                  <td>
                    <div>{record.msg}</div>
                    {(record.data !== undefined || record.err) && (
                      <details style={{ marginTop: 6 }}>
                        <summary className="muted small" style={{ cursor: "pointer" }}>
                          details
                        </summary>
                        {record.data !== undefined && (
                          <pre style={{ marginTop: 6 }}>{JSON.stringify(record.data, null, 2)}</pre>
                        )}
                        {record.err && (
                          <pre style={{ marginTop: 6 }}>
                            {`${record.err.name || "Error"}: ${record.err.message}${record.err.stack ? `\n${record.err.stack}` : ""}`}
                          </pre>
                        )}
                      </details>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {meta && (
          <div className="msg small">
            Showing {records.length} records · log directory {meta.dir}
          </div>
        )}
      </div>
    </div>
  );
}

export default LogsPage;
