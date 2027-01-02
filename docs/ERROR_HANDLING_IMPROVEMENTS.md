# Error Handling & Recovery Improvements

## Overview

This enhancement adds comprehensive error handling, retry logic, and recovery mechanisms to Quarterdeck, making it production-ready for handling transient failures, daemon crashes, and edge cases.

## Files Changed

### New Files

1. **`src/daemon/error-handling.ts`** - Core error handling infrastructure
   - `QuarterdeckError`: Standardized error class with categories, codes, and retry metadata
   - `withRetry()`: Exponential backoff retry wrapper with jitter
   - Error factories for network, git, task, and lease errors
   - User-friendly error formatting for CLI/dashboard
   - Health check utilities and structured error logging

2. **`tests/unit/daemon/error-handling.test.ts`** - Unit tests for error handling

### Modified Files

1. **`src/daemon/executor.ts`**
   - Added retry logic for git worktree creation (3 attempts with exponential backoff)
   - Enhanced runner invocation with retry for transient network failures
   - Improved structured error logging with category/code metadata
   - Added local model lease cleanup on daemon restart
   - Better error context in task failure events

2. **`src/daemon/task-service.ts`**
   - No changes (existing `retryTask` function already supported)

3. **`src/daemon/main.ts`**
   - No changes (existing `recoverInterruptedTasks` integration enhanced)

4. **`src/daemon/api.ts`**
   - Enhanced `/api/health` endpoint with component checks (database, tasks, models, leases)
   - Added `/api/health/detailed` endpoint for monitoring systems
   - Comprehensive diagnostics with stuck task detection

5. **`src/daemon/git-worktree-service.ts`**
   - Added retry logic to git operations for transient failures
   - Improved error logging for git commands
   - Retry on timeout, connection, and temporary unavailability errors

6. **`src/cli/main.ts`**
   - Enhanced user-facing error messages with suggestions
   - Replaced cryptic JSON errors with human-readable hints
   - Added 30-second timeout to CLI requests
   - Better handling of daemon unreachable scenarios

7. **`src/plugin/local.ts`**
   - No changes (existing lease management enhanced via recovery in executor)

8. **`src/daemon/router-service.ts`**
   - No changes (lease operations already idempotent)

## Error Scenarios Handled

### 1. Daemon Crash Recovery ✅

**Problem:** When the daemon restarts, running tasks and active sessions are left in inconsistent states.

**Solution:**
- `recoverInterruptedTasks()` now marks tasks/sessions as interrupted with structured context
- **NEW:** Cleans up stale local model leases held by interrupted sessions
- Persists lifecycle events for debugging
- Logs detailed recovery information

**Example:**
```typescript
// After daemon restart:
// - Tasks: status changed to 'failed' with reason="interrupted: daemon restarted"
// - Sessions: status changed to 'interrupted'
// - Leases: Released if held by interrupted sessions
// - Events: "task.failed" events persisted with recovery details
```

### 2. Git Operation Retry ✅

**Problem:** Transient git failures (timeout, network issues) cause worktree creation to fail.

**Solution:**
- `git()` function now retries transient failures with exponential backoff
- Retry on: timeout, connection errors, "temporarily unavailable"
- Configurable retry count (default: 3 attempts)
- Structured error logging for git failures

**Example:**
```typescript
// Worktree creation with retry
const worktreeInfo = await withRetry(
  () => createTaskWorktree(projectPath, task.id, title),
  { maxAttempts: 3, baseDelayMs: 200 }
);
```

### 3. Network Failure Handling ✅

**Problem:** Network issues (OpenCode unavailable, provider errors) cause immediate failures.

**Solution:**
- `createNetworkError()` marks errors as retryable with suggested delays
- CLI requests have 30-second timeout
- User-friendly error messages with actionable suggestions

**Example CLI Output:**
```
Error: Cannot connect to Quarterdeck daemon
Details: connect ECONNREFUSED 127.0.0.1:4097
Hint: Start the daemon with 'agentos daemon' or check if it's running on port 4097
```

### 4. Task Recovery After Interruptions ✅

**Problem:** Interrupted tasks cannot be easily retried.

**Solution:**
- `retryTask()` in task-service resets failed/cancelled/interrupted tasks to queued
- Structured result data includes recovery timestamp and interrupted session IDs
- UI can expose retry functionality for interrupted tasks

### 5. Local Model Lease Recovery ✅

**Problem:** After daemon crash, local model leases remain held, blocking new sessions.

**Solution:**
- **NEW:** `cleanupStaleLeases()` in executor.ts releases leases held by interrupted sessions
- Automatic cleanup during `recoverInterruptedTasks()`
- Allows other sessions to acquire previously-held leases

### 6. Enhanced Error Messages ✅

**Problem:** Users see cryptic error codes without guidance.

