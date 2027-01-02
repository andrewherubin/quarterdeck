# Task Timeout Configuration

## Overview

Quarterdeck tasks have a configurable timeout to prevent runaway agent processes from consuming unlimited tokens while still allowing complex, long-running tasks to complete.

## Default Behavior

- **Default timeout:** 30 minutes (1,800,000 ms)
- **Minimum timeout:** 5 minutes (300,000 ms)
- **Maximum timeout:** 4 hours (14,400,000 ms)

## Configuration Options

### 1. Dashboard/API (Recommended)

Configure timeout through the settings API:

```bash
curl -X PUT http://127.0.0.1:4097/api/settings \
  -H "content-type: application/json" \
  -d '{"taskTimeoutMs": 7200000}'
```

This sets the timeout to 2 hours. The value is persisted in SQLite and survives daemon restarts.

### 2. Environment Variable (Override)

Set `QUARTERDECK_TASK_TIMEOUT_MS` to override the persisted setting:

```bash
export QUARTERDECK_TASK_TIMEOUT_MS=7200000
```

Environment variable takes precedence over the dashboard setting.

### 3. Executor Options (Programmatic)

When creating an executor programmatically:

```typescript
const executor = new Executor(db, {
  timeoutMs: 7200000, // 2 hours
});
```

## Timeout Hierarchy

1. **Environment variable** (`QUARTERDECK_TASK_TIMEOUT_MS`) - highest priority
2. **Settings service** (`taskTimeoutMs` in SQLite)
3. **Executor options** (constructor parameter)
4. **Default** (30 minutes)

## Warning Checkpoints

The daemon logs warnings at:
- 80% of timeout duration
- 90% of timeout duration
- 95% of timeout duration

This allows you to monitor long-running tasks and intervene if needed.

## When Tasks Timeout

When a task reaches its timeout:
1. The OpenCode process is terminated (including child processes)
2. Task status is marked as `failed` with `timedOut: true`
3. An error is logged with details about the timeout
4. The session is marked as failed in the database

## Best Practices

### For Complex Tasks
- **2-4 hours:** Large refactors, comprehensive test suites, multi-file features
- **1-2 hours:** Medium features, integration work, documentation passes
- **30-60 minutes:** Standard development tasks (default is good)

### For Quick Tasks
- **5-15 minutes:** Quick fixes, reviews, analysis tasks (use delegation)

### Monitoring
- Watch the daemon logs for timeout warnings
- Use task delegation to break large tasks into smaller, manageable pieces
- Set appropriate timeouts based on task complexity

## Example: Setting Timeout for Different Workloads

```bash
# Quick reviews and analysis (15 minutes)
curl -X PUT http://127.0.0.1:4097/api/settings \
  -d '{"taskTimeoutMs": 900000}'

# Standard development (1 hour)
curl -X PUT http://127.0.0.1:4097/api/settings \
  -d '{"taskTimeoutMs": 3600000}'

# Large refactors (3 hours)
curl -X PUT http://127.0.0.1:4097/api/settings \
  -d '{"taskTimeoutMs": 10800000}'
```

## Safety Clamps

Values outside the 5-minute to 4-hour range are automatically clamped:
- Values below 5 minutes → set to 5 minutes
- Values above 4 hours → set to 4 hours
- Invalid values → fall back to default (30 minutes)

This prevents accidental misconfiguration that could lead to runaway costs or tasks that timeout too quickly.
