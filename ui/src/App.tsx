import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { marked } from "marked";
import { LogsPage } from "./LogsPage";
import { GitTree } from "./GitTree";

type Page = "run" | "projects" | "agents" | "metrics" | "alerts" | "logs" | "settings";

interface Project {
  id: string; name: string; path: string; created_at?: number; updated_at?: number;
  stats?: { total?: number; active?: number; completed?: number; failed?: number };
  git?: GitInfo;
}
export interface WorktreeEntry { path: string; branch?: string; detached?: boolean; bare?: boolean; isMain?: boolean; prunable?: boolean; taskId?: string; active?: boolean; isQuarterdeck?: boolean; }
interface GitInfo { available?: boolean; branch?: string; remote?: string; dirty?: boolean; changedFiles?: number; lastCommit?: { hash?: string; message?: string; date?: string }; status?: string; worktrees?: WorktreeEntry[] }
interface ContextInfo { agentsMd?: boolean; skillsDir?: boolean; skills?: number; configFiles?: string[]; hasPackageJson?: boolean; hasTests?: boolean }
interface ProjectDetail { project?: Project; stats?: Project["stats"]; git?: GitInfo; context?: ContextInfo; tasks?: Task[] }
interface GithubPr { number?: number; title?: string; headRefName?: string; author?: string; url?: string; state?: string }
interface GithubRun { name?: string; conclusion?: string | null; status?: string | null; headBranch?: string; url?: string }
interface GithubInfo { owner?: string; repo?: string; source?: string | null; prs?: GithubPr[]; runs?: GithubRun[]; pages?: { url?: string; active?: boolean }; error?: string }
interface Task { id?: string; title?: string; goal?: string; status?: string; agent?: string | null; project_id?: string; project_path?: string; parent_task_id?: string | null; root_task_id?: string | null; created_at?: number; started_at?: number | null; updated_at?: number; completed_at?: number; result?: string | null; policy?: string }
interface AlertRow { id?: string; type?: string; severity?: string; title?: string; message?: string; created_at?: number; dismissed_at?: number | null }
interface UsageSummary { calls?: number; inputTokens?: number; outputTokens?: number; reasoningTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number; reportedCost?: number; estimatedCost?: number; failures?: number }
interface Health { status?: string; version?: string; pid?: number; startedAt?: number; home?: string }
interface Decision { id?: string; chosen_provider?: string; chosen_model?: string; chosen_tier?: string; reason?: string; request_kind?: string; estimated_input_tokens?: number; created_at?: number }
interface Settings { allowPaid?: boolean; outputReserve?: number; manualModel?: string; retentionDays?: number; warnThreshold?: number; criticalThreshold?: number; logLevel?: string; logRetentionDays?: number; bugfixRepoPath?: string; taskTimeoutMs?: number }
interface UpdateInfo { currentVersion?: string; latestVersion?: string; updateAvailable?: boolean; url?: string; assets?: Array<{ name: string; size: number; url: string }>; error?: string }
interface DayPoint { day: string; calls: number; tokens: number; cost: number; failures: number }

