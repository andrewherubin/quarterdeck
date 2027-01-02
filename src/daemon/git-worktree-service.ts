import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import type { DatabaseSync } from "node:sqlite";
import { createLogger } from "../core/logger.js";

const log = createLogger({ scope: "git-worktree" });

// Simple in-memory cache for worktree listings to avoid redundant git calls
// within the same operation. Cache expires after 5 seconds.
const worktreeCache = new Map<string, { entries: WorktreeEntry[]; timestamp: number }>();
const CACHE_TTL_MS = 5000;

function getCachedWorktrees(projectPath: string): WorktreeEntry[] | null {
  const cached = worktreeCache.get(projectPath);
  if (cached && Date.now() - cached.timestamp < CACHE_TTL_MS) {
    return cached.entries;
  }
  return null;
}

function setCachedWorktrees(projectPath: string, entries: WorktreeEntry[]): void {
  worktreeCache.set(projectPath, { entries, timestamp: Date.now() });
}

export function invalidateWorktreeCache(projectPath?: string): void {
  if (projectPath) {
    worktreeCache.delete(projectPath);
  } else {
    worktreeCache.clear();
  }
}

export interface WorktreeInfo {
  projectPath: string;
  worktreePath: string;
  branch: string;
  isGit: boolean;
  created: boolean;
  error?: string;
}

export interface WorktreeEntry {
  path: string;
  branch?: string;
  detached?: boolean;
  bare?: boolean;
  isMain?: boolean;
  prunable?: boolean;
  taskId?: string;
  active?: boolean;
  isQuarterdeck?: boolean;
}

export interface GitHygieneResult {
  isGit: boolean;
  projectPath: string;
  defaultBranch?: string;
  currentBranch?: string;
  dirty?: boolean;
  changedFiles?: number;
  hasOrigin?: boolean;
  remoteDefaultRef?: string;
  behind?: number;
  ahead?: number;
  fetched?: boolean;
  prunedRemotes?: boolean;
  fastForwarded?: boolean;
  fastForwardSkipped?: string;
  recentered?: boolean;
  mergedLocalBranchesDeleted: string[];
  mergedLocalBranchDeleteSkipped: Array<{ branch: string; reason: string }>;
  prunedWorktrees: string[];
  prunedWorktreeBranches: string[];
  worktreePruneSkipped: Array<{ path: string; reason: string }>;
  warnings: string[];
  errors: string[];
}

function git(cwd: string, args: string[], opts?: { silent?: boolean; retry?: boolean }): { ok: boolean; output: string } {
  const attempt = (retryCount: number): { ok: boolean; output: string } => {
    const start = Date.now();
    try {
      const output = execFileSync("git", args, {
        cwd,
        encoding: "utf8",
        timeout: 10_000,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      });
      const duration = Date.now() - start;
      if (duration > 2000) {
        log.debug("git.slow", `Git command took ${duration}ms`, { args: args[0], cwd });
      }
      return { ok: true, output: output.trim() };
    } catch (error: any) {
      const stderr = error?.stderr?.toString?.() ?? error?.message ?? String(error);
      const duration = Date.now() - start;
      const isTimeout = error?.code === "ETIMEDOUT" || error?.status === 124;
      const isTransient = isTimeout || stderr.toLowerCase().includes("connection") || stderr.toLowerCase().includes("temporarily");
      
      if (!opts?.silent) {
        if (isTimeout) {
          log.error("git.timeout", `Git command timed out after ${duration}ms`, { args: args[0], cwd, duration });
        } else {
          log.debug("git.failed", `Git command failed`, { args: args[0], cwd, duration, error: stderr.slice(0, 200) });
        }
      }
      
      // Retry transient failures with exponential backoff
      if (opts?.retry && isTransient && retryCount < 2) {
        const delay = 200 * Math.pow(2, retryCount);
        const start = Date.now();
        while (Date.now() - start < delay) { /* busy wait */ }
        return attempt(retryCount + 1);
      }
      
      return { ok: false, output: stderr.trim() };
    }
  };
  
  return attempt(0);
}

