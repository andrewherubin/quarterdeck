import { describe, it, expect } from "vitest";
import {
  QuarterdeckError,
  calculateBackoff,
  isRetryable,
  formatErrorForUser,
  createNetworkError,
  createGitError,
  createTaskError,
  createLeaseError,
} from "../../../src/daemon/error-handling.js";

describe("error-handling", () => {
  describe("QuarterdeckError", () => {
    it("creates structured error with all fields", () => {
      const error = new QuarterdeckError({
        category: "network",
        code: "network_unreachable",
        message: "Cannot connect to daemon",
        data: { url: "http://localhost:4097" },
        retryable: true,
        retryAfterMs: 5000,
      });

      expect(error.category).toBe("network");
      expect(error.code).toBe("network_unreachable");
      expect(error.message).toBe("Cannot connect to daemon");
      expect(error.data).toEqual({ url: "http://localhost:4097" });
      expect(error.retryable).toBe(true);
      expect(error.retryAfterMs).toBe(5000);
    });

    it("serializes to JSON correctly", () => {
      const error = new QuarterdeckError({
        category: "git",
        code: "git_operation_failed",
        message: "Worktree creation failed",
      });

      const json = error.toJSON();
      expect(json.category).toBe("git");
      expect(json.code).toBe("git_operation_failed");
      expect(json.message).toBe("Worktree creation failed");
      expect(json.retryable).toBe(false);
    });
  });

  describe("calculateBackoff", () => {
    it("calculates exponential backoff with jitter", () => {
      // First attempt should be around base delay with jitter
      const delay1 = calculateBackoff(1, { baseDelayMs: 100, multiplier: 2 });
      // Jitter adds 50-150% of base, so range is 50-250ms for first attempt
      expect(delay1).toBeGreaterThanOrEqual(50);
      expect(delay1).toBeLessThanOrEqual(250);

      // Second attempt should be around 2x base with jitter
      const delay2 = calculateBackoff(2, { baseDelayMs: 100, multiplier: 2 });
      expect(delay2).toBeGreaterThanOrEqual(100);
      expect(delay2).toBeLessThanOrEqual(500);
    });

    it("respects max delay cap", () => {
      const delay = calculateBackoff(10, { baseDelayMs: 100, maxDelayMs: 1000, multiplier: 2 });
      expect(delay).toBeLessThanOrEqual(1000);
    });
  });

  describe("isRetryable", () => {
    it("identifies QuarterdeckError as retryable", () => {
      const error = new QuarterdeckError({
        category: "network",
        code: "network_unreachable",
        message: "test",
        retryable: true,
      });
      expect(isRetryable(error)).toBe(true);
    });

    it("identifies node errors by code", () => {
      const error = new Error("connection reset");
      (error as NodeJS.ErrnoException).code = "ECONNRESET";
      expect(isRetryable(error)).toBe(true);
    });

    it("identifies errors by message pattern", () => {
      const error = new Error("Connection timeout occurred");
      expect(isRetryable(error, { retryableCodes: ["timeout"] })).toBe(true);
    });

    it("uses custom shouldRetry callback", () => {
      const error = new Error("custom error");
      expect(
        isRetryable(error, {
          shouldRetry: (e) => e instanceof Error && e.message.includes("custom"),
        }),
      ).toBe(true);
    });
  });

  describe("formatErrorForUser", () => {
    it("formats QuarterdeckError with suggestion", () => {
      const error = new QuarterdeckError({
        category: "network",
        code: "network_unreachable",
        message: "Daemon not responding",
      });

      const formatted = formatErrorForUser(error);
      expect(formatted.message).toBe("Daemon not responding");
      expect(formatted.suggestion).toContain("network connection");
    });

    it("formats ECONNREFUSED error helpfully", () => {
      const error = new Error("connect ECONNREFUSED 127.0.0.1:4097");
      (error as NodeJS.ErrnoException).code = "ECONNREFUSED";

      const formatted = formatErrorForUser(error);
      expect(formatted.message).toContain("Cannot connect");
      expect(formatted.suggestion).toContain("daemon");
    });

    it("formats ETIMEDOUT error helpfully", () => {
      const error = new Error("Connection timed out");
      (error as NodeJS.ErrnoException).code = "ETIMEDOUT";

      const formatted = formatErrorForUser(error);
      expect(formatted.message).toContain("timed out");
      expect(formatted.suggestion).toContain("network");
    });

    it("handles plain errors gracefully", () => {
      const formatted = formatErrorForUser("plain string error");
      expect(formatted.message).toBe("plain string error");
      expect(formatted.suggestion).toBeDefined();
    });
  });

  describe("error factories", () => {
    it("creates network error with retry settings", () => {
      const error = createNetworkError("Network down", { url: "http://test" });
      expect(error.category).toBe("network");
      expect(error.code).toBe("network_unreachable");
      expect(error.retryable).toBe(true);
      expect(error.retryAfterMs).toBe(5000);
    });

    it("creates git error with appropriate retry logic", () => {
      const error1 = createGitError("Git timeout");
      expect(error1.retryable).toBe(true);

      const error2 = createGitError("Permission denied");
      expect(error2.retryable).toBe(false);
    });

    it("creates task error as retryable", () => {
      const error = createTaskError("Task failed");
      expect(error.category).toBe("task");
      expect(error.retryable).toBe(true);
    });

    it("creates lease error as non-retryable", () => {
      const error = createLeaseError("Lease conflict");
      expect(error.category).toBe("lease");
      expect(error.retryable).toBe(false);
    });
  });
});