async function getJson<T>(path: string): Promise<T> {
  const r = await fetch(path, { headers: { Accept: "application/json" } });
  if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
  return (await r.json()) as T;
}
async function postJson<T>(path: string, body: unknown): Promise<T> {
  const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json", Accept: "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) { let msg = `${r.status} ${r.statusText}`; try { const j = await r.json() as any; msg = j?.message || msg; } catch {} throw new Error(msg); }
  return (await r.json()) as T;
}
async function putJson<T>(path: string, body: unknown): Promise<T> {
  const r = await fetch(path, { method: "PUT", headers: { "content-type": "application/json", Accept: "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) { let msg = `${r.status} ${r.statusText}`; try { const j = await r.json() as any; msg = j?.message || msg; } catch {} throw new Error(msg); }
  return (await r.json()) as T;
}
async function delJson<T>(path: string): Promise<T> {
  const r = await fetch(path, { method: "DELETE", headers: { Accept: "application/json" } });
  if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
  return (await r.json()) as T;
}

const fmtTime = (ts?: number | null) => ts ? new Date(ts).toLocaleString() : "—";
const fmtNum = (n?: number | null) => n === undefined || n === null || Number.isNaN(n) ? "—" : new Intl.NumberFormat().format(n);
const fmtMoney = (n?: number | null) => n === undefined || n === null || Number.isNaN(n) ? "—" : `$${Number(n).toFixed(4)}`;
function fmtDuration(ms?: number | null) { if (!ms || ms < 0) return "—"; if (ms < 1000) return `${Math.round(ms)}ms`; const s = Math.round(ms / 1000); if (s < 60) return `${s}s`; const m = Math.floor(s / 60); if (m < 60) return `${m}m ${s % 60}s`; return `${Math.floor(m / 60)}h ${m % 60}m`; }
const shortId = (id?: string | null) => id ? id.slice(0, 8) : "—";
const pillClass = (v?: string | null) => `pill ${(v || "").toLowerCase()}`;
function parseResult(raw?: string | null): any { if (!raw) return null; try { return JSON.parse(raw); } catch { return raw; } }
function parsePolicy(raw?: string | null): Record<string, unknown> { if (!raw) return {}; try { const v = JSON.parse(raw); return v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {}; } catch { return {}; } }
function isFollowupTask(t: Task): boolean { return parsePolicy(t.policy).followup === true; }

// Cheap deep-equality for JSON payloads so no-op refreshes skip state updates.
function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  try { return JSON.stringify(a) === JSON.stringify(b); } catch { return false; }
}

function renderResult(raw?: string | null): string {
  const r = parseResult(raw);
  if (r == null) return "No result yet.";
  if (typeof r === "string") return r;
  if (typeof r === "object" && ("stdout" in r || "timedOut" in r)) {
    const out = String((r as any).stdout ?? "");
    const texts: string[] = [];
    for (const line of out.split(/\r?\n/)) {
      const t = line.trim(); if (!t) continue;
      try {
        const ev = JSON.parse(t);
        if (ev?.type === "text" && typeof ev?.part?.text === "string") texts.push(ev.part.text);
      } catch { /* ignore */ }
    }
    const head = (r as any).timedOut ? "⏱ Timed out before completion.\n\n" : (r as any).code && (r as any).code !== 0 ? `Exit code ${(r as any).code}\n\n` : "";
    if (texts.length > 0) return head + texts.join("\n\n");
    if ((r as any).stderr) return head + String((r as any).stderr).slice(0, 2000);
    return head + out.slice(-2000);
  }
  if (typeof r === "object" && typeof (r as any).reason === "string" && (r as any).reason) {
    // Failure with a structured reason but no captured output (e.g. interrupted by daemon restart).
    const detail = typeof (r as any).detail === "string" ? (r as any).detail : "";
    return detail ? `${(r as any).reason}\n\n${detail}` : (r as any).reason;
  }
  return JSON.stringify(r, null, 2);
}

const NAV: Array<{ id: Page; label: string; icon: string; sub: string }> = [
  { id: "run", label: "Run", icon: "▶", sub: "Spin up an agent for a project" },
  { id: "projects", label: "Projects", icon: "◫", sub: "Manage projects and onboarding" },
  { id: "agents", label: "Agents", icon: "◉", sub: "Monitor running and queued work" },
  { id: "metrics", label: "Metrics", icon: "▤", sub: "Routing, performance, and cost" },
  { id: "alerts", label: "Alerts", icon: "!", sub: "Limits, failures, and notifications" },
  { id: "logs", label: "Logs", icon: "☰", sub: "Durable logs, diagnostics, and agent bug fixes" },
  { id: "settings", label: "Settings", icon: "⚙", sub: "Runtime and platform info" },
];

export function App() {
  const [page, setPage] = useState<Page>("run");
  const [health, setHealth] = useState<Health | null>(null);
  const [healthErr, setHealthErr] = useState("");
  const [refreshError, setRefreshError] = useState("");
  const [projects, setProjects] = useState<Project[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [alerts, setAlerts] = useState<AlertRow[]>([]);
  const [usage, setUsage] = useState<UsageSummary | null>(null);
  const [metrics, setMetrics] = useState<any>(null);
  const [timeseries, setTimeseries] = useState<DayPoint[]>([]);

  const [selectedProjectPath, setSelectedProjectPath] = useState(() => localStorage.getItem("quarterdeck.projectPath") || "");
  const [prompt, setPrompt] = useState("");
  const [model, setModel] = useState("");
  const [runBusy, setRunBusy] = useState(false);
  const [runMsg, setRunMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const [selectedTaskId, setSelectedTaskId] = useState<string>("");
  const [taskDetail, setTaskDetail] = useState<Task | null>(null);
  const [taskTree, setTaskTree] = useState<Task[]>([]);

  const refreshInFlight = useRef(false);
  const refreshPending = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => { return () => { mountedRef.current = false; }; }, []);

  const selectedProject = useMemo(() => projects.find(p => p.path === selectedProjectPath) || null, [projects, selectedProjectPath]);
  const activeProjectPath = selectedProject?.path || "";

  // Mirror of the selected task id so in-flight detail fetches can be discarded
  // when the user switches tasks quickly.
  const selectedTaskIdRef = useRef(selectedTaskId);
  selectedTaskIdRef.current = selectedTaskId;

  const loadTaskDetail = useCallback(async () => {
    const id = selectedTaskIdRef.current;
    if (!id) { setTaskDetail(null); setTaskTree([]); return; }
    try {
      const [d, tr] = await Promise.all([
        getJson<{task: Task}>(`/api/tasks/${id}`),
        getJson<{items: Task[]}>(`/api/tasks/${id}/tree`).catch(() => ({items: []})),
      ]);
      if (selectedTaskIdRef.current !== id) return;
      setTaskDetail(d.task);
      setTaskTree(tr.items || []);
    } catch {
      if (selectedTaskIdRef.current !== id) return;
      setTaskDetail(null);
      setTaskTree([]);
    }
  }, []);

  // A primitive "cursor" that only changes when the selected task's status or
  // updated_at actually changes (the tasks list is stable across no-op refreshes).
  const selectedTaskSig = useMemo(() => {
    if (!selectedTaskId) return "";
    const t = tasks.find(x => x.id === selectedTaskId);
    return `${selectedTaskId}|${t?.status ?? ""}|${t?.updated_at ?? ""}`;
  }, [selectedTaskId, tasks]);

  const refresh = useCallback(async () => {
    if (refreshInFlight.current) {
      refreshPending.current = true;
      return;
    }
    refreshInFlight.current = true;
    try {
      const [h, p, t, a, u, m, ts] = await Promise.all([
        getJson<Health>("/api/health").catch(e => { const msg = String(e); if (mountedRef.current) { setHealthErr(msg); setRefreshError(`Daemon unreachable: ${msg}`); } return null; }),
        getJson<{items: Project[]}>("/api/projects").catch(() => ({items: []})),
        getJson<{items: Task[]}>("/api/tasks").catch(() => ({items: []})),
        getJson<{items: AlertRow[]}>("/api/alerts").catch(() => ({items: []})),
        getJson<{summary: UsageSummary}>("/api/usage/summary").catch(() => ({summary: {}})),
        getJson<any>("/api/metrics/overview").catch(() => null),
        getJson<{days: DayPoint[]}>("/api/metrics/timeseries?days=7").catch(() => ({days: []})),
      ]);
      if (!mountedRef.current) return;
      if (h) { setHealth(prev => sameJson(prev, h) ? prev : h); setHealthErr(""); setRefreshError(""); }
      setProjects(prev => sameJson(prev, p.items || []) ? prev : p.items || []);
      setTasks(prev => sameJson(prev, t.items || []) ? prev : t.items || []);
      setAlerts(prev => sameJson(prev, a.items || []) ? prev : a.items || []);
      setUsage(prev => sameJson(prev, u.summary || null) ? prev : u.summary || null);
      setMetrics((prev: any) => sameJson(prev, m) ? prev : m);
      setTimeseries(prev => sameJson(prev, ts.days || []) ? prev : ts.days || []);
    } catch (e) {
      if (mountedRef.current) setRefreshError(String(e));
    } finally {
      refreshInFlight.current = false;
      if (refreshPending.current) {
        refreshPending.current = false;
        setTimeout(() => { void refresh(); }, 0);
      }
    }
  }, []);

  useEffect(() => { refresh(); const id = setInterval(refresh, 5000); return () => clearInterval(id); }, [refresh]);
  useEffect(() => { localStorage.setItem("quarterdeck.projectPath", selectedProjectPath); }, [selectedProjectPath]);
  useEffect(() => {
    if (!selectedTaskId) { setTaskDetail(null); setTaskTree([]); return; }
    // Fetch detail/tree on selection or on a status/update change, then poll
    // while the selected task is still active. Settled tasks are fetched once.
    void loadTaskDetail();
    const t = tasks.find(x => x.id === selectedTaskId);
    const active = t?.status === "running" || t?.status === "queued";
    if (!active) return;
    const id = setInterval(() => { void loadTaskDetail(); }, 5000);
    return () => clearInterval(id);
  }, [selectedTaskSig, loadTaskDetail]);

  const onRun = useCallback(async (e: React.FormEvent) => {
    e.preventDefault(); setRunMsg(null);
    if (!prompt.trim()) { setRunMsg({ kind: "error", text: "Enter a goal for the agent." }); return; }
    setRunBusy(true);
    try {
      const res = await postJson<{task: Task}>("/api/run", { projectPath: activeProjectPath || undefined, prompt: prompt.trim(), model: model.trim() || undefined });
      setRunMsg({ kind: "ok", text: `Agent started (task ${shortId(res.task?.id)}).` });
      setPrompt(""); setSelectedTaskId(res.task?.id || ""); setPage("agents");
      await refresh();
    } catch (err) { setRunMsg({ kind: "error", text: String(err) }); } finally { setRunBusy(false); }
  }, [prompt, model, activeProjectPath, refresh]);

  const openTask = useCallback((id: string) => { setSelectedTaskId(id); setPage("agents"); }, []);
  const selectProjectForRun = useCallback((p: Project) => { setSelectedProjectPath(p.path); setPage("run"); }, []);

  const visibleTasks = useMemo(() => {
    const list = selectedProject ? tasks.filter(t => t.project_id === selectedProject.id) : tasks;
    return [...list].sort((a,b) => (b.updated_at || b.created_at || 0) - (a.updated_at || a.created_at || 0));
  }, [tasks, selectedProject]);

  const recentTasks = useMemo(() => visibleTasks.slice(0, 8), [visibleTasks]);
  const runningCount = tasks.filter(t => t.status === "running").length;
  const queuedCount = tasks.filter(t => t.status === "queued").length;
  const activeCount = runningCount + queuedCount;

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand"><div className="brandRow"><img src="/icon.png" alt="Quarterdeck" className="brandLogo" /><div className="brandMark">Quarterdeck</div></div><div className="brandSub">Local agent command center</div></div>
        <nav className="nav" aria-label="Primary">
          {NAV.map(item => (
            <button
              key={item.id}
              type="button"
              className={`navItem ${page === item.id ? "active" : ""}`}
              onClick={() => setPage(item.id)}
              aria-current={page === item.id ? "page" : undefined}
            >
              <span className="navIcon" aria-hidden="true">{item.icon}</span><span>{item.label}</span>
            </button>
          ))}
        </nav>
        <div className="sideFooter">
          <div><span className={`dot ${health?.status === "ok" ? "ok" : "bad"}`}></span>{health?.status === "ok" ? "Daemon connected" : "Daemon offline"}</div>
          <div style={{marginTop:8}}>{runningCount} running · {queuedCount} queued</div>
          {activeCount > 0 && <div style={{marginTop:6, display:"flex", alignItems:"center", gap:6}}><span className="pill running">●</span><span className="muted small">{activeCount} active now</span></div>}
        </div>
      </aside>

      <main className="main">
        <div className="topbar">
          <div><h1 className="pageTitle">{NAV.find(n=>n.id===page)?.label}</h1><p className="pageSub">{NAV.find(n=>n.id===page)?.sub}</p></div>
        </div>

        {refreshError && (
          <div className="msg error" role="alert" style={{ marginTop: 0, marginBottom: 16, padding: "10px 12px", border: "1px solid #6b2f2f", borderRadius: 10, background: "#2a1212" }}>
            {refreshError}
          </div>
        )}

        <div className="pageBody">
          {page === "run" && <RunPage projects={projects} selectedProjectPath={activeProjectPath} setSelectedProjectPath={setSelectedProjectPath} model={model} setModel={setModel} prompt={prompt} setPrompt={setPrompt} onRun={onRun} runBusy={runBusy} runMsg={runMsg} tasks={recentTasks} onSelectTask={openTask} />}
          {page === "projects" && <ProjectsPage projects={projects} refresh={refresh} onSelect={selectProjectForRun} />}
          {page === "agents" && <AgentsPage tasks={tasks} projects={projects} selectedTaskId={selectedTaskId} setSelectedTaskId={setSelectedTaskId} taskDetail={taskDetail} taskTree={taskTree} refresh={refresh} reloadDetail={loadTaskDetail} />}
          {page === "metrics" && <MetricsPage usage={usage} metrics={metrics} timeseries={timeseries} />}
          {page === "alerts" && <AlertsPage alerts={alerts} refresh={refresh} />}
          {page === "logs" && <LogsPage onOpenTask={openTask} />}
          {page === "settings" && <SettingsPage health={health} healthErr={healthErr} />}
        </div>
      </main>
    </div>
  );
}

const RunPage = memo(function RunPage(props: any) {
  const { projects, selectedProjectPath, setSelectedProjectPath, model, setModel, prompt, setPrompt, onRun, runBusy, runMsg, tasks, onSelectTask } = props;
  return (
    <div className="grid two">
      <div className="card">
        <div className="cardHeader"><div><h2 className="cardTitle">Spin up an agent</h2><p className="cardSub">Pick a project or leave it empty for the general agent, define the goal, and let Quarterdeck pick the right agent and route and run it.</p></div></div>
        <form onSubmit={onRun} className="formGrid">
          <div><label>Project</label><select value={selectedProjectPath} onChange={e=>setSelectedProjectPath(e.target.value)}><option value="">No project (general)</option>{projects.map((p:Project)=><option key={p.id} value={p.path}>{p.name} — {p.path}</option>)}</select></div>
          <div className="full"><label>Goal</label><textarea value={prompt} onChange={e=>setPrompt(e.target.value)} placeholder="Describe the outcome you want. Be specific about what should change, what done looks like, and any constraints." /></div>
          <div><label>Model override (optional)</label><input value={model} onChange={e=>setModel(e.target.value)} placeholder="provider/model (leave empty for auto routing)" /></div>
          <div style={{display:"flex", alignItems:"end"}}><button className="btn primary" disabled={runBusy} type="submit">{runBusy ? "Starting..." : "Run agent"}</button></div>
        </form>
        {runMsg && <div className={`msg ${runMsg.kind}`}>{runMsg.text}</div>}
      </div>
      <div className="card">
        <div className="cardHeader"><div><h2 className="cardTitle">Recent runs</h2><p className="cardSub">Latest tasks for the selected project, or all tasks including general.</p></div></div>
        <div className="list">
          {tasks.length === 0 && <div className="empty">No runs yet.</div>}
          {tasks.map((t:Task)=>(
            <button type="button" className="listItem" key={t.id} onClick={()=>onSelectTask(t.id)} style={{cursor:"pointer", textAlign:"left", width:"100%"}}>
              <div className="listTop"><div className="listTitle">{t.title || t.goal || "Untitled task"}</div><span className={pillClass(t.status)}>{t.status || "unknown"}</span></div>
              <div className="listMeta hoverOnly">{t.agent || "agent"} · {fmtTime(t.updated_at || t.created_at)} · {shortId(t.id)}</div>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
});

const ProjectsPage = memo(function ProjectsPage({projects, refresh, onSelect}: {projects: Project[]; refresh: ()=>Promise<void>; onSelect: (p:Project)=>void}) {
  const [detailId, setDetailId] = useState<string>("");
  const [detail, setDetail] = useState<ProjectDetail | null>(null);
  const [msg, setMsg] = useState<{kind:"ok"|"error"; text:string}|null>(null);
  const [busy, setBusy] = useState(false);

  // add project form
  const [newPath, setNewPath] = useState(""); const [newName, setNewName] = useState("");

  // onboarding wizard
  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardStep, setWizardStep] = useState(1);
  const [wizardPath, setWizardPath] = useState("");
  const [wizardScan, setWizardScan] = useState<ProjectDetail | null>(null);
  const [wizardMsg, setWizardMsg] = useState<{kind:"ok"|"error"; text:string}|null>(null);

  const loadDetail = useCallback(async (id: string) => {
    if (!id) { setDetail(null); return; }
    try { const d = await getJson<ProjectDetail>(`/api/projects/${id}`); setDetail(d); } catch { setDetail(null); }
  }, []);
  useEffect(() => { loadDetail(detailId); }, [detailId, loadDetail]);

  const [github, setGithub] = useState<GithubInfo | null>(null);
  const [githubLoading, setGithubLoading] = useState(false);
  useEffect(() => {
    setGithub(null);
    if (!detailId) return;
    let cancelled = false;
    setGithubLoading(true);
    (async () => {
      try {
        const r = await getJson<{github: GithubInfo}>(`/api/projects/${detailId}/github`);
        if (!cancelled) setGithub(r.github || null);
      } catch { if (!cancelled) setGithub(null); } finally { if (!cancelled) setGithubLoading(false); }
    })();
    return () => { cancelled = true; };
  }, [detailId]);

  async function addProject(e: React.FormEvent) {
    e.preventDefault(); setMsg(null); if (!newPath.trim()) { setMsg({kind:"error", text:"Path required"}); return; }
    try { const r = await postJson<{project: Project}>("/api/projects", { path: newPath.trim(), name: newName.trim() || undefined }); setNewPath(""); setNewName(""); setMsg({kind:"ok", text:"Project added"}); await refresh(); setDetailId(r.project.id); } catch (err) { setMsg({kind:"error", text:String(err)}); }
  }
  async function scan() { if (!detailId) return; setBusy(true); try { const d = await postJson<ProjectDetail>(`/api/projects/${detailId}/scan`, {}); setDetail(d); setMsg({kind:"ok", text:"Scanned."}); } catch (err) { setMsg({kind:"error", text:String(err)}); } finally { setBusy(false); } }
  async function syncGit() {
    if (!detailId) return;
    setBusy(true);
    try {
      const r = await postJson<any>(`/api/projects/${detailId}/git-sync`, {});
      if (r?.detail) setDetail(r.detail);
      const result = r?.result;
      if (result) {
        const parts: string[] = [];
        if (result.fetched) parts.push("fetched/pruned");
        if (result.recentered) parts.push("recentered to main");
        if (result.fastForwarded) parts.push("fast-forwarded main");
        else if (result.fastForwardSkipped) parts.push(result.fastForwardSkipped);
        if (Array.isArray(result.mergedLocalBranchesDeleted) && result.mergedLocalBranchesDeleted.length > 0) {
          parts.push(`deleted merged branches: ${result.mergedLocalBranchesDeleted.join(", ")}`);
        }
        if (Array.isArray(result.prunedWorktrees) && result.prunedWorktrees.length > 0) {
          parts.push(`removed ${result.prunedWorktrees.length} stale worktree(s)`);
        }
        if (Array.isArray(result.worktreePruneSkipped) && result.worktreePruneSkipped.length > 0) {
          parts.push(`${result.worktreePruneSkipped.length} worktree(s) could not be removed`);
        }
        if (Array.isArray(result.errors) && result.errors.length > 0) parts.push(`errors: ${result.errors.join("; ")}`);
        setMsg({ kind: result.errors?.length ? "error" : "ok", text: parts.join(" · ") || "Git sync complete." });
      } else {
        setMsg({ kind: "ok", text: "Git sync complete." });
      }
      await refresh();
    } catch (err) {
      setMsg({ kind: "error", text: String(err) });
    } finally {
      setBusy(false);
    }
  }
  async function onboard(mode: "agent"|"local") {
    if (!detailId) return; setBusy(true);
    try { const r = await postJson<{task?: Task; applied?: string[]}>(`/api/projects/${detailId}/onboard`, { mode }); if (mode === "local") { setMsg({kind:"ok", text:`Applied locally: ${(r.applied||[]).join(", ") || "nothing to add"}`}); } else { setMsg({kind:"ok", text:`Onboarding agent started (task ${shortId(r.task?.id)})`}); } await refresh(); await loadDetail(detailId); } catch (err) { setMsg({kind:"error", text:String(err)}); } finally { setBusy(false); }
  }
  async function remove(id: string) { if (!confirm("Remove this project from Quarterdeck? (Files are not deleted)")) return; try { await delJson(`/api/projects/${id}`); setDetailId(""); setMsg({kind:"ok", text:"Project removed"}); await refresh(); } catch (err) { setMsg({kind:"error", text:String(err)}); } }

  // wizard actions
  async function wizardStep2() {
    setWizardMsg(null); if (!wizardPath.trim()) { setWizardMsg({kind:"error", text:"Enter a project path"}); return; }
    try {
      const r = await postJson<{project: Project}>("/api/projects", { path: wizardPath.trim() });
      const d = await postJson<ProjectDetail>(`/api/projects/${r.project.id}/scan`, {});
      setWizardScan(d); setWizardStep(2);
      await refresh();
    } catch (err) { setWizardMsg({kind:"error", text:String(err)}); }
  }
  async function wizardOnboard(mode: "agent"|"local") {
    const id = wizardScan?.project?.id; if (!id) return;
    try { const r = await postJson<{task?: Task; applied?: string[]}>(`/api/projects/${id}/onboard`, { mode }); setWizardMsg({kind:"ok", text: mode === "local" ? `Applied: ${(r.applied||[]).join(", ") || "already set up"}` : `Onboarding task started (${shortId(r.task?.id)})`}); setDetailId(id); await refresh(); await loadDetail(id); } catch (err) { setWizardMsg({kind:"error", text:String(err)}); }
  }

  async function pickDirectory(set: (v: string) => void) {
    const api = (window as unknown as { quarterdeck?: { selectDirectory?: () => Promise<string | null> } }).quarterdeck;
    if (!api?.selectDirectory) return;
    const v = await api.selectDirectory();
    if (typeof v === "string" && v) set(v);
  }
  const canPickDirectory = typeof (window as unknown as { quarterdeck?: { selectDirectory?: unknown } }).quarterdeck?.selectDirectory === "function";

  // Only count Quarterdeck-managed worktrees (under .quarterdeck/worktrees/).
  const taskWorktrees = (detail?.git?.worktrees || []).filter((w: WorktreeEntry) => !w.isMain && !w.bare && w.isQuarterdeck);
  const staleWorktrees = taskWorktrees.filter((w) => !w.active).length;
  const activeWorktrees = taskWorktrees.filter((w) => w.active).length;
  const needsOnboard = detail?.context ? (!detail.context.agentsMd || (detail.context.skills || 0) === 0) : false;

  return (
    <div className="grid" style={{gap:16}}>
      <div className="grid cards">
        <div className="card"><div className="statLabel">Projects</div><div className="statValue">{projects.length}</div><div className="statMeta">Registered in Quarterdeck</div></div>
        <div className="card"><div className="statLabel">Active tasks</div><div className="statValue">{projects.reduce((a,p)=>a+(p.stats?.active||0),0)}</div><div className="statMeta">Queued/running now</div></div>
        <div className="card"><div className="statLabel">Completed</div><div className="statValue">{projects.reduce((a,p)=>a+(p.stats?.completed||0),0)}</div><div className="statMeta">Across all projects</div></div>
        <div className="card"><div className="statLabel">Failures</div><div className="statValue">{projects.reduce((a,p)=>a+(p.stats?.failed||0),0)}</div><div className="statMeta">Needs attention</div></div>
      </div>

      <div className="grid twoEven">
        <div className="card">
          <div className="cardHeader"><div><h2 className="cardTitle">Add a project</h2><p className="cardSub">Projects are optional. Register an existing folder to give agents project context, or use the onboarding wizard.</p></div><button className="btn primary" onClick={()=>{setWizardOpen(true); setWizardStep(1); setWizardScan(null); setWizardMsg(null);}}>Onboarding wizard</button></div>
          <form onSubmit={addProject} className="formGrid">
            <div className="full">
              <label>Project path</label>
              <div style={{display:"flex",gap:8}}>
                <input value={newPath} onChange={e=>setNewPath(e.target.value)} placeholder="C:\\path\\to\\project" style={{flex:1}} />
                {canPickDirectory && <button type="button" className="btn ghost" onClick={()=>void pickDirectory(setNewPath)}>Browse…</button>}
              </div>
            </div>
            <div><label>Name (optional)</label><input value={newName} onChange={e=>setNewName(e.target.value)} placeholder="My project" /></div>
            <div style={{display:"flex",alignItems:"end"}}><button className="btn primary" type="submit">Add project</button></div>
          </form>
          {msg && <div className={`msg ${msg.kind}`}>{msg.text}</div>}
        </div>

        <div className="card">
          <div className="cardHeader"><div><h2 className="cardTitle">Registered projects</h2><p className="cardSub">Click a project to inspect and onboard it.</p></div><button className="btn ghost" onClick={async()=>{ setBusy(true); try { const r = await postJson<any>("/api/projects/git-sync", {}); const n = (r?.items||[]).length; const parts: string[] = [`Synced git for ${n} project(s).`]; const details = (r?.details as any[]) || []; for (const d of details) { if (d?.result?.recentered) parts.push("recentered to main"); if (d?.result?.fastForwarded) parts.push("fast-forwarded"); } setMsg({kind:"ok", text: parts.join(" · ")}); await refresh(); if (detailId) await loadDetail(detailId); } catch(err){ setMsg({kind:"error", text:String(err)});} finally { setBusy(false);} }} disabled={busy}>Sync all git</button></div>
          <div className="list">
            {projects.length === 0 && <div className="empty">No projects yet. Add one, or run the general agent without a project.</div>}
            {projects.map(p => (
              <div
                key={p.id}
                className="listItem"
                style={{cursor:"pointer", borderColor: detailId===p.id ? "#4b6ab0" : undefined}}
                onClick={()=>setDetailId(p.id)}
                role="button"
                tabIndex={0}
                aria-pressed={detailId===p.id}
                onKeyDown={(e)=>{ if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setDetailId(p.id); } }}
              >
                <div className="listTop">
                  <div><div className="listTitle">{p.name}</div><div className="listMeta mono hoverOnly" title={p.path}>{p.path}</div></div>
                  <div className="split">
                    {p.git?.available ? <span className={`pill ${p.git.dirty ? "warn" : "ok"}`}>{p.git.defaultBranch ?? p.git.branch}{p.git.dirty ? " *" : ""}</span> : <span className="pill">no git</span>}
                    <button type="button" className="btn ghost" onClick={(e)=>{e.stopPropagation(); onSelect(p);}} onKeyDown={(e)=>e.stopPropagation()}>Run</button>
                  </div>
                </div>
                <div className="split" style={{marginTop:10}}>
                  <span className="pill">{p.stats?.total || 0} tasks</span>
                  <span className="pill running">{p.stats?.active || 0} active</span>
                  <span className="pill completed">{p.stats?.completed || 0} done</span>
                  {(p.stats?.failed || 0) > 0 && <span className="pill failed">{p.stats?.failed} failed</span>}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {wizardOpen && (
        <div className="card">
          <div className="cardHeader"><div><h2 className="cardTitle">Onboarding wizard — step {wizardStep} of 3</h2><p className="cardSub">{wizardStep===1 ? "Choose a project folder" : wizardStep===2 ? "Review scan results" : "Choose how to onboard"}</p></div><button className="btn ghost" onClick={()=>setWizardOpen(false)}>Close</button></div>
          {wizardStep === 1 && (
            <div className="formGrid">
              <div className="full">
                <label>Project path</label>
                <div style={{display:"flex",gap:8}}>
                  <input value={wizardPath} onChange={e=>setWizardPath(e.target.value)} placeholder="C:\\path\\to\\project" style={{flex:1}} />
                  {canPickDirectory && <button type="button" className="btn ghost" onClick={()=>void pickDirectory(setWizardPath)}>Browse…</button>}
                </div>
              </div>
              <div><button className="btn primary" onClick={wizardStep2}>Scan project</button></div>
            </div>
          )}
          {wizardStep === 2 && wizardScan && (
            <div className="list">
              <div className="listItem"><div className="listTitle">{wizardScan.project?.name}</div><div className="listMeta mono">{wizardScan.project?.path}</div></div>
              <div className="split">
                <span className={`pill ${wizardScan.git?.available ? "ok" : "warn"}`}>git: {wizardScan.git?.available ? "yes" : "no"}</span>
                <span className={`pill ${wizardScan.context?.agentsMd ? "ok" : "warn"}`}>AGENTS.md: {wizardScan.context?.agentsMd ? "yes" : "no"}</span>
                <span className={`pill ${(wizardScan.context?.skills||0)>0 ? "ok" : "warn"}`}>skills: {wizardScan.context?.skills || 0}</span>
                <span className={`pill ${wizardScan.context?.hasTests ? "ok" : "warn"}`}>tests: {wizardScan.context?.hasTests ? "yes" : "no"}</span>
                <span className="pill">configs: {(wizardScan.context?.configFiles||[]).join(", ") || "none"}</span>
              </div>
              <div className="split"><button className="btn ghost" onClick={()=>setWizardStep(1)}>Back</button><button className="btn primary" onClick={()=>setWizardStep(3)}>Continue</button></div>
            </div>
          )}
          {wizardStep === 3 && (
            <div className="list">
              <div className="listItem"><div className="listTitle">Option A — Run onboarding agent</div><div className="listMeta">The orchestrator inspects the repo, initializes git if needed, and writes a slim AGENTS.md + skills. Nothing else is changed.</div><button className="btn primary" style={{marginTop:10}} onClick={()=>wizardOnboard("agent")}>Run onboarding agent</button></div>
              <div className="listItem"><div className="listTitle">Option B — Apply local template</div><div className="listMeta">Copies the slim AGENTS.md (if missing) and skills into .opencode/skills. Fast, no model calls.</div><button className="btn ghost" style={{marginTop:10}} onClick={()=>wizardOnboard("local")}>Apply template</button></div>
            </div>
          )}
          {wizardMsg && <div className={`msg ${wizardMsg.kind}`}>{wizardMsg.text}</div>}
        </div>
      )}

      {detail && (
        <div className="card">
          <div className="cardHeader">
            <div>
              <h2 className="cardTitle" style={{display:"inline-flex", alignItems:"center", gap:8}}>{detail.project?.name}{needsOnboard ? <span className="pill warn">needs onboarding</span> : <span className="pill ok">onboarded</span>}</h2>
              <p className="cardSub mono">{detail.project?.path}</p>
            </div>
            <div className="split">
              <button className="btn ghost" onClick={scan} disabled={busy}>Scan</button>
              <button className="btn ghost" onClick={syncGit} disabled={busy}>Sync & clean worktrees</button>
              <button className="btn primary" onClick={()=>onboard("agent")} disabled={busy}>Onboard with agent</button>
              <button className="btn ghost" onClick={()=>onboard("local")} disabled={busy}>Apply local template</button>
              <button className="btn ghost" onClick={()=>detail.project?.id && remove(detail.project.id)}>Delete</button>
            </div>
          </div>
          <div className="grid twoEven">
            <div className="list">
              <div className="listItem">
                <div className="statLabel">Git</div>
                <div className="listMeta" style={{marginTop:8}}>
                  {detail.git?.available ? (
                    <>
                      <div className="split" style={{marginBottom:10}}>
                        <span className="pill">{detail.git.branch || "(unknown)"}</span>
                        <span className={`pill ${detail.git.dirty ? "dirty" : "clean"}`}>{detail.git.dirty ? "dirty" : "clean"}</span>
                        <span className="pill">{detail.git.changedFiles || 0} changed</span>
                        <span className="pill ok">main tracked</span>
                      </div>
                      <div className="listMeta" style={{marginBottom:10}}>{activeWorktrees} active worktree{activeWorktrees===1?"":"s"} where agents are working · {staleWorktrees} stale (cleanable with “Sync & clean worktrees”)</div>
                      <GitTree git={detail.git} worktrees={detail.git.worktrees} />
                      <details style={{marginTop:10}}>
                        <summary className="muted small" style={{cursor:"pointer"}}>Details</summary>
                        <div style={{marginTop:8}}>
                          {detail.git.remote && <div className="mono small" style={{marginBottom:6}} title={detail.git.remote}>{detail.git.remote}</div>}
                          <div className="small muted" style={{marginBottom:6}}>
                            {detail.git.lastCommit?.message || "no commits"}
                            {detail.git.lastCommit?.hash ? <span className="mono"> ({shortId(detail.git.lastCommit.hash)})</span> : null}
                          </div>
                          {detail.git.status && <pre style={{marginTop:6, maxHeight:160, overflow:"auto"}}>{detail.git.status}</pre>}
                        </div>
                      </details>
                    </>
                  ) : <span className="pill warn">Not a git repository</span>}
                </div>
              </div>
              <div className="listItem">
                <div className="statLabel">Context</div>
                <div className="split" style={{marginTop:8}}>
                  <span className={`pill ${detail.context?.agentsMd ? "ok" : "warn"}`}>AGENTS.md {detail.context?.agentsMd ? "present" : "missing"}</span>
                  <span className={`pill ${(detail.context?.skills||0)>0 ? "ok" : "warn"}`}>skills {detail.context?.skills || 0}</span>
                  <span className={`pill ${detail.context?.hasTests ? "ok" : "warn"}`}>tests {detail.context?.hasTests ? "yes" : "no"}</span>
                </div>
                <details style={{marginTop:8}}>
                  <summary className="muted small" style={{cursor:"pointer"}}>Config files</summary>
                  <div className="listMeta" style={{marginTop:6}}>{detail.context?.configFiles?.join(", ") || "no config files"}</div>
                </details>
              </div>
            </div>
            <div>
              <div className="statLabel" style={{marginBottom:8}}>GitHub</div>
              <div className="list">
                {githubLoading && <div className="muted">Loading GitHub…</div>}
                {!githubLoading && !github && <div className="muted">No GitHub data{detail.git?.remote ? " (repository may be private or `gh`/REST unavailable)" : " — no origin remote"}.</div>}
                {github && github.error && !github.prs && !github.runs && <div className="muted">{github.error}</div>}
                {github && (github.owner || github.repo) && <div className="listItem"><div className="statLabel">Repository</div><div className="listMeta mono" style={{marginTop:6}}>{github.owner}/{github.repo} <span className="muted">({github.source || "unknown source"})</span></div></div>}
                {github && (github.prs || []).length > 0 && <div className="listItem"><div className="statLabel">Open PRs</div>{github.prs!.slice(0,8).map((p)=>(
                  <div key={p.number} className="listTop" style={{marginTop:8}}><div className="listTitle">{p.title}</div><a className="muted small" href={p.url} target="_blank" rel="noopener noreferrer">#{p.number} · {p.headRefName}</a></div>
                ))}</div>}
                {github && (github.runs || []).length > 0 && <div className="listItem"><div className="statLabel">Recent CI</div>{github.runs!.slice(0,8).map((r, i)=>(
                  <div key={i} className="listTop" style={{marginTop:8}}><div className="listTitle">{r.name}</div><span className={pillClass(r.conclusion === "success" ? "completed" : r.conclusion === "failure" ? "failed" : "warn")}>{r.conclusion || r.status || "—"}</span></div>
                ))}</div>}
                {github && github.pages?.url && <div className="listItem"><div className="statLabel">GitHub Pages</div><a className="mono" href={github.pages.url} target="_blank" rel="noopener noreferrer">{github.pages.url}</a></div>}
              </div>
              <div className="statLabel" style={{margin: "14px 0 8px"}}>Project tasks</div>
              <div className="list">
                {(detail.tasks || []).length === 0 && <div className="muted">No tasks for this project yet.</div>}
                {(detail.tasks || []).slice(0,10).map((t: Task)=>(<div className="listItem" key={t.id}><div className="listTop"><div className="listTitle">{t.title || t.goal}</div><span className={pillClass(t.status)}>{t.status}</span></div><div className="listMeta hoverOnly">{t.agent || "agent"} · {fmtTime(t.updated_at || t.created_at)}</div></div>))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});


const AgentsPage = memo(function AgentsPage({tasks, projects, selectedTaskId, setSelectedTaskId, taskDetail, taskTree, refresh, reloadDetail}: any) {
  const [events, setEvents] = useState<any[]>([]);
  const [cancelBusy, setCancelBusy] = useState(false);
  const [cancelMsg, setCancelMsg] = useState<{kind:"ok"|"error"; text:string} | null>(null);
  const [retryBusy, setRetryBusy] = useState(false);
  const [retryMsg, setRetryMsg] = useState<{kind:"ok"|"error"; text:string} | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [dismissBusy, setDismissBusy] = useState("");
  useEffect(() => { setCancelMsg(null); setRetryMsg(null); }, [selectedTaskId, taskDetail?.status]);
  useEffect(() => {
    if (!selectedTaskId) { setEvents([]); return; }
    let cancelled = false;
    const load = async () => {
      try {
        const r = await getJson<{items: any[]}>(`/api/tasks/${selectedTaskId}/events?limit=300`);
        if (!cancelled) setEvents(r.items || []);
      } catch { /* ignore */ }
    };
    load();
    // Reduced polling interval for task events
    const id = setInterval(load, 10_000);
    return () => { cancelled = true; clearInterval(id); };
  }, [selectedTaskId]);
  const progress = useMemo(() => events.filter(e => e.type === "task.progress").map(e => { try { return { ts: e.created_at, ...JSON.parse(e.data || "{}") }; } catch { return { ts: e.created_at, kind: "event" }; } }), [events]);
  const isActive = taskDetail && (taskDetail.status === "running" || taskDetail.status === "queued");
  const canCancel = taskDetail && (taskDetail.status === "queued" || taskDetail.status === "running");

  async function cancelSelected() {
    if (!taskDetail?.id) return;
    setCancelBusy(true); setCancelMsg(null);
    try { await postJson(`/api/tasks/${taskDetail.id}/cancel`, {}); setCancelMsg({ kind: "ok", text: "Cancel requested." }); await refresh(); reloadDetail?.(); }
    catch (err) { setCancelMsg({ kind: "error", text: `Cancel failed: ${String(err)}` }); }
    finally { setCancelBusy(false); }
  }

  async function retrySelected() {
    if (!taskDetail?.id) return;
    setRetryBusy(true); setRetryMsg(null);
    try { await postJson(`/api/tasks/${taskDetail.id}/retry`, {}); setRetryMsg({ kind: "ok", text: "Task re-queued for retry." }); await refresh(); reloadDetail?.(); }
    catch (err) { setRetryMsg({ kind: "error", text: `Retry failed: ${String(err)}` }); }
    finally { setRetryBusy(false); }
  }

  async function dismissTask(id: string) {
    setDismissBusy(id);
    try { await postJson(`/api/tasks/${id}/dismiss`, {}); if (selectedTaskId === id) setSelectedTaskId(""); await refresh(); } catch { /* ignore */ }
    finally { setDismissBusy(""); }
  }

  const [followup, setFollowup] = useState("");
  const [followupBusy, setFollowupBusy] = useState(false);
  const [followupMsg, setFollowupMsg] = useState<{kind:"ok"|"error"; text:string} | null>(null);
  useEffect(() => { setFollowup(""); setFollowupMsg(null); }, [selectedTaskId]);
  async function sendFollowup(e: React.FormEvent) {
    e.preventDefault();
    if (!taskDetail?.id || !followup.trim()) return;
    setFollowupBusy(true); setFollowupMsg(null);
    try { await postJson(`/api/tasks/${taskDetail.id}/followup`, { prompt: followup.trim() }); setFollowupMsg({ kind: "ok", text: "Follow-up queued." }); setFollowup(""); await refresh(); reloadDetail?.(); }
    catch (err) { setFollowupMsg({ kind: "error", text: String(err) }); }
    finally { setFollowupBusy(false); }
  }

  const now = Date.now();
  const RECENT_MS = 6 * 60 * 60 * 1000;
  const isDismissed = (t: Task) => parsePolicy(t.policy).dismissed === true;
  const isRecentOrActive = (t: Task) => t.status === "running" || t.status === "queued" || ((t.updated_at || t.created_at || 0) > now - RECENT_MS);
  // Show all non-followup tasks for the main grid; follow-ups are shown separately
  const visible = useMemo(() => {
    return (tasks as Task[]).filter(t => !isFollowupTask(t) && (showAll || (!isDismissed(t) && isRecentOrActive(t))));
  }, [tasks, showAll]);
  // Group by work stream: root task + subagents (not follow-ups)
  const roots = useMemo(() => {
    return visible.filter((t:Task) => !t.parent_task_id || !visible.some((x:Task)=>x.id===t.parent_task_id));
  }, [visible]);
  const byProject = useMemo(() => {
    const map = new Map<string, Task[]>();
    for (const t of roots) {
      const key = t.project_id || "__general__";
      const arr = map.get(key) || [];
      arr.push(t);
      map.set(key, arr);
    }
    return map;
  }, [roots]);
  const projectName = (id: string) => id === "__general__" ? "General (no project)" : ((projects || []).find((p:Project)=>p.id===id)?.name || "Project");
  const groups = useMemo(() => {
    return Array.from(byProject.entries()).sort((a,b) => (a[0] === "__general__" ? 1 : b[0] === "__general__" ? -1 : projectName(a[0]).localeCompare(projectName(b[0]))));
  }, [byProject]);

  // high-level "what it's doing" = latest text/reasoning progress, else result
  const latestText = useMemo(() => [...progress].reverse().find((p:any) => (p.kind === "text" || p.kind === "reasoning") && p.text)?.text, [progress]);
  const workingOn = useMemo(() => latestText ? String(latestText).slice(0, 4000) : (taskDetail?.result ? renderResult(taskDetail.result) : ""), [latestText, taskDetail?.result]);

  function AgentCard({t, depth}:{t:Task; depth:number}) {
    const kids = (tasks as Task[]).filter(x => x.parent_task_id === t.id && x.id !== t.id && !isFollowupTask(x) && (showAll || (!isDismissed(x) && (isRecentOrActive(x) || t.status === "running" || t.status === "queued"))));
    const followups = (tasks as Task[]).filter(x => x.parent_task_id === t.id && isFollowupTask(x));
    const active = t.status === "running" || t.status === "queued";
    const hasActiveDescendant = kids.some(k => k.status === "running" || k.status === "queued");
    return (
      <div className={`agentCard ${active || hasActiveDescendant ? "agentActive" : ""}`} style={{marginLeft: depth ? 14 : 0}}>
        <button type="button" className="agentCardMain" onClick={()=>t.id && setSelectedTaskId(t.id)} aria-pressed={selectedTaskId===t.id} style={{borderColor: selectedTaskId===t.id ? "#4b6ab0" : undefined}}>
          <div className="listTop">
            <div className="listTitle">{t.title || t.goal || "Untitled"}</div>
            <div className="split"><span className="pill">{t.agent || "agent"}</span><span className={pillClass(t.status)}>{t.status || "unknown"}</span></div>
          </div>
          <div className="listMeta">
            {fmtTime(t.updated_at || t.created_at)}
            {active ? ` · ${fmtDuration(Date.now() - (t.started_at || t.created_at || Date.now()))}` : ""}
            {followups.length ? ` · ${followups.length} follow-up${followups.length>1?"s":""}` : ""}
            {kids.length ? ` · ${kids.length} subagent${kids.length>1?"s":""}` : ""}
          </div>
          <div className="listMeta hoverOnly mono">{shortId(t.id)}</div>
        </button>
        {kids.length > 0 && <div className="agentPod">{kids.map(k => <AgentCard key={k.id} t={k} depth={depth+1} />)}</div>}
      </div>
    );
  }

  return (
    <div className="grid two">
      <div className="card" style={{minHeight:0, display:"flex", flexDirection:"column"}}>
        <div className="cardHeader">
          <div><h2 className="cardTitle">Agents</h2><p className="cardSub">Active work streams grouped by project. Subagents nest under their parent; follow-ups appear separately.</p></div>
          <label className="muted small" style={{display:"flex", alignItems:"center", gap:8}}><input type="checkbox" checked={showAll} onChange={e=>setShowAll(e.target.checked)} style={{width:"auto"}} />Show all</label>
        </div>
        <div style={{overflow:"auto", minHeight:0, display:"flex", flexDirection:"column", gap:16}}>
          {groups.length === 0 && <div className="empty">No {showAll ? "" : "active or recent "}agents.</div>}
          {groups.map(([pid, items]) => (
            <div key={pid} className="projectGroup">
              <div className="projectGroupHeader"><span className="projectGroupName">{projectName(pid)}</span><span className="muted small">{items.length} work stream{items.length===1?"":"s"}</span></div>
              <div className="agentGrid">{items.map(t => <AgentCard key={t.id} t={t} depth={0} />)}</div>
            </div>
          ))}
        </div>
      </div>
      <div className="card" style={{display:"flex", flexDirection:"column", minHeight:0}}>
        <div className="cardHeader">
          <div><h2 className="cardTitle">Agent detail</h2><p className="cardSub">What the selected agent is working on.</p></div>
          {taskDetail && !isActive && <button type="button" className="btn ghost" onClick={()=>taskDetail.id && dismissTask(taskDetail.id)} disabled={dismissBusy===taskDetail.id}>{dismissBusy===taskDetail.id?"Dismissing…":"Dismiss"}</button>}
        </div>
        {!taskDetail && <div className="empty">Select an agent to inspect.</div>}
        {taskDetail && (
          <div className="list" style={{flex:1, minHeight:0, overflow:"auto"}}>
            <div className="listItem">
              <div className="listTop">
                <div className="listTitle">{taskDetail.title || taskDetail.goal}</div>
                <div className="split">
                  <span className="pill">{taskDetail.agent || "agent"}</span>
                  <span className={pillClass(taskDetail.status)}>{taskDetail.status}</span>
                  {canCancel && <button type="button" className="btn ghost" onClick={cancelSelected} disabled={cancelBusy}>{cancelBusy ? "Cancelling..." : "Cancel"}</button>}
                  {(taskDetail.status === "failed" || taskDetail.status === "cancelled" || taskDetail.status === "interrupted") && <button type="button" className="btn ghost" onClick={retrySelected} disabled={retryBusy}>{retryBusy ? "Retrying..." : "Retry"}</button>}
                </div>
              </div>
              <div className="listMeta">Created: {fmtTime(taskDetail.created_at)} · Updated: {fmtTime(taskDetail.updated_at)}{isActive ? ` · Elapsed ${fmtDuration(Date.now() - (taskDetail.started_at || taskDetail.created_at || Date.now()))}` : ""}</div>
              <div className="listMeta mono hoverOnly">ID: {taskDetail.id}</div>
              {cancelMsg && <div className={`msg ${cancelMsg.kind}`}>{cancelMsg.text}</div>}
              {retryMsg && <div className={`msg ${retryMsg.kind}`}>{retryMsg.text}</div>}
            </div>

            <div>
              <div className="statLabel" style={{marginBottom:8}}>Working on {isActive && <span className="pill running" style={{marginLeft:8}}>live</span>}</div>
              <div className="listItem mdWrap"><Markdown text={workingOn || (isActive ? "Waiting for the agent to report progress…" : "No result yet.")} /></div>
            </div>

            <div>
              <div className="statLabel" style={{marginBottom:8}}>Subagents</div>
              <div className="list">
                {taskTree.length <= 1 && <div className="muted">No subagents.</div>}
                {taskTree.filter((t:Task)=>t.id !== taskDetail.id && !isFollowupTask(t)).map((t:Task)=>(
                  <button type="button" className="listItem" key={t.id} onClick={()=>setSelectedTaskId(t.id)} style={{cursor:"pointer", textAlign:"left", width:"100%", borderColor: selectedTaskId===t.id ? "#4b6ab0" : undefined}}>
                    <div className="listTop"><div className="listTitle">{t.title || t.goal}</div><div className="split"><span className="pill">{t.agent || "agent"}</span><span className={pillClass(t.status)}>{t.status}</span></div></div>
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div className="statLabel" style={{marginBottom:8}}>Follow-ups</div>
              <div className="list">
                {taskTree.filter((t:Task)=>isFollowupTask(t)).length === 0 && <div className="muted">No follow-ups.</div>}
                {taskTree.filter((t:Task)=>isFollowupTask(t)).map((t:Task)=>(
                  <button type="button" className="listItem" key={t.id} onClick={()=>setSelectedTaskId(t.id)} style={{cursor:"pointer", textAlign:"left", width:"100%", borderColor: selectedTaskId===t.id ? "#4b6ab0" : undefined}}>
                    <div className="listTop"><div className="listTitle">↩ {t.title || t.goal}</div><div className="split"><span className="pill followup">follow-up</span><span className="pill">{t.agent || "agent"}</span><span className={pillClass(t.status)}>{t.status}</span></div></div>
                  </button>
                ))}
              </div>
            </div>

            <div className="listItem">
              <div className="statLabel" style={{marginBottom:8}}>Follow up</div>
              <form onSubmit={sendFollowup} className="formGrid">
                <div className="full"><textarea value={followup} onChange={e=>setFollowup(e.target.value)} placeholder="Send a follow-up message to this agent…" style={{minHeight:80}} /></div>
                <div className="full" style={{display:"flex", gap:8, alignItems:"center"}}>
                  <button className="btn primary" type="submit" disabled={followupBusy || !followup.trim()}>{followupBusy ? "Sending…" : "Send follow-up"}</button>
                  {followupMsg && <span className={`msg ${followupMsg.kind}`}>{followupMsg.text}</span>}
                </div>
              </form>
            </div>
          </div>
        )}
      </div>
    </div>
  );
});

function Markdown({ text }: { text: string }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const html = useMemo(() => {
    try { return marked.parse(text || "", { async: false }) as string; } catch { return text || ""; }
  }, [text]);

  // Open external links (e.g. PR URLs) in a new tab/system browser so the
  // Quarterdeck dashboard is never navigated away from.
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    for (const a of Array.from(node.querySelectorAll<HTMLAnchorElement>("a[href]"))) {
      if (/^https?:\/\//i.test(a.getAttribute("href") ?? "")) {
        a.target = "_blank";
        a.rel = "noopener noreferrer";
      }
    }
  }, [html]);

  return <div className="md" ref={ref} dangerouslySetInnerHTML={{ __html: html }} />;
}

let gradientSeq = 0;

function LineChart({points, valueKey, label}: {points: DayPoint[]; valueKey: keyof DayPoint; label: string}) {
  const gradIdRef = useRef<string>("");
  if (!gradIdRef.current) gradIdRef.current = `grad-${++gradientSeq}`;
  const gradId = gradIdRef.current;
  if (points.length === 0) return <div className="empty">No data yet.</div>;
  const w = 520, h = 140, pad = 16;
  const vals = points.map(p => Number(p[valueKey] || 0));
  const max = Math.max(1, ...vals);
  const step = points.length > 1 ? (w - pad*2) / (points.length - 1) : 0;
  const coords = vals.map((v, i) => [pad + i*step, h - pad - (v/max)*(h - pad*2)] as const);
  const path = coords.map(([x,y], i) => `${i===0?"M":"L"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const area = `${path} L${(pad + (points.length-1)*step).toFixed(1)},${h-pad} L${pad},${h-pad} Z`;
  return (
    <div>
      <div className="statLabel" style={{marginBottom:6}}>{label} <span className="muted">(max {fmtNum(max)})</span></div>
      <svg viewBox={`0 0 ${w} ${h}`} width="100%" height="160" preserveAspectRatio="none">
        <defs><linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#6ea8ff" stopOpacity="0.45"/><stop offset="100%" stopColor="#6ea8ff" stopOpacity="0.02"/></linearGradient></defs>
        <path d={area} fill={`url(#${gradId})`} />
        <path d={path} fill="none" stroke="#6ea8ff" strokeWidth="2" />
        {coords.map(([x,y], i) => <circle key={i} cx={x} cy={y} r="2.5" fill="#9cc4ff" />)}
      </svg>
      <div className="split" style={{justifyContent:"space-between", marginTop:4}}>
        <span className="muted small">{points[0]?.day}</span><span className="muted small">{points[points.length-1]?.day}</span>
      </div>
    </div>
  );
}

const MetricsPage = memo(function MetricsPage({usage, metrics, timeseries}: any) {
  const overview = metrics?.overview || {};
  const byCategory = (metrics?.byCategory || []) as any[];
  const byTier = (metrics?.byTier || []) as any[];
  const byModel = (metrics?.byModel || []) as any[];
  const byProject = (metrics?.byProject || []) as any[];
  const byProvider = (metrics?.byProvider || []) as any[];
  const failuresByKind = (metrics?.failuresByKind || []) as any[];
  const recent = (metrics?.recentDecisions || []) as Decision[];
  const recentCalls = (metrics?.recentCalls || []) as any[];
  const hourly = (metrics?.hourly || []) as any[];
  const latency = metrics?.latency || {};
  const maxCat = Math.max(1, ...byCategory.map((t:any)=>Number(t.calls||0)));
  const maxHour = Math.max(1, ...hourly.map((h:any)=>Number(h.calls||0)));
  const maxProject = Math.max(1, ...byProject.map((p:any)=>Number(p.calls||0)));
  const maxProvider = Math.max(1, ...byProvider.map((p:any)=>Number(p.calls||0)));
  const catColor = (c: string) => c === "local" || c === "free" ? "green" : c === "paid" ? "amber" : "";
  const totalCalls = Number(overview.totalCalls ?? usage?.calls ?? 0);
  return (
    <div className="grid" style={{gap:16}}>
      <div className="grid cards">
        <div className="card"><div className="statLabel">Total calls</div><div className="statValue">{fmtNum(totalCalls)}</div><div className="statMeta">Failures: {fmtNum(overview.failures ?? usage?.failures)} ({totalCalls > 0 ? Math.round((Number(overview.failures ?? usage?.failures ?? 0)/totalCalls)*100) : 0}%)</div></div>
        <div className="card"><div className="statLabel">Tokens in / out</div><div className="statValue">{fmtNum((usage?.inputTokens||0) + (usage?.outputTokens||0))}</div><div className="statMeta">{fmtNum(usage?.inputTokens)} in � {fmtNum(usage?.outputTokens)} out</div></div>
        <div className="card"><div className="statLabel">Cache hit rate</div><div className="statValue">{Math.round((overview.cacheHitRate ?? 0)*100)}%</div><div className="statMeta">Cache read: {fmtNum(overview.cacheReadTokens ?? usage?.cacheReadTokens)} tok</div></div>
        <div className="card"><div className="statLabel">Success rate</div><div className="statValue">{Math.round((overview.successRate ?? 0)*100)}%</div><div className="statMeta">Estimated cost: {fmtMoney(overview.estimatedCost ?? usage?.estimatedCost)}</div></div>
        <div className="card"><div className="statLabel">Estimated cost</div><div className="statValue">{fmtMoney(overview.estimatedCost ?? usage?.estimatedCost)}</div><div className="statMeta">Reported: {fmtMoney(overview.reportedCost ?? usage?.reportedCost)}</div></div>
        <div className="card"><div className="statLabel">Latency</div><div className="statValue">{fmtDuration(latency.avg)}</div><div className="statMeta">p50 {fmtDuration(latency.p50)} � p95 {fmtDuration(latency.p95)}</div></div>
      </div>

      <div className="card">
        <div className="cardHeader"><div><h2 className="cardTitle">7-day usage</h2><p className="cardSub">Calls, tokens, and cost over time.</p></div><div className="meta">Latency avg {fmtDuration(latency.avg)} � p50 {fmtDuration(latency.p50)} � p95 {fmtDuration(latency.p95)}</div></div>
        <div className="grid twoEven">
          <LineChart points={timeseries} valueKey="calls" label="Calls per day" />
          <LineChart points={timeseries} valueKey="tokens" label="Tokens per day" />
        </div>
        <div style={{marginTop:12}}>
          <LineChart points={timeseries} valueKey="cost" label="Estimated cost per day" />
        </div>
      </div>

      <div className="grid twoEven">
        <div className="card">
          <div className="cardHeader"><div><h2 className="cardTitle">Calls by category</h2><p className="cardSub">Paid vs free vs subscription vs local.</p></div></div>
          <div className="barChart">
            {byCategory.length === 0 && <div className="empty">No routing data yet.</div>}
            {byCategory.map((t:any)=>(<div className="barRow" key={String(t.category)}><div className="barLabel"><span className={pillClass(t.category)}>{t.category || "unknown"}</span></div><div className="barTrack"><div className={`barFill ${catColor(t.category)}`} style={{width:`${(Number(t.calls||0)/maxCat)*100}%`}}></div></div><div className="barValue">{fmtNum(t.calls)} ({Math.round(Number(t.share||0)*100)}%)</div></div>))}
          </div>
          {byCategory.length > 0 && (
            <div className="listMeta" style={{marginTop:8}}>
              {byCategory.map((c:any)=>`${c.category}: ${fmtMoney(c.estimatedCost)}`).join(" � ")}
            </div>
          )}
        </div>
        <div className="card">
          <div className="cardHeader"><div><h2 className="cardTitle">Activity (24h)</h2><p className="cardSub">Calls per hour.</p></div></div>
          <div className="barChart">
            {hourly.length === 0 && <div className="empty">No recent activity.</div>}
            {hourly.slice(-12).map((h:any)=>(<div className="barRow" key={String(h.hour)}><div className="barLabel mono">{String(h.hour).slice(11,16)}</div><div className="barTrack"><div className="barFill" style={{width:`${(Number(h.calls||0)/maxHour)*100}%`}}></div></div><div className="barValue">{fmtNum(h.calls)}</div></div>))}
          </div>
        </div>
      </div>

      <div className="grid twoEven">
        <div className="card">
          <div className="cardHeader"><div><h2 className="cardTitle">Calls by tier (detail)</h2><p className="cardSub">Raw tier labels as recorded.</p></div></div>
          <div className="barChart">
            {byTier.length === 0 && <div className="empty">No routing data yet.</div>}
            {byTier.map((t:any)=>(<div className="barRow" key={String(t.tier)}><div className="barLabel"><span className={pillClass(t.tier)}>{t.tier || "unknown"}</span></div><div className="barTrack"><div className="barFill" style={{width:`${(Number(t.calls||0)/Math.max(1,...byTier.map((x:any)=>Number(x.calls||0))))*100}%`}}></div></div><div className="barValue">{fmtNum(t.calls)}</div></div>))}
          </div>
        </div>
        <div className="card">
          <div className="cardHeader"><div><h2 className="cardTitle">By provider</h2><p className="cardSub">Volume and spend per provider.</p></div></div>
          <div className="barChart">
            {byProvider.length === 0 && <div className="empty">No provider data.</div>}
            {byProvider.map((p:any, i:number)=>(<div className="barRow" key={i}><div className="barLabel">{p.provider || "unknown"}</div><div className="barTrack"><div className="barFill green" style={{width:`${(Number(p.calls||0)/maxProvider)*100}%`}}></div></div><div className="barValue">{fmtNum(p.calls)} � {fmtMoney(p.estimatedCost)}</div></div>))}
          </div>
        </div>
      </div>

      <div className="grid twoEven">
        <div className="card">
          <div className="cardHeader"><div><h2 className="cardTitle">Model performance</h2><p className="cardSub">Success, latency, and volume.</p></div></div>
          <div className="tableWrap"><table><thead><tr><th>Model</th><th>Tier</th><th>Calls</th><th>Success</th><th>Avg latency</th><th>Tokens</th><th>Cost</th></tr></thead><tbody>
            {byModel.length===0 && <tr><td colSpan={7} className="muted">No model data.</td></tr>}
            {byModel.map((m:any, i:number)=>(<tr key={i}><td className="mono">{m.provider_id}/{m.model_id}</td><td><span className={pillClass(m.tier)}>{m.tier}</span></td><td>{fmtNum(m.calls)}</td><td>{fmtNum(m.successes)}/{fmtNum(m.calls)} ({m.calls?Math.round((Number(m.successes||0)/Number(m.calls))*100):0}%)</td><td>{fmtDuration(m.avgLatencyMs)}</td><td>{fmtNum(m.totalTokens)}</td><td>{fmtMoney(m.estimatedCost)}</td></tr>))}
          </tbody></table></div>
        </div>
        <div className="card">
          <div className="cardHeader"><div><h2 className="cardTitle">By project</h2><p className="cardSub">Spend and volume per project.</p></div></div>
          <div className="barChart">
            {byProject.length === 0 && <div className="empty">No project usage data.</div>}
            {byProject.map((p:any, i:number)=>(<div className="barRow" key={i}><div className="barLabel">{p.project || "unassigned"}</div><div className="barTrack"><div className="barFill green" style={{width:`${(Number(p.calls||0)/maxProject)*100}%`}}></div></div><div className="barValue">{fmtNum(p.calls)} � {fmtMoney(p.estimatedCost)}</div></div>))}
          </div>
        </div>
      </div>

      <div className="grid twoEven">
        <div className="card">
          <div className="cardHeader"><div><h2 className="cardTitle">Recent routing decisions</h2><p className="cardSub">Why Quarterdeck chose a model.</p></div></div>
          <div className="list">
            {recent.length===0 && <div className="empty">No decisions yet.</div>}
            {recent.slice(0,12).map((d:Decision)=>(<div className="listItem" key={d.id}><div className="listTop"><div className="listTitle mono">{d.chosen_provider}/{d.chosen_model}</div><span className={pillClass(d.chosen_tier)}>{d.chosen_tier}</span></div><div className="listMeta">{d.reason || "-"} � {d.request_kind || "request"} � {fmtNum(d.estimated_input_tokens)} tok � {fmtTime(d.created_at)}</div></div>))}
          </div>
        </div>
        <div className="card">
          <div className="cardHeader"><div><h2 className="cardTitle">Failures by kind</h2><p className="cardSub">What is going wrong.</p></div></div>
          <div className="barChart">
            {failuresByKind.length === 0 && <div className="empty">No failures recorded.</div>}
            {failuresByKind.map((f:any, i:number)=>(<div className="barRow" key={i}><div className="barLabel">{f.kind}</div><div className="barTrack"><div className="barFill amber" style={{width:`${(Number(f.count||0)/Math.max(1,...failuresByKind.map((x:any)=>Number(x.count||0))))*100}%`}}></div></div><div className="barValue">{fmtNum(f.count)}</div></div>))}
          </div>
        </div>
      </div>

      <div className="card">
        <div className="cardHeader"><div><h2 className="cardTitle">Recent calls</h2><p className="cardSub">Latest model calls recorded.</p></div></div>
        <div className="tableWrap"><table><thead><tr><th>Time</th><th>Provider/Model</th><th>Tier</th><th>Status</th><th>Tokens</th><th>Cost</th><th>Latency</th></tr></thead><tbody>
          {recentCalls.length===0 && <tr><td colSpan={7} className="muted">No calls recorded.</td></tr>}
          {recentCalls.slice(0,20).map((c:any, i:number)=>(<tr key={i}><td className="mono small">{fmtTime(c.started_at)}</td><td className="mono">{c.provider_id}/{c.model_id}</td><td><span className={pillClass(c.tier)}>{c.tier}</span></td><td><span className={pillClass(c.status === "ok" ? "completed" : "failed")}>{c.status}</span></td><td>{fmtNum((c.input_tokens||0)+(c.output_tokens||0))}</td><td>{fmtMoney(c.estimated_cost)}</td><td>{fmtDuration(c.latency_ms)}</td></tr>))}
        </tbody></table></div>
      </div>
    </div>
  );
});

const AlertsPage = memo(function AlertsPage({alerts, refresh}: {alerts: AlertRow[]; refresh: ()=>Promise<void>}) {
  const [busyId, setBusyId] = useState<string>("");
  const [msg, setMsg] = useState<{kind:"ok"|"error"; text:string}|null>(null);
  const items = (alerts || []).filter((a:AlertRow)=>!a.dismissed_at);
  async function dismiss(a: AlertRow) {
    if (!a.id) return;
    setBusyId(a.id); setMsg(null);
    try { await postJson(`/api/alerts/${a.id}/dismiss`, {}); await refresh(); } catch (err) { setMsg({kind:"error", text:String(err)}); } finally { setBusyId(""); }
  }
  return (
    <div className="card">
      <div className="cardHeader"><div><h2 className="cardTitle">Alerts</h2><p className="cardSub">Limits, failures, and important events.</p></div></div>
      {msg && <div className={`msg ${msg.kind}`}>{msg.text}</div>}
      <div className="list">
        {items.length===0 && <div className="empty">No active alerts.</div>}
        {items.map((a:AlertRow)=>(
          <div className="listItem" key={a.id}>
            <div className="listTop">
              <div className="listTitle">{a.title || a.type || "Alert"}</div>
              <div className="split">
                <span className={pillClass(a.severity === "critical" ? "failed" : a.severity === "warning" ? "warn" : "ok")}>{a.severity || "info"}</span>
                <button type="button" className="btn ghost" onClick={()=>dismiss(a)} disabled={busyId === a.id}>{busyId === a.id ? "Dismissing…" : "Dismiss"}</button>
              </div>
            </div>
            <div className="listMeta">{a.message || "—"}</div>
            <div className="listMeta">{fmtTime(a.created_at)}</div>
          </div>
        ))}
      </div>
    </div>
  );
});

const SettingsPage = memo(function SettingsPage({health, healthErr}: any) {
  const [settings, setSettings] = useState<Settings>({});
  const [msg, setMsg] = useState<{kind:"ok"|"error"; text:string}|null>(null);
  const [update, setUpdate] = useState<UpdateInfo | null>(null);
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<any>(null);
  const [updateMsg, setUpdateMsg] = useState<{kind:"ok"|"error"; text:string}|null>(null);
  const desktopUpdater = (typeof window !== "undefined" && (window as any).quarterdeck?.updater) || null;

  useEffect(() => { (async () => { try { const r = await getJson<{settings: Settings}>("/api/settings"); setSettings(r.settings || {}); } catch {} })(); }, []);
  async function loadUpdate() { setChecking(true); try { const u = await getJson<UpdateInfo>("/api/update/check"); setUpdate(u); } catch (e) { setUpdate({ error: String(e) }); } finally { setChecking(false); } }
  useEffect(() => { loadUpdate(); }, []);
  useEffect(() => {
    if (!desktopUpdater?.onProgress) return;
    const off = desktopUpdater.onProgress((progress: any) => {
      setUpdateProgress(progress);
      if (progress?.stage === "installing") setUpdateMsg({ kind: "ok", text: "Installing update — Quarterdeck will restart automatically." });
    });
    return () => { if (typeof off === "function") off(); };
  }, [desktopUpdater]);
  async function save(e: React.FormEvent) { e.preventDefault(); setSaving(true); setMsg(null); try { const r = await putJson<{settings: Settings}>("/api/settings", settings); setSettings(r.settings || settings); setMsg({kind:"ok", text:"Settings saved"}); } catch (err) { setMsg({kind:"error", text:String(err)}); } finally { setSaving(false); } }
  async function installUpdate() {
    setUpdateMsg(null);
    if (!desktopUpdater?.install) { window.open(downloadUrl, "_blank"); return; }
    setInstalling(true); setUpdateProgress(null);
    try {
      const r = await desktopUpdater.install();
      if (!r?.ok) setUpdateMsg({ kind: "error", text: `Update failed: ${r?.error || "unknown error"}` });
      else setUpdateMsg({ kind: "ok", text: `Downloading Quarterdeck ${r.version || ""}...` });
    } catch (err) { setUpdateMsg({ kind: "error", text: String(err) }); } finally { setInstalling(false); }
  }

  const downloadUrl = update?.assets?.[0]?.url || update?.url;
  const progressPercent = updateProgress?.stage === "download" ? updateProgress?.percent : undefined;
  const updateBusy = installing || updateProgress?.stage === "download" || updateProgress?.stage === "installing";
  const installLabel = updateProgress?.stage === "installing"
    ? "Installing update..."
    : progressPercent !== undefined
      ? `Downloading update... ${progressPercent}%`
      : installing
        ? "Starting update..."
        : desktopUpdater?.install
          ? "Install update"
          : `Download installer${update?.assets?.[0]?.name ? ` (${update.assets[0].name})` : ""}`;
  return (
    <div className="grid" style={{gap:16}}>
      <div className="grid twoEven">
        <div className="card">
          <div className="cardHeader"><div><h2 className="cardTitle">Routing</h2><p className="cardSub">Applies to Quarterdeck routing. Restart/plugin reload may be needed for some values.</p></div></div>
          <form onSubmit={save} className="formGrid">
            <div><label>Allow paid models</label><select value={settings.allowPaid ? "true" : "false"} onChange={e=>setSettings({...settings, allowPaid: e.target.value==="true"})}><option value="true">Yes (paid after free/subscription)</option><option value="false">No</option></select></div>
            <div><label>Output reserve (tokens)</label><input type="number" value={settings.outputReserve ?? 4096} onChange={e=>setSettings({...settings, outputReserve: Number(e.target.value)})} /></div><div><label>Task timeout (minutes)</label><input type="number" min="5" max="240" value={settings.taskTimeoutMs ? Math.round(settings.taskTimeoutMs / 60000) : 30} onChange={e=>setSettings({...settings, taskTimeoutMs: Math.max(300000, Math.min(14400000), Number(e.target.value) * 60000)})} /><div className="muted small" style={{marginTop:4}}>5–240 minutes (default: 30). Environment variable QUARTERDECK_TASK_TIMEOUT_MS overrides this setting.</div></div>
            <div><label>Manual model pin (optional)</label><input value={settings.manualModel || ""} onChange={e=>setSettings({...settings, manualModel: e.target.value})} placeholder="provider/model" /></div>
            <div><label>Retention days</label><input type="number" value={settings.retentionDays ?? 90} onChange={e=>setSettings({...settings, retentionDays: Number(e.target.value)})} /></div>
            <div><label>Alert warn / critical</label><div className="split"><input type="number" step="0.01" value={settings.warnThreshold ?? 0.8} onChange={e=>setSettings({...settings, warnThreshold: Number(e.target.value)})} /><input type="number" step="0.01" value={settings.criticalThreshold ?? 0.95} onChange={e=>setSettings({...settings, criticalThreshold: Number(e.target.value)})} /></div></div>
            <div><label>Log level</label><select value={settings.logLevel || "info"} onChange={e=>setSettings({...settings, logLevel: e.target.value})}><option value="debug">debug</option><option value="info">info</option><option value="warn">warn</option><option value="error">error</option></select></div>
            <div><label>Log retention days</label><input type="number" value={settings.logRetentionDays ?? 30} onChange={e=>setSettings({...settings, logRetentionDays: Number(e.target.value)})} /></div>
            <div className="full"><label>Bugfix repository path (optional)</label><input value={settings.bugfixRepoPath || ""} onChange={e=>setSettings({...settings, bugfixRepoPath: e.target.value})} placeholder="defaults to the quarterdeck checkout" /></div>
            <div className="full" style={{display:"flex", gap:10, alignItems:"center"}}><button className="btn primary" type="submit" disabled={saving}>{saving ? "Saving..." : "Save settings"}</button>{msg && <span className={`msg ${msg.kind}`} style={{margin:0}}>{msg.text}</span>}</div>
          </form>
        </div>

        <div className="grid" style={{gap:16, alignContent:"start"}}>
          <div className="card">
            <div className="cardHeader"><div><h2 className="cardTitle">Updates</h2><p className="cardSub">Check GitHub releases and install new versions in place from the desktop app.</p></div><button className="btn ghost" onClick={loadUpdate} disabled={checking || updateBusy}>{checking ? "Checking..." : "Check again"}</button></div>
            {update?.error && <div className="msg error">{update.error}</div>}
            {update && !update.error && (
              <div className="list">
                <div className="listItem"><div className="statLabel">Installed</div><div className="listMeta">{update.currentVersion}</div></div>
                <div className="listItem"><div className="statLabel">Latest</div><div className="listMeta">{update.latestVersion || "unknown"}</div><div style={{marginTop:8}}>{update.updateAvailable ? <span className="pill warn">Update available</span> : <span className="pill ok">Up to date</span>}</div></div>
                {update.updateAvailable && (downloadUrl || desktopUpdater?.install) && <button className="btn primary" onClick={installUpdate} disabled={updateBusy}>{installLabel}</button>}
                {updateMsg && <div className={`msg ${updateMsg.kind}`}>{updateMsg.text}</div>}
                {!desktopUpdater?.install && update.updateAvailable && <div className="listMeta">In-app install is available in the packaged desktop app. This browser view opens the installer download instead.</div>}
              </div>
            )}
          </div>
          <div className="card">
            <div className="cardHeader"><div><h2 className="cardTitle">Runtime</h2><p className="cardSub">Local daemon status.</p></div></div>
            {healthErr && <div className="msg error">{healthErr}</div>}
            <div className="list">
              <div className="listItem"><div className="statLabel">Status</div><div style={{marginTop:8}}><span className={pillClass(health?.status === "ok" ? "completed" : "failed")}>{health?.status || "offline"}</span></div></div>
              <div className="listItem"><div className="statLabel">Version / PID</div><div className="listMeta">{health?.version || "—"} · {health?.pid || "—"}</div></div>
              <div className="listItem"><div className="statLabel">Data home</div><div className="listMeta mono">{health?.home || "—"}</div></div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
});

