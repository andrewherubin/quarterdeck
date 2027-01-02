# Quarterdeck Project Roadmap

**Purpose:** This roadmap outlines priorities for improving Quarterdeck's stability, performance, and user experience. It focuses on delivering a reliable, responsive platform for agent orchestration.

**Last Updated:** January 2027

---

## 🎯 Overarching Goal: Greater Stability

Make Quarterdeck reliable and responsive for daily use. Prioritize:
- Fast, responsive UI even under load
- Minimal, focused defaults that users can expand
- Robust error handling and recovery
- Clear visibility into system state

---

## Phase 1: UI Responsiveness & Performance ✅ *In Progress*

**Goal:** Fix responsiveness issues in Agents and Logs sections.

### 1.1 Logs Page Improvements
- [x] **Minimal default view**: Show only last 50 records, error/warn levels only by default
- [x] **Lazy loading**: Load details on-demand, not upfront
- [x] **Reduced polling**: Increase polling interval from 10s to 30s for logs
- [ ] **Virtual scrolling**: For large log datasets (>1000 records)
- [ ] **Search indexing**: Server-side search instead of client-side filtering

### 1.2 Agents Page Improvements
- [ ] **Optimized task tree rendering**: Memoize nested subagent trees
- [ ] **Reduced event polling**: Increase from 3s to 10s for task events
- [ ] **Pagination**: Show recent 20 tasks, load more on demand
- [ ] **Stable task list**: Prevent re-renders when no meaningful changes

### 1.3 General UI Performance
- [ ] **SSE for live updates**: Replace polling with Server-Sent Events where possible
- [ ] **React.memo coverage**: Audit all components for unnecessary re-renders
- [ ] **Code splitting**: Lazy-load heavy pages (Metrics, Logs)

---

## Phase 2: Robust Error Handling & Recovery

**Goal:** Make failures recoverable and informative.

### 2.1 Daemon Resilience
- [ ] **Graceful degradation**: Continue operating when SQLite is locked
- [ ] **Auto-recovery**: Detect and repair corrupted state on startup
- [ ] **Health checks**: Expose detailed health endpoints for monitoring

### 2.2 Task Execution
- [ ] **Idempotent retries**: Ensure failed tasks can retry safely
- [ ] **Task timeout enforcement**: Hard limits prevent runaway agents
- [ ] **Checkpointing**: Save progress mid-task for resume after crashes

### 2.3 User Feedback
- [ ] **Clear error messages**: Replace stack traces with actionable guidance
- [ ] **Retry suggestions**: UI offers retry/cancel when tasks fail
- [ ] **Progress indicators**: Show what's happening during long operations

---

## Phase 3: Observability & Debugging

**Goal:** Make it easy to understand what's happening and why.

### 3.1 Enhanced Logging
- [ ] **Structured log queries**: Filter by task, session, agent in UI
- [ ] **Log correlation**: Link logs to specific tasks/sessions visually
- [ ] **Export automation**: One-click export for bug reports

### 3.2 Metrics & Monitoring
- [ ] **Real-time dashboard**: Live token/cost/routing decisions
- [ ] **Alerting rules**: Configurable thresholds for failures, costs, limits
- [ ] **Performance profiling**: Identify slow routes and queries

### 3.3 Diagnostics
- [ ] **System health report**: Generate diagnostic bundle for support
- [ ] **Self-test command**: `agentos diagnose` validates installation
- [ ] **Crash reporting**: Opt-in error telemetry

---

## Phase 4: Performance Optimization

**Goal:** Scale to larger workloads without degradation.

### 4.1 Database Performance
- [ ] **Query optimization**: Add indexes for common task/alert queries
- [ ] **Connection pooling**: Prevent SQLite lock contention
- [ ] **Archival strategy**: Move old data to cold storage automatically

### 4.2 Memory Management
- [ ] **Stream large responses**: Don't buffer entire log exports in memory
- [ ] **Cache invalidation**: Smart caching for model inventory, settings
- [ ] **Memory limits**: Prevent runaway memory growth in daemon

### 4.3 Build & Deployment
- [ ] **Faster builds**: Optimize esbuild configuration
- [ ] **Smaller bundles**: Tree-shaking, code splitting
- [ ] **Incremental updates**: Delta updates for desktop app

---

## Phase 5: Developer Experience

**Goal:** Make it easy to contribute and extend Quarterdeck.

### 5.1 Documentation
- [ ] **API reference**: OpenAPI spec for daemon endpoints
- [ ] **Plugin guide**: How to extend with custom tools
- [ ] **Troubleshooting guide**: Common issues and solutions

### 5.2 Testing
- [ ] **E2E test suite**: Full workflow tests with mocked providers
- [ ] **Performance tests**: Load testing for UI and API
- [ ] **Regression tests**: Catch responsiveness issues early

### 5.3 Tooling
- [ ] **Dev commands**: `npm run dev:ui`, `npm run dev:daemon` with hot reload
- [ ] **Debugging tools**: Built-in profiler for routing decisions
- [ ] **Mock server**: Test UI without running full daemon

---

## Feedback-Driven Improvements

### From User Feedback (January 2027)

1. **UI Responsiveness** (Agents & Logs sections)
   - Status: ✅ Partially addressed in Phase 1
   - Action: Reduced polling, minimal defaults, memoization

2. **Default Logs View** (Minimal, search on-demand)
   - Status: ✅ Implemented in Phase 1.1
   - Action: Default to 50 records, error/warn only, search is opt-in

---

## Success Metrics

| Metric | Target | Current | Status |
|--------|--------|---------|--------|
| Logs page load time | < 500ms | TBD | 📊 |
| Agents page re-render | < 100ms | TBD | 📊 |
| Task event polling overhead | < 5% CPU | TBD | 📊 |
| Daemon uptime | 99.9% | TBD | 📊 |
| User-reported bugs | < 5/month | TBD | 📊 |

---

## Prioritization Criteria

Features are prioritized based on:

1. **Impact on stability** - Does this prevent crashes or data loss?
2. **User experience** - Does this make daily use smoother?
3. **Performance** - Does this reduce latency or resource usage?
4. **Maintainability** - Does this reduce technical debt?
5. **Feedback-driven** - Was this requested by users?

---

## Contributing

To propose changes to this roadmap:
1. Open a GitHub issue with the `[ROADMAP]` label
2. Describe the problem and proposed solution
3. Include success metrics and testing approach
4. Discuss in weekly planning review

---

**Note:** This roadmap is a living document. Priorities may shift based on user feedback, technical constraints, and emerging requirements.
