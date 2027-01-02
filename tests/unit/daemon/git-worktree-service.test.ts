import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { openDatabase } from "../../../src/daemon/db.js";
import { createTask, updateTaskStatus } from "../../../src/daemon/task-service.js";
import { createTaskWorktree, listWorktrees, syncProjectGit } from "../../../src/daemon/git-worktree-service.js";

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function makeRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qd-wt-"));
  git(dir, ["init", "-b", "main"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  git(dir, ["config", "user.name", "Test"]);
  fs.writeFileSync(path.join(dir, "README.md"), "hello\n", "utf8");
  git(dir, ["add", "README.md"]);
  git(dir, ["commit", "-m", "init"]);
  return dir;
}

function makeRepoWithOrigin(): { origin: string; repo: string; other: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "qd-git-"));
  const origin = path.join(root, "origin.git");
  git(root, ["init", "--bare", "-b", "main", origin]);

  const seed = path.join(root, "seed");
  git(root, ["clone", origin, seed]);
  git(seed, ["config", "user.email", "test@example.com"]);
  git(seed, ["config", "user.name", "Test"]);
  fs.writeFileSync(path.join(seed, "README.md"), "hello\n", "utf8");
  git(seed, ["add", "README.md"]);
  git(seed, ["commit", "-m", "init"]);
  git(seed, ["push", "-u", "origin", "main"]);

  const repo = path.join(root, "repo");
  git(root, ["clone", origin, repo]);
  git(repo, ["config", "user.email", "test@example.com"]);
  git(repo, ["config", "user.name", "Test"]);

  const other = path.join(root, "other");
  git(root, ["clone", origin, other]);
  git(other, ["config", "user.email", "test@example.com"]);
  git(other, ["config", "user.name", "Test"]);

  return { origin, repo, other };
}