export function isGitRepo(projectPath: string): boolean {
  const inside = git(projectPath, ["rev-parse", "--is-inside-work-tree"]);
  return inside.ok && inside.output === "true";
}

export function getDefaultBranch(projectPath: string): string {
  const remoteHead = git(projectPath, ["symbolic-ref", "refs/remotes/origin/HEAD"]);
  if (remoteHead.ok && remoteHead.output) {
    const branch = remoteHead.output.replace(/^refs\/remotes\/origin\//, "");
    if (branch) return branch;
  }
  for (const candidate of ["main", "master"]) {
    const local = git(projectPath, ["rev-parse", "--verify", candidate]);
    if (local.ok) return candidate;
  }
  const current = git(projectPath, ["rev-parse", "--abbrev-ref", "HEAD"]);
  return current.ok && current.output ? current.output : "main";
}

function hasOrigin(projectPath: string): boolean {
  const remotes = git(projectPath, ["remote"]);
  if (!remotes.ok) return false;
  return remotes.output.split(/\r?\n/).map((s) => s.trim()).includes("origin");
}

function currentBranch(projectPath: string): string | undefined {
  const current = git(projectPath, ["rev-parse", "--abbrev-ref", "HEAD"]);
  if (!current.ok || !current.output) return undefined;
  return current.output;
}

function dirtyState(projectPath: string): { dirty: boolean; changedFiles: number } {
  const status = git(projectPath, ["status", "--porcelain"]);
  if (!status.ok || !status.output) return { dirty: false, changedFiles: 0 };
  const lines = status.output.split(/\r?\n/).filter(Boolean);
  return { dirty: lines.length > 0, changedFiles: lines.length };
}

function checkedOutBranches(projectPath: string): Set<string> {
  const result = git(projectPath, ["worktree", "list", "--porcelain"]);
  const out = new Set<string>();
  if (!result.ok || !result.output) return out;
  for (const block of result.output.split(/\n\n+/)) {
    const br = block.match(/^branch\s+refs\/heads\/(.+)$/m)?.[1]?.trim();
    if (br) out.add(br);
  }
  return out;
}

export function listWorktrees(projectPath: string): WorktreeEntry[] {
  const cached = getCachedWorktrees(projectPath);
  if (cached !== null) return cached;

  if (!isGitRepo(projectPath)) {
    setCachedWorktrees(projectPath, []);
    return [];
  }

  const result = git(projectPath, ["worktree", "list", "--porcelain"]);
  if (!result.ok || !result.output) {
    setCachedWorktrees(projectPath, []);
    return [];
  }

  const entries: WorktreeEntry[] = [];
  for (const block of result.output.split(/\n\n+/)) {
    const entry: WorktreeEntry = { path: "" };
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith("worktree ")) {
        entry.path = line.slice("worktree ".length).trim();
      } else if (line.startsWith("branch refs/heads/")) {
        entry.branch = line.slice("branch refs/heads/".length).trim();
      } else if (line === "detached") {
        entry.detached = true;
      } else if (line.startsWith("bare")) {
        // git prints a bare marker (e.g. "bare"); treat it as bare = true.
        entry.bare = true;
      } else if (line.startsWith("prunable")) {
        entry.prunable = true;
      }
    }
    if (entry.path) entries.push(entry);
  }
  // The first block is the main (primary) worktree.
  if (entries.length > 0) entries[0].isMain = true;

  setCachedWorktrees(projectPath, entries);
  return entries;
}

function resolveBaseRef(projectPath: string, defaultBranch: string): string {
  // Best-effort fetch to get an up-to-date remote ref. This does not touch the
  // main worktree's checked-out branch or working tree (safe even when dirty).
  git(projectPath, ["fetch", "--prune", "origin", defaultBranch]);

  const originRef = `origin/${defaultBranch}`;
  if (git(projectPath, ["rev-parse", "--verify", originRef]).ok) return originRef;
  if (git(projectPath, ["rev-parse", "--verify", defaultBranch]).ok) return defaultBranch;

  const head = git(projectPath, ["rev-parse", "--verify", "HEAD"]);
  if (head.ok) return "HEAD";
  return defaultBranch;
}

