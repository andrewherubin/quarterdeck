import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getGitHubContext, parseGitHubRemote } from "../../../src/daemon/github-service.js";

describe("github-service", () => {
  describe("parseGitHubRemote", () => {
    it("parses HTTPS GitHub URLs", () => {
      const result = parseGitHubRemote("https://github.com/owner/repo.git");
      expect(result).toEqual({ owner: "owner", repo: "repo" });
    });

    it("parses SSH GitHub URLs", () => {
      const result = parseGitHubRemote("git@github.com:owner/repo.git");
      expect(result).toEqual({ owner: "owner", repo: "repo" });
    });

    it("returns undefined for non-GitHub URLs", () => {
      const result = parseGitHubRemote("https://gitlab.com/owner/repo.git");
      expect(result).toBeUndefined();
    });

    it("returns undefined for empty URLs", () => {
      const result = parseGitHubRemote("");
      expect(result).toBeUndefined();
    });
  });

  describe("getGitHubContext", () => {
    it("returns null source when project has no GitHub remote", async () => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "qd-github-test-"));
      try {
        // Create a git repo without GitHub remote
        execFileSync("git", ["init"], { cwd: tempDir, stdio: "ignore" });
        execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: tempDir, stdio: "ignore" });
        execFileSync("git", ["config", "user.name", "Test"], { cwd: tempDir, stdio: "ignore" });

        const context = await getGitHubContext(tempDir);
        expect(context.source).toBeNull();
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });

    it("returns GitHub context with REST fallback when gh CLI is unavailable", { timeout: 30000 }, async () => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "qd-github-rest-"));
      try {
        // Create a git repo with GitHub remote
        execFileSync("git", ["init"], { cwd: tempDir, stdio: "ignore" });
        execFileSync("git", ["remote", "add", "origin", "https://github.com/quarterdeck/quarterdeck.git"], { cwd: tempDir, stdio: "ignore" });

        // Mock fetch to avoid network calls
        const mockFetch = async (_url: string) => ({
          ok: true,
          json: async () => [],
        }) as Response;

        const context = await getGitHubContext(tempDir, { fetcher: mockFetch as typeof fetch });
        expect(context.source).toBe("rest");
        expect(context.owner).toBe("quarterdeck");
        expect(context.repo).toBe("quarterdeck");
        expect(Array.isArray(context.prs)).toBe(true);
        expect(Array.isArray(context.runs)).toBe(true);
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });
  });
});
