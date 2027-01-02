/**
 * Centralized error handling, retry logic, and recovery mechanisms for Quarterdeck.
 * Provides structured error types, exponential backoff retry, and recovery utilities.
 */

import type { Logger } from "../core/logger.js";

/**
 * Structured error context for consistent logging and reporting.
 */
export interface ErrorContext {
  /** Error category for filtering and analysis */
  category: "network" | "git" | "daemon" | "task" | "lease" | "database" | "validation" | "unknown";
  /** Machine-readable error code */
  code: string;
  /** Human-readable message */
  message: string;
  /** Additional structured data */
  data?: Record<string, unknown>;
  /** Underlying error for chaining */
  cause?: unknown;
  /** Whether the error is retryable */
  retryable?: boolean;
  /** Suggested retry delay in ms */
  retryAfterMs?: number;
}

/**
 * Standardized Quarterdeck error class.
 */
export class QuarterdeckError extends Error {
  public readonly category: ErrorContext["category"];
  public readonly code: ErrorContext["code"];
  public readonly data?: Record<string, unknown>;
  public readonly retryable: boolean;
  public readonly retryAfterMs?: number;

  constructor(ctx: ErrorContext) {
    super(ctx.message, { cause: ctx.cause });
    this.category = ctx.category;
    this.code = ctx.code;
    this.data = ctx.data;
    this.retryable = ctx.retryable ?? false;
    this.retryAfterMs = ctx.retryAfterMs;
    this.name = "QuarterdeckError";
  }

  toJSON(): ErrorContext {
    return {
      category: this.category,
      code: this.code,
      message: this.message,
      data: this.data,
      retryable: this.retryable,
      retryAfterMs: this.retryAfterMs,
    };
  }
}

/**
 * Retry configuration with exponential backoff.
 */
export interface RetryOptions {
  /** Maximum number of attempts (default: 3) */
  maxAttempts?: number;
  /** Base delay in ms (default: 100) */
  baseDelayMs?: number;
  /** Maximum delay cap in ms (default: 30000) */
  maxDelayMs?: number;
  /** Backoff multiplier (default: 2) */
  multiplier?: number;
  /** Only retry on these error codes */
  retryableCodes?: string[];
  /** Custom retry condition */
  shouldRetry?: (error: unknown, attempt: number) => boolean;
  /** Callback before each retry */
  onRetry?: (error: unknown, attempt: number, delayMs: number) => void;
  logger?: Logger;
}

/**
 * Default retryable error codes.
 */
const DEFAULT_RETRYABLE_CODES = [
  "network_unreachable",
  "timeout",
  "rate_limited",
  "service_unavailable",
  "temporarily_unavailable",
  "connection_reset",
  "econnrefused",
  "econnreset",
  "etimedout",
];

/**
 * Calculate delay with exponential backoff and jitter.
 */
export function calculateBackoff(attempt: number, options: RetryOptions = {}): number {
  const base = options.baseDelayMs ?? 100;
  const max = options.maxDelayMs ?? 30000;
  const mult = options.multiplier ?? 2;
  
  const exponential = base * Math.pow(mult, attempt - 1);
  // Add jitter: ±25% randomization to prevent thundering herd
  const jitter = exponential * (0.5 + Math.random());
  return Math.min(exponential + jitter, max);
}

/**
 * Check if an error is retryable.
 */
export function isRetryable(error: unknown, options: RetryOptions = {}): boolean {
  const codes = options.retryableCodes ?? DEFAULT_RETRYABLE_CODES;
  
  if (error instanceof QuarterdeckError) {
    return error.retryable || codes.includes(error.code.toLowerCase());
  }
  
  if (error instanceof Error) {
    const code = (error as NodeJS.ErrnoException).code?.toLowerCase();
    if (code && codes.includes(code)) return true;
    if (codes.some(c => error.message.toLowerCase().includes(c))) return true;
  }
  
  return options.shouldRetry?.(error, 1) ?? false;
}

/**
 * Execute a function with exponential backoff retry.
 */
export async function withRetry<T>(
  fn: () => Promise<T>,
  options: RetryOptions = {},
): Promise<T> {
  const maxAttempts = options.maxAttempts ?? 3;
  const logger = options.logger;
  
  let lastError: unknown;
  
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      
      const retryable = isRetryable(error, options);
      const shouldRetry = options.shouldRetry?.(error, attempt) ?? retryable;
      
      if (!shouldRetry || attempt === maxAttempts) {
        break;
      }
      
      const delayMs = calculateBackoff(attempt, options);
      options.onRetry?.(error, attempt, delayMs);
      
      logger?.warn("retry.attempt", `Retry attempt ${attempt}/${maxAttempts} after ${delayMs}ms`, {
        error: error instanceof Error ? error.message : String(error),
        attempt,
        delayMs,
      });
      
      await new Promise(resolve => setTimeout(resolve, delayMs));
    }
  }
  
  throw lastError;
}

/**
 * Create a network error with appropriate retry settings.
 */
export function createNetworkError(
  message: string,
  data?: Record<string, unknown>,
  cause?: unknown,
): QuarterdeckError {
  return new QuarterdeckError({
    category: "network",
    code: "network_unreachable",
    message,
    data,
    cause,
    retryable: true,
    retryAfterMs: 5000,
  });
}

/**
 * Create a git operation error.
 */