export function prepareMainBranch(projectPath: string): { ok: boolean; reason?: string } {
  // Backwards-compatible export: worktree creation no longer requires the main
  // worktree to be clean or on the default branch. Keep this as a lightweight
  // health check so callers/tests that import it still get a sensible answer.
  const inside = git(projectPath, ["rev-parse", "--is-inside-work-tree"]);
  if (!inside.ok || inside.output !== "true") {
    return { ok: false, reason: inside.output || "not_a_git_worktree" };
  }
  return { ok: true };
}

function computeAheadBehind(projectPath: string, defaultBranch: string, remoteDefaultRef: string): { behind?: number; ahead?: number } {
  const hasLocal = git(projectPath, ["rev-parse", "--verify", defaultBranch]).ok;
  const hasRemote = git(projectPath, ["rev-parse", "--verify", remoteDefaultRef]).ok;
  if (!hasLocal || !hasRemote) return {};
  const counts = git(projectPath, ["rev-list", "--left-right", "--count", `${defaultBranch}...${remoteDefaultRef}`]);
  if (!counts.ok) return {};
  const [aheadRaw, behindRaw] = counts.output.split(/\s+/);
  const ahead = Number(aheadRaw);
  const behind = Number(behindRaw);
  return {
    ahead: Number.isFinite(ahead) ? ahead : undefined,
    behind: Number.isFinite(behind) ? behind : undefined,
  };
}

function listMergedLocalBranches(projectPath: string, defaultBranch: string): string[] {
  // Consider branches merged into either the remote default (canonical) or the
  // local default. This catches both "already merged upstream" and "merged
  // locally but main not pushed/ff'd yet" cases without deleting unmerged work.
  const bases = [`origin/${defaultBranch}`, defaultBranch].filter((ref) =>
    git(projectPath, ["rev-parse", "--verify", ref]).ok,
  );
  const out = new Set<string>();
  for (const base of bases) {
    const merged = git(projectPath, ["branch", "--format=%(refname:short)", "--merged", base]);
    if (!merged.ok || !merged.output) continue;
    for (const line of merged.output.split(/\r?\n/)) {
      const name = line.trim();
      if (name) out.add(name);
    }
  }
  return Array.from(out);
}

function activeTaskIDsForProject(db: DatabaseSync, projectPath: string): Set<string> {
  try {
    const rows = db
      .prepare(
        `SELECT t.id FROM tasks t JOIN projects p ON t.project_id = p.id
         WHERE p.path = ? AND t.status IN ('queued', 'running', 'waiting', 'blocked')`,
      )
      .all(projectPath) as Array<{ id: string }>;
    return new Set(rows.map((r) => r.id));
  } catch {
    return new Set();
  }
}