describe("git-worktree-service", () => {
  it("creates an isolated worktree even when the main worktree is dirty", { timeout: 30000 }, () => {
    const repo = makeRepo();
    // Make the main worktree dirty; worktree creation must still succeed.
    fs.writeFileSync(path.join(repo, "README.md"), "dirty local change\n", "utf8");

    const info = createTaskWorktree(repo, "task-12345678", "Fix phone worktree");

    expect(info.isGit).toBe(true);
    expect(info.created).toBe(true);
    expect(info.error).toBeUndefined();
    expect(info.branch).toMatch(/^task\/task-123/);
    expect(info.worktreePath).not.toBe(repo);
    expect(fs.existsSync(info.worktreePath)).toBe(true);

    // The new worktree is on its own branch.
    const wtBranch = git(info.worktreePath, ["rev-parse", "--abbrev-ref", "HEAD"]);
    expect(wtBranch).toBe(info.branch);

    // The main worktree remains on its original branch and keeps its dirty change.
    const mainBranch = git(repo, ["rev-parse", "--abbrev-ref", "HEAD"]);
    expect(mainBranch).toBe("main");
    expect(fs.readFileSync(path.join(repo, "README.md"), "utf8")).toContain("dirty local change");

    // Cleanup worktree to avoid leaving temp git locks behind.
    git(repo, ["worktree", "remove", "--force", info.worktreePath]);
  });

  it("reuses an existing worktree for the same task", { timeout: 30000 }, () => {
    const repo = makeRepo();
    const first = createTaskWorktree(repo, "task-abcdef12", "Same task");
    const second = createTaskWorktree(repo, "task-abcdef12", "Same task");

    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.worktreePath).toBe(first.worktreePath);
    expect(second.branch).toBe(first.branch);

    git(repo, ["worktree", "remove", "--force", first.worktreePath]);
  });

  it("sanitizes branch names to be git-ref safe", { timeout: 30000 }, () => {
    const repo = makeRepo();
    // Title contains "..", trailing punctuation, spaces, and chars that are invalid in ref names.
    const info = createTaskWorktree(repo, "9dc6df37-5370-4803-8db3-458438bd5330", "Fix: Got this error.. Task worktree isolation f");

    expect(info.isGit).toBe(true);
    expect(info.created).toBe(true);
    expect(info.error).toBeUndefined();
    expect(info.branch).toMatch(/^task\/9dc6df37-/);
    expect(info.branch).not.toContain("..");
    expect(info.branch).not.toMatch(/[~^:?*\[\\\s]/);
    expect(info.branch).not.toMatch(/\.lock(\/|$)/);
    expect(info.branch).not.toMatch(/[./-]$/);

    // Git itself should accept the ref name.
    const check = git(repo, ["check-ref-format", "--branch", info.branch.replace(/^refs\/heads\//, "")]);
    expect(check).toBe(info.branch);

    const wtBranch = git(info.worktreePath, ["rev-parse", "--abbrev-ref", "HEAD"]);
    expect(wtBranch).toBe(info.branch);

    git(repo, ["worktree", "remove", "--force", info.worktreePath]);
  });

  it("syncs main safely (ff-only) and prunes merged local branches", { timeout: 60000 }, () => {
    const { repo, other } = makeRepoWithOrigin();

    // Create a merged local branch that should be deleted (points at main).
    git(repo, ["branch", "feature/merged"]);

    // Create an unmerged local branch that must NOT be deleted.
    git(repo, ["checkout", "-b", "feature/unmerged"]);
    fs.writeFileSync(path.join(repo, "unmerged.txt"), "unmerged\n", "utf8");
    git(repo, ["add", "unmerged.txt"]);
    git(repo, ["commit", "-m", "unmerged"]);
    git(repo, ["checkout", "main"]);

    // Advance origin from another clone so this repo is behind (not diverged).
    fs.writeFileSync(path.join(other, "upstream.txt"), "upstream\n", "utf8");
    git(other, ["add", "upstream.txt"]);
    git(other, ["commit", "-m", "upstream"]);
    git(other, ["push"]);

    const before = git(repo, ["rev-parse", "HEAD"]);
    const result = syncProjectGit(repo);

    expect(result.isGit).toBe(true);
    expect(result.fetched).toBe(true);
    expect(result.fastForwarded).toBe(true);
    expect(result.mergedLocalBranchesDeleted).toContain("feature/merged");
    expect(result.mergedLocalBranchesDeleted).not.toContain("feature/unmerged");
    expect(result.mergedLocalBranchesDeleted).not.toContain("main");

    const after = git(repo, ["rev-parse", "HEAD"]);
    expect(after).not.toBe(before);
    expect(fs.existsSync(path.join(repo, "upstream.txt"))).toBe(true);

    const branches = git(repo, ["branch", "--format=%(refname:short)"])
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    expect(branches).toContain("main");
    expect(branches).toContain("feature/unmerged");
    expect(branches).not.toContain("feature/merged");
  });

  it("prunes stale task worktrees but keeps active ones", { timeout: 30000 }, () => {
    const db = openDatabase(":memory:");
    const repo = makeRepo();
    const task = createTask(db, { projectPath: repo, goal: "prune me" });

    createTaskWorktree(repo, task.id, task.title);

    // Active task -> worktree is kept.
    const kept = syncProjectGit(repo, db);
    expect(kept.prunedWorktrees).toHaveLength(0);
    expect(listWorktrees(repo).some((w) => w.branch?.startsWith("task/"))).toBe(true);

    // Completed task -> worktree is stale and pruned.
    updateTaskStatus(db, task.id, "completed");
    const pruned = syncProjectGit(repo, db);
    expect(pruned.prunedWorktrees).toHaveLength(1);
    expect(listWorktrees(repo).some((w) => w.branch?.startsWith("task/"))).toBe(false);
  });

  it("prunes a finished task worktree even with unmerged commits and uncommitted changes", { timeout: 30000 }, () => {
    const db = openDatabase(":memory:");
    const repo = makeRepo();
    const task = createTask(db, { projectPath: repo, goal: "prune dirty worktree" });

    const info = createTaskWorktree(repo, task.id, task.title);

    // Diverged task branch (committed work not merged into main) plus leftover
    // uncommitted changes — the state failed/timed-out tasks leave behind.
    fs.writeFileSync(path.join(info.worktreePath, "committed.txt"), "committed\n", "utf8");
    git(info.worktreePath, ["add", "committed.txt"]);
    git(info.worktreePath, ["commit", "-m", "task work"]);
    fs.writeFileSync(path.join(info.worktreePath, "in-progress.txt"), "uncommitted\n", "utf8");

    updateTaskStatus(db, task.id, "failed");
    const result = syncProjectGit(repo, db);
    expect(result.prunedWorktrees).toHaveLength(1);
    expect(fs.existsSync(info.worktreePath)).toBe(false);
    expect(listWorktrees(repo).some((w) => w.branch?.startsWith("task/"))).toBe(false);
  });

  it("does not fast-forward a dirty default branch", { timeout: 30000 }, () => {
    const { repo, other } = makeRepoWithOrigin();

    // Advance origin so repo would be behind.
    fs.writeFileSync(path.join(other, "upstream2.txt"), "upstream\n", "utf8");
    git(other, ["add", "upstream2.txt"]);
    git(other, ["commit", "-m", "upstream2"]);
    git(other, ["push"]);

    // Make local dirty.
    fs.writeFileSync(path.join(repo, "README.md"), "local dirty\n", "utf8");

    const before = git(repo, ["rev-parse", "HEAD"]);
    const result = syncProjectGit(repo);

    expect(result.fetched).toBe(true);
    expect(result.fastForwarded).not.toBe(true);
    expect(result.fastForwardSkipped).toMatch(/dirty/i);
    expect(git(repo, ["rev-parse", "HEAD"])).toBe(before);
    expect(fs.readFileSync(path.join(repo, "README.md"), "utf8")).toContain("local dirty");
  });

  it("handles repos without an origin remote gracefully", { timeout: 30000 }, () => {
    const repo = makeRepo();
    const result = syncProjectGit(repo);

    expect(result.isGit).toBe(true);
    expect(result.fetched).toBeUndefined();
    expect(result.hasOrigin).toBe(false);
    expect(result.warnings).toContainEqual(expect.stringContaining("No origin"));
  });

  it("prunes worktrees even with untracked files present", { timeout: 30000 }, () => {
    const db = openDatabase(":memory:");
    const repo = makeRepo();
    const task = createTask(db, { projectPath: repo, goal: "prune with untracked" });

    const info = createTaskWorktree(repo, task.id, task.title);

    // Add untracked files (not staged/committed)
    fs.writeFileSync(path.join(info.worktreePath, "untracked.txt"), "untracked\n", "utf8");

    updateTaskStatus(db, task.id, "completed");
    const pruned = syncProjectGit(repo, db);

    expect(pruned.prunedWorktrees).toHaveLength(1);
    expect(fs.existsSync(info.worktreePath)).toBe(false);
  });

  it("creates worktree with title containing special characters", { timeout: 30000 }, () => {
    const repo = makeRepo();
    const specialTitle = "Fix: test@{issue} with special chars.. lock.md";
    const info = createTaskWorktree(repo, "abc12345", specialTitle);

    expect(info.created).toBe(true);
    expect(info.branch).toMatch(/^task\/abc12345-/);
    expect(info.branch).not.toContain("@{");
    expect(info.branch).not.toContain("..");
    expect(info.branch).not.toMatch(/\.lock$/);

    git(repo, ["worktree", "remove", "--force", info.worktreePath]);
  });

  it("listWorktrees handles empty repos", { timeout: 30000 }, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qd-empty-repo-"));
    execFileSync("git", ["init"], { cwd: dir, stdio: "ignore" });

    const entries = listWorktrees(dir);
    expect(entries).toHaveLength(1);
    expect(entries[0].isMain).toBe(true);
  });

  it("cleanup does not leave locks after force remove", { timeout: 30000 }, () => {
    const repo = makeRepo();
    const info = createTaskWorktree(repo, "cleanup-test", "Cleanup test");

    // Create a file to simulate work
    fs.writeFileSync(path.join(info.worktreePath, "test.txt"), "test\n", "utf8");

    // Force remove
    git(repo, ["worktree", "remove", "--force", info.worktreePath]);

    // Should not exist
    expect(fs.existsSync(info.worktreePath)).toBe(false);

    // Should be able to create a new worktree with same task ID
    const info2 = createTaskWorktree(repo, "cleanup-test", "Second attempt");
    expect(info2.created).toBe(true);
    expect(fs.existsSync(info2.worktreePath)).toBe(true);

    git(repo, ["worktree", "remove", "--force", info2.worktreePath]);
  });
});