export function createGitError(
  message: string,
  data?: Record<string, unknown>,
  cause?: unknown,
): QuarterdeckError {
  return new QuarterdeckError({
    category: "git",
    code: "git_operation_failed",
    message,
    data,
    cause,
    retryable: message.toLowerCase().includes("timeout") || message.toLowerCase().includes("connection"),
  });
}

/**
 * Create a task execution error.
 */
export function createTaskError(
  message: string,
  data?: Record<string, unknown>,
  cause?: unknown,
): QuarterdeckError {
  return new QuarterdeckError({
    category: "task",
    code: "task_execution_failed",
    message,
    data,
    cause,
    retryable: true,
  });
}

/**
 * Create a lease management error.
 */
export function createLeaseError(
  message: string,
  data?: Record<string, unknown>,
  cause?: unknown,
): QuarterdeckError {
  return new QuarterdeckError({
    category: "lease",
    code: "lease_operation_failed",
    message,
    data,
    cause,
    retryable: false, // Lease conflicts need manual resolution
  });
}

/**
 * Format error for user-facing display (CLI, dashboard).
 */
export function formatErrorForUser(error: unknown): { message: string; details?: string; suggestion?: string } {
  if (error instanceof QuarterdeckError) {
    const suggestion = getUserSuggestion(error.code, error.category);
    return {
      message: error.message,
      details: error.data ? JSON.stringify(error.data, null, 2) : undefined,
      suggestion,
    };
  }
  
  if (error instanceof Error) {
    const errno = error as NodeJS.ErrnoException;
    if (errno.code === "ECONNREFUSED") {
      return {
        message: "Cannot connect to Quarterdeck daemon",
        details: error.message,
        suggestion: "Start the daemon with 'agentos daemon' or check if it's running on port 4097",
      };
    }
    if (errno.code === "ETIMEDOUT") {
      return {
        message: "Connection timed out",
        details: error.message,
        suggestion: "Check your network connection and try again",
      };
    }
    return {
      message: error.message,
      suggestion: "If this persists, check the logs with 'agentos logs --level error'",
    };
  }
  
  return {
    message: String(error),
    suggestion: "An unexpected error occurred. Check logs for details.",
  };
}

/**
 * Get user-friendly suggestion based on error code.
 */
function getUserSuggestion(code: string, category: string): string | undefined {
  const suggestions: Record<string, string> = {
    network_unreachable: "Check your network connection and ensure the daemon is running",
    git_operation_failed: "Verify git is installed and you have repository access",
    task_execution_failed: "Check task logs with 'agentos task show <id>' and retry if needed",
    lease_operation_failed: "Another process may be using this resource; wait and retry",
    timeout: "Operation took too long; try again or increase timeout settings",
    rate_limited: "Too many requests; wait a moment and retry",
    service_unavailable: "Service is temporarily unavailable; try again shortly",
    validation_failed: "Check your input and ensure all required fields are provided",
  };
  
  return suggestions[code] || suggestions[category] || "Check logs for more details";
}

/**
 * Error logging wrapper with structured context.
 */
export function logError(
  logger: Logger,
  context: string,
  message: string,
  error: unknown,
  data?: Record<string, unknown>,
): void {
  const errorData: Record<string, unknown> = {
    context,
    message,
    ...data,
  };
  
  if (error instanceof QuarterdeckError) {
    errorData.category = error.category;
    errorData.code = error.code;
    errorData.retryable = error.retryable;
    logger.error(`${context}.error`, message, errorData, error);
  } else if (error instanceof Error) {
    errorData.errorMessage = error.message;
    errorData.errorStack = error.stack;
    const errno = error as NodeJS.ErrnoException;
    if (errno.code) errorData.errorCode = errno.code;
    logger.error(`${context}.error`, message, errorData, error);
  } else {
    errorData.error = String(error);
    logger.error(`${context}.error`, message, errorData);
  }
}

/**
 * Gracefully handle errors in async operations that shouldn't crash the process.
 */
export function captureAsyncError<T>(
  promise: Promise<T>,
  logger: Logger,
  context: string,
): Promise<T | undefined> {
  return promise.catch(error => {
    logError(logger, context, "Async operation failed", error);
    return undefined;
  });
}

/**
 * Health check status enumeration.
 */
export enum HealthStatus {
  OK = "ok",
  DEGRADED = "degraded",
  UNHEALTHY = "unhealthy",
}

/**
 * Comprehensive health check result.
 */
export interface HealthCheckResult {
  status: HealthStatus;
  version: string;
  uptime: number;
  checks: Record<string, {
    status: "ok" | "error" | "degraded";
    message?: string;
    latency?: number;
  }>;
  timestamp: number;
}

/**
 * Create a health check function for a specific component.
 */
export function createHealthChecker<T>(
  name: string,
  check: () => Promise<T>,
  timeoutMs: number = 5000,
): () => Promise<{ name: string; status: "ok" | "error" | "degraded"; latency?: number; message?: string }> {
  return async () => {
    const start = Date.now();
    try {
      await Promise.race([
        check(),
        new Promise((_, reject) => 
          setTimeout(() => reject(new Error("Health check timeout")), timeoutMs),
        ),
      ]);
      return { name, status: "ok", latency: Date.now() - start };
    } catch (error) {
      return {
        name,
        status: "error",
        latency: Date.now() - start,
        message: error instanceof Error ? error.message : String(error),
      };
    }
  };
}