function pruneStaleTaskWorktrees(
  projectPath: string,
  activeTaskIDs: ReadonlySet<string>,
): { pruned: string[]; branches: string[]; skipped: Array<{ path: string; reason: string }> } {
  const pruned: string[] = [];
  const branches: string[] = [];
  const skipped: Array<{ path: string; reason: string }> = [];
  const worktreeRoot = path.resolve(projectPath, ".quarterdeck", "worktrees");

  for (const entry of listWorktrees(projectPath)) {
    if (entry.isMain || entry.bare || !entry.path) continue;
    const resolved = path.resolve(entry.path);
    // Normalize both paths to handle Git's forward-slash output on Windows.
    if (path.normalize(path.dirname(resolved)) !== path.normalize(worktreeRoot)) continue; // not a task worktree
    const taskID = path.basename(resolved);
    if (!taskID) continue;
    if (activeTaskIDs.has(taskID)) continue; // still queued/running/waiting/blocked

    // The task is finished (completed/failed/cancelled) or no longer tracked,
    // so its worktree is stale. Force-remove it even when it has uncommitted
    // edits: committed work stays on the branch, and leftover edits belong to
    // a task that already ended. Leaving these behind was causing stale
    // worktrees to accumulate and could never be cleared from the UI.
    const remove = git(projectPath, ["worktree", "remove", "--force", resolved]);
    if (remove.ok) {
      pruned.push(resolved);
      if (entry.branch) branches.push(entry.branch);
    } else {
      skipped.push({ path: resolved, reason: remove.output || "remove failed" });
    }
  }

  // Clean up metadata for worktrees whose directories no longer exist.
  git(projectPath, ["worktree", "prune"]);

  // Invalidate cache after modifying worktrees
  invalidateWorktreeCache(projectPath);

  return { pruned, branches, skipped };
}

export function inspectGitHygiene(projectPath: string): GitHygieneResult {
  const result: GitHygieneResult = {
    isGit: isGitRepo(projectPath),
    projectPath,
    mergedLocalBranchesDeleted: [],
    mergedLocalBranchDeleteSkipped: [],
    prunedWorktrees: [],
    prunedWorktreeBranches: [],
    worktreePruneSkipped: [],
    warnings: [],
    errors: [],
  };
  if (!result.isGit) return result;

  result.defaultBranch = getDefaultBranch(projectPath);
  result.currentBranch = currentBranch(projectPath);
  const dirty = dirtyState(projectPath);
  result.dirty = dirty.dirty;
  result.changedFiles = dirty.changedFiles;
  result.hasOrigin = hasOrigin(projectPath);
  result.remoteDefaultRef = result.hasOrigin ? `origin/${result.defaultBranch}` : undefined;
  if (result.remoteDefaultRef) {
    Object.assign(result, computeAheadBehind(projectPath, result.defaultBranch, result.remoteDefaultRef));
  }

  // Candidate merged local branches (reported only; actual deletion happens in sync).
  const merged = listMergedLocalBranches(projectPath, result.defaultBranch);
  const checkedOut = checkedOutBranches(projectPath);
  for (const branch of merged) {
    if (branch === result.defaultBranch) continue;
    if (branch === "main" || branch === "master") continue;
    if (checkedOut.has(branch)) continue;
    // Report as deletable candidate by stashing in warnings? No - keep inspect simple.
    // The sync action will compute/delete; inspect exposes counts via mergedLocalBranchesDeleted only after sync.
    void branch;
  }
  return result;
}

