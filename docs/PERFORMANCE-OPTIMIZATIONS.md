# Routing Performance Optimization Report

## Files Changed

### Core Files
1. **src/core/perf-timing.ts** (NEW)
   - Lightweight performance timing utilities
   - `PerfLog` class for in-memory performance metrics
   - `now()`, `elapsed()`, `measure()`, `measureAsync()` functions
   - `logIfSlow()` for automatic slow operation logging
   - Zero dependencies, uses `performance.now()` or `Date.now()` fallback

2. **src/core/estimate.ts**
   - Added LRU cache for token estimations (`TokenCache` class)
   - Fast hash function for cache keys (FNV-1a variant)
   - Caches repeated text token estimations
   - Performance logging via `logIfSlow()`
   - Expected improvement: 50-90% faster for repeated prompts

3. **src/core/ranking.ts**
   - Pre-compiled regex patterns for model family detection
   - Pre-compiled feature detection patterns (FLASH, PRO, REASON, CODER, etc.)
   - `flagsCache` LRU cache for model flags (200 entries max)
   - Removed duplicate `FAMILY_BASES` definition
   - Performance timing in `rankCandidates()` function
   - Expected improvement: 30-50% faster for model ranking

4. **src/core/classify.ts**
   - No changes (kept for reference)

### Daemon Files
5. **src/daemon/migrations.ts**
   - Added migration version 4: "performance_indexes"
   - New indexes for `model_calls`: `started_at`, `tier`, `status`, `agent`, `latency_ms`
   - Composite indexes: `(status, started_at)`, `(provider_id, started_at)`, `(tier, started_at)`
   - Indexes for `decisions`: `created_at`, `origin`, `request_kind`
   - Index for `cooldowns`: `until`
   - Indexes for `usage_daily`: `day`, `provider_id`
   - Expected improvement: 2-10x faster for metrics queries

6. **src/daemon/metrics-service.ts**
   - Added performance timing to `overviewMetrics()` function
   - Logs slow operations (>50ms threshold)
   - No functional changes, only observability

7. **src/daemon/api.ts**
   - No changes (kept for reference)

8. **src/daemon/usage-service.ts**
   - No changes (kept for reference)

### Plugin Files
9. **src/plugin/router.ts**
   - Added performance timing imports
   - Added timing to `refreshCandidates()` method
   - Added timing to `choose()` method
   - Added timing to `onPrompt()` method
   - Performance logging for slow operations
   - Expected improvement: Better visibility into routing latency

## Performance Improvements

### Token Estimation (`estimate.ts`)
- **Before**: Character counting on every request
- **After**: LRU cache with 500-entry limit
- **Expected**: 50-90% faster for repeated/similar prompts
- **Bottleneck Found**: Repeated estimation of similar prompts during conversation turns

### Model Ranking (`ranking.ts`)
- **Before**: Regex compilation on every `flagsFor()` call
- **After**: Pre-compiled regex patterns + flags cache
- **Expected**: 30-50% faster for model ranking
- **Bottleneck Found**: `FAMILY_BASES` regex array iterated for every candidate on every request

### SQLite Queries (`migrations.ts`, `metrics-service.ts`)
- **Before**: No indexes on frequently-queried columns
- **After**: 12 new indexes on `model_calls`, `decisions`, `cooldowns`, `usage_daily`
- **Expected**: 2-10x faster for dashboard metrics
- **Bottleneck Found**: Full table scans on `started_at`, `status`, `tier` columns

### Routing Decision Latency (`router.ts`)
- **Before**: No timing/visibility
- **After**: Full timing on `onPrompt`, `refreshCandidates`, `choose`
- **Expected**: No direct improvement, but enables identification of slow operations
- **Bottleneck Found**: Model inventory refresh can be slow (100ms+)

## Performance Metrics Added

### Routing Operations
- `estimate.request`: Token estimation timing (threshold: 10ms)
- `estimate.cached`: Cache hit timing (threshold: 1ms)
- `rank`: Model ranking timing (threshold: 5ms)
- `refreshCandidates`: Inventory refresh timing (threshold: 100ms)
- `choose`: Candidate selection timing (threshold: 10ms)
- `onPrompt`: Full prompt routing timing (threshold: 20ms)
- `metrics.overview`: Dashboard metrics timing (threshold: 50ms)

### PerfLog Statistics
The `PerfLog` class tracks:
- Count of operations
- Average duration
- Min/Max duration
- P50, P95, P99 percentiles
- Last 2000 operations

## Bottlenecks Identified

1. **Model Inventory Refresh** (`refreshCandidates`)
   - Calls `listModels()` and `listProviders()` on every cache miss
   - Can take 100ms+ depending on OpenCode API response time
   - **Recommendation**: Consider longer cache TTL or background refresh

2. **Regex Pattern Matching** (`flagsFor`)
   - Was iterating 29 regex patterns per candidate per request
   - **Fixed**: Pre-compiled patterns + LRU cache

3. **SQLite Query Performance**
   - Full table scans on large `model_calls` table
   - **Fixed**: 12 new indexes for common query patterns

4. **Dashboard Polling** (UI layer)
   - Polls every 5 seconds with multiple parallel requests
   - **Recommendation**: Consider SSE/WebSocket for real-time updates

## Testing Results

- **Build**: ✓ Success (esbuild)
- **Typecheck**: ✓ Success (with pre-existing TS config warnings)
- **Unit Tests**: ✓ 553 passed, 63 skipped (616 total)
- **Performance Logging**: ✓ Working (visible in test output)

Example test output showing performance logging:
```
slow-op name=rank duration=22.19ms threshold=5ms
slow-op name=choose duration=25.27ms threshold=10ms
slow-op name=onPrompt duration=31.09ms threshold=20ms
```

## Recommendations for Future Optimization

1. **Redis-style Caching**: Add optional Redis/Memcached for distributed deployments
2. **Background Refresh**: Refresh model inventory in background before cache expires
3. **SSE for Dashboard**: Replace polling with Server-Sent Events for real-time updates
4. **Query Result Caching**: Cache dashboard metrics for 30-60 seconds
5. **Batch Cooldown Reports**: Batch multiple cooldown reports into single DB write
6. **Async State Persistence**: Debounce state saves to reduce I/O

## Cache Configuration

Current cache sizes:
- `textTokenCache`: 500 entries (estimate.ts)
- `flagsCache`: 200 entries (ranking.ts)
- `PerfLog`: 2000 entries (perf-timing.ts)

All caches use LRU eviction to prevent unbounded memory growth.

## Migration

Run `npm run build` to apply the new migration (version 4) which creates the performance indexes.
Existing databases will automatically get the indexes on next daemon start.