**Solution:**
- `formatErrorForUser()` provides human-readable messages + suggestions
- Categorized errors (network, git, task, lease, database, validation)
- Actionable hints based on error type

**Error Categories:**
- `network`: Connection issues (retryable)
- `git`: Git operations (retryable for transient failures)
- `task`: Task execution (retryable)
- `lease`: Lease conflicts (manual resolution needed)
- `database`: Database errors
- `validation`: Input validation errors

### 7. Structured Error Logging ✅

**Problem:** Debugging requires parsing unstructured logs.

**Solution:**
- `logError()` wrapper with structured context
- Includes category, code, retryable flag
- Consistent logging across all components

**Example:**
```json
{
  "level": "error",
  "scope": "executor",
  "code": "task.execution_failed",
  "message": "Task execution threw an error",
  "data": {
    "taskID": "abc123",
    "sessionID": "ses456",
    "category": "network",
    "code": "network_unreachable",
    "retryable": true
  }
}
```

### 8. Health Check Endpoints ✅

**Problem:** No monitoring for daemon health.

**Solution:**
- **Enhanced `/api/health`:**
  - Component checks (database, tasks, models, leases)
  - Overall status: ok/degraded/unhealthy
  - Uptime, version, PID

- **NEW `/api/health/detailed`:**
  - Comprehensive diagnostics
  - Task/session metrics
  - Stuck task detection (running > 2x timeout)
  - Active lease count
  - Model cooldown/issue counts
  - Issue list with severity

**Example Response:**
```json
{
  "status": "degraded",
  "version": "0.5.2",
  "uptime": 3600000,
  "checks": {
    "database": { "status": "ok" },
    "tasks": { "status": "ok", "message": "running: 2, queued: 5" },
    "models": { "status": "degraded", "message": "active cooldowns: 1, active issues: 1" },
    "leases": { "status": "ok", "message": "active: 3" }
  },
  "metrics": {
    "tasks": { "running": 2, "queued": 5, "completed": 100 },
    "sessions": { "active": 3, "completed": 95 }
  },
  "issues": [
    { "code": "MODEL_ISSUES", "message": "1 active model issue(s)", "severity": "warning" }
  ]
}
```

## Retry Configuration

### Exponential Backoff with Jitter

```typescript
interface RetryOptions {
  maxAttempts?: number;      // Default: 3
  baseDelayMs?: number;      // Default: 100ms
  maxDelayMs?: number;       // Default: 30000ms (30s)
  multiplier?: number;       // Default: 2 (exponential)
  retryableCodes?: string[]; // Error codes to retry
  shouldRetry?: (error, attempt) => boolean;
  onRetry?: (error, attempt, delayMs) => void;
  logger?: Logger;
}
```

### Default Retryable Errors

- `network_unreachable`
- `timeout`
- `rate_limited`
- `service_unavailable`
- `connection_reset`
- `econnrefused`
- `econnreset`
- `etimedout`

## Testing

All changes pass:
- ✅ `npm run typecheck` - TypeScript compilation
- ✅ `npm run test:unit` - 569 tests pass (63 skipped)
- ✅ New tests in `tests/unit/daemon/error-handling.test.ts`

## Backward Compatibility

All changes are backward compatible:
- Existing APIs unchanged (only enhanced)
- No breaking changes to task-service or executor interfaces
- Graceful degradation when features unavailable
- Optional retry logic (doesn't break existing flows)

## Usage Examples

### Error Handling in Code

```typescript
import { withRetry, createNetworkError, QuarterdeckError } from "./error-handling.js";

// Retry a network call
const result = await withRetry(
  async () => await fetchService(),
  {
    maxAttempts: 3,
    shouldRetry: (error) => error instanceof QuarterdeckError && error.retryable,
  }
);

// Throw structured error
if (!connected) {
  throw createNetworkError("Service unavailable", { url });
}
```

### CLI Error Experience

**Before:**
```json
{ "error": "daemon_unreachable", "message": "...", "url": "http://..." }
```

**After:**
```
Error: Cannot connect to Quarterdeck daemon
Details: connect ECONNREFUSED 127.0.0.1:4097
Hint: Start the daemon with 'agentos daemon' or check if it's running on port 4097
```

### Health Check Integration

```bash
# Basic health check
curl http://localhost:4097/api/health

# Detailed diagnostics for monitoring
curl http://localhost:4097/api/health/detailed
```

## Next Steps

Potential future enhancements:

1. **Circuit Breaker Pattern**: Prevent cascading failures when a service is consistently failing
2. **Dead Letter Queue**: Persist failed tasks for manual review/retry
3. **Alerting**: Integrate with monitoring systems (Prometheus, Grafana)
4. **Automatic Task Recovery**: Retry failed tasks based on error type
5. **Graceful Shutdown**: Complete in-flight tasks before shutdown
6. **Distributed Tracing**: Track requests across components