export function syncProjectGit(projectPath: string, db?: DatabaseSync): GitHygieneResult {
  const result = inspectGitHygiene(projectPath);
  if (!result.isGit) return result;

  const defaultBranch = result.defaultBranch ?? getDefaultBranch(projectPath);
  result.defaultBranch = defaultBranch;
  const branch = result.currentBranch ?? currentBranch(projectPath);
  result.currentBranch = branch;
  const origin = hasOrigin(projectPath);
  result.hasOrigin = origin;

  if (origin) {
    const fetch = git(projectPath, ["fetch", "--prune", "--tags", "origin"], { retry: true });
    result.fetched = fetch.ok;
    result.prunedRemotes = fetch.ok;
    if (!fetch.ok) {
      const errorMsg = `fetch failed: ${fetch.output || "unknown error"}`;
      result.errors.push(errorMsg);
      log.error("git.fetch_failed", errorMsg, { projectPath, error: fetch.output.slice(0, 500) });
    }
  } else {
    result.warnings.push("No origin remote; skipped fetch/prune.");
  }

  // Refresh state after fetch.
  const postDirty = dirtyState(projectPath);
  result.dirty = postDirty.dirty;
  result.changedFiles = postDirty.changedFiles;
  result.remoteDefaultRef = origin ? `origin/${defaultBranch}` : undefined;
  if (result.remoteDefaultRef) {
    Object.assign(result, computeAheadBehind(projectPath, defaultBranch, result.remoteDefaultRef));
  }

  // Recenter main worktree to default branch if it's on a different branch.
  // This ensures the main worktree always stays on the base branch and agents
  // working in isolated worktrees never leave the main worktree on a feature branch.
  if (origin && branch && branch !== defaultBranch) {
    // Only recenter if the working tree is clean (safe checkout).
    if (!result.dirty) {
      const checkout = git(projectPath, ["checkout", defaultBranch]);
      if (checkout.ok) {
        result.currentBranch = defaultBranch;
        result.recentered = true;
      } else {
        result.warnings.push(`Recenter to '${defaultBranch}' failed: ${checkout.output}`);
      }
    } else {
      result.warnings.push(`Working tree is dirty; skipped recenter to '${defaultBranch}'.`);
    }
  }

  // Fast-forward local default branch only when safe.
  const remoteRef = `origin/${defaultBranch}`;
  const hasRemoteDefault = origin && git(projectPath, ["rev-parse", "--verify", remoteRef]).ok;
  const currentBranchAfterRecenter = result.currentBranch ?? currentBranch(projectPath);
  if (!hasRemoteDefault) {
    result.fastForwardSkipped = origin ? `Remote default ref ${remoteRef} not found.` : "No origin remote.";
  } else if (currentBranchAfterRecenter !== defaultBranch) {
    result.fastForwardSkipped = `Current branch is '${currentBranchAfterRecenter ?? "(unknown)"}', not '${defaultBranch}'; skipped fast-forward.`;
  } else if (result.dirty) {
    result.fastForwardSkipped = "Working tree is dirty; skipped fast-forward.";
  } else if ((result.ahead ?? 0) > 0 && (result.behind ?? 0) > 0) {
    result.fastForwardSkipped = "Local default branch has diverged from origin; skipped fast-forward.";
  } else if ((result.ahead ?? 0) > 0) {
    result.fastForwardSkipped = "Local default branch is ahead of origin; skipped fast-forward.";
  } else if ((result.behind ?? 0) === 0) {
    result.fastForwardSkipped = "Already up to date.";
    result.fastForwarded = false;
  } else {
    const pull = git(projectPath, ["merge", "--ff-only", remoteRef]);
    if (pull.ok) {
      result.fastForwarded = true;
      const after = computeAheadBehind(projectPath, defaultBranch, remoteRef);
      result.ahead = after.ahead;
      result.behind = after.behind;
    } else {
      result.fastForwarded = false;
      result.fastForwardSkipped = `Fast-forward failed: ${pull.output || "unknown error"}`;
      result.errors.push(`ff-only merge failed: ${pull.output || "unknown error"}`);
    }
  }

  // Delete merged local branches (safe). Never delete default/current/checked-out.
  const merged = listMergedLocalBranches(projectPath, defaultBranch);

  // Prune stale task worktrees first so their now-checked-out branches can be
  // deleted below (a branch checked out in a stale worktree otherwise pins it).
  if (db) {
    const activeIDs = activeTaskIDsForProject(db, projectPath);
    const prune = pruneStaleTaskWorktrees(projectPath, activeIDs);
    result.prunedWorktrees = prune.pruned;
    result.prunedWorktreeBranches = prune.branches;
    result.worktreePruneSkipped = prune.skipped;
  }

  const checkedOut = checkedOutBranches(projectPath);
  for (const candidate of merged) {
    if (candidate === defaultBranch || candidate === "main" || candidate === "master") continue;
    if (candidate === branch) {
      result.mergedLocalBranchDeleteSkipped.push({ branch: candidate, reason: "current branch" });
      continue;
    }
    if (checkedOut.has(candidate)) {
      result.mergedLocalBranchDeleteSkipped.push({ branch: candidate, reason: "checked out in a worktree" });
      continue;
    }
    const del = git(projectPath, ["branch", "-d", candidate]);
    if (del.ok) {
      result.mergedLocalBranchesDeleted.push(candidate);
    } else {
      result.mergedLocalBranchDeleteSkipped.push({ branch: candidate, reason: del.output || "delete failed" });
    }
  }

  return result;
}

export function createTaskWorktree(
  projectPath: string,
  taskID: string,
  title?: string,
): WorktreeInfo {
  if (!isGitRepo(projectPath)) {
    return {
      projectPath,
      worktreePath: projectPath,
      branch: "(no-git)",
      isGit: false,
      created: false,
    };
  }

  // Keep the worktree directory out of git status without modifying tracked files.
  try {
    const excludePath = path.join(projectPath, ".git", "info", "exclude");
    if (fs.existsSync(path.dirname(excludePath))) {
      let content = "";
      try { content = fs.readFileSync(excludePath, "utf8"); } catch { /* ignore */ }
      if (!content.split(/\r?\n/).some((line) => line.trim() === ".quarterdeck/")) {
        fs.appendFileSync(excludePath, (content.endsWith("\n") || content === "" ? "" : "\n") + ".quarterdeck/\n");
      }
    }
  } catch {
    // best effort
  }

  const worktreeRoot = path.join(projectPath, ".quarterdeck", "worktrees");
  fs.mkdirSync(worktreeRoot, { recursive: true });

  const safeTitle = (title ?? taskID)
    .slice(0, 48)
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/\.{2,}/g, "-")
    .replace(/@+\{/g, "-")
    .replace(/\.lock(?=$|[.-])/gi, "-")
    .replace(/-+/g, "-")
    .replace(/^[./-]+|[./-]+$/g, "");
  const branch = `task/${taskID.slice(0, 8)}${safeTitle ? `-${safeTitle}` : ""}`;
  const worktreePath = path.join(worktreeRoot, taskID);

  // Reuse an existing worktree for this task if one is already registered.
  const existing = git(projectPath, ["worktree", "list", "--porcelain"]);
  if (existing.ok) {
    const blocks = existing.output.split(/\n\n+/);
    for (const block of blocks) {
      const wt = block.match(/^worktree\s+(.+)$/m)?.[1]?.trim();
      if (!wt) continue;
      if (path.resolve(wt) !== path.resolve(worktreePath)) continue;
      const br = block.match(/^branch\s+refs\/heads\/(.+)$/m)?.[1]?.trim();
      return { projectPath, worktreePath, branch: br || branch, isGit: true, created: false };
    }
  }

  const defaultBranch = getDefaultBranch(projectPath);
  const baseRef = resolveBaseRef(projectPath, defaultBranch);

  // Create the worktree on a new branch based on the resolved base ref.
  // Do NOT touch the main worktree (no checkout / no ff-merge) so this works
  // even when the main working tree is dirty or on a different branch.
  // Retry on transient git failures
  let add = git(projectPath, ["worktree", "add", "-b", branch, worktreePath, baseRef], { retry: true });
  if (!add.ok) {
    // If the branch name already exists, attach the worktree to it.
    const branchExists = git(projectPath, ["rev-parse", "--verify", `refs/heads/${branch}`]).ok;
    if (branchExists) {
      add = git(projectPath, ["worktree", "add", worktreePath, branch], { retry: true });
    }
  }
  if (!add.ok) {
    // Last-resort reuse check (race / partial previous state).
    const reuse = git(projectPath, ["worktree", "list", "--porcelain"]);
    if (reuse.ok && reuse.output.includes(worktreePath)) {
      return { projectPath, worktreePath, branch, isGit: true, created: false };
    }
    return {
      projectPath,
      worktreePath: projectPath,
      branch: "(worktree-failed)",
      isGit: true,
      created: false,
      error: add.output,
    };
  }

  // Invalidate cache after modifying worktrees
  invalidateWorktreeCache(projectPath);

  return { projectPath, worktreePath, branch, isGit: true, created: true };
}
