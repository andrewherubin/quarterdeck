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
- [x] **Auto-recovery**: Release stale local-model leases and recover interrupted tasks/sessions on startup
- [x] **Health checks**: Detailed `/api/health` component checks and `/api/health/detailed` monitoring endpoint

### 2.2 Task Execution
- [x] **Idempotent retries**: Transient git/runner failures retried with exponential backoff; failed tasks can be retried
- [x] **Task timeout enforcement**: Hard limits prevent runaway agents (with 80/90/95% warnings)
- [ ] **Checkpointing**: Save progress mid-task for resume after crashes

### 2.3 User Feedback
- [x] **Clear error messages**: CLI shows actionable hints instead of raw JSON for network/git/validation errors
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
- [x] **Performance profiling**: Slow-operation timing for routing, token estimation, metrics, and git commands

### 3.3 Diagnostics
- [ ] **System health report**: Generate diagnostic bundle for support
- [ ] **Self-test command**: `agentos diagnose` validates installation
- [ ] **Crash reporting**: Opt-in error telemetry

---

## Phase 4: Performance Optimization

**Goal:** Scale to larger workloads without degradation.

### 4.1 Database Performance
- [x] **Query optimization**: Indexes on `model_calls`, `decisions`, `cooldowns`, and `usage_daily`
- [ ] **Connection pooling**: Prevent SQLite lock contention
- [ ] **Archival strategy**: Move old data to cold storage automatically

### 4.2 Memory Management
- [ ] **Stream large responses**: Don't buffer entire log exports in memory
- [x] **Cache invalidation**: LRU caches for token estimation and model flags; TTL cache for worktree listings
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
- [x] **Troubleshooting guide**: Common issues and solutions (`docs/TROUBLESHOOTING.md`)
- [x] **Changelog & performance notes**: `docs/CHANGELOG.md`, `docs/PERFORMANCE-OPTIMIZATIONS.md`, `docs/GIT-WORKTREE-RELIABILITY.md`

### 5.2 Testing
- [ ] **E2E test suite**: Full workflow tests with mocked providers
- [ ] **Performance tests**: Load testing for UI and API
- [x] **Regression tests**: Explicit timeouts and git edge cases prevent flaky responsiveness failures

### 5.3 Tooling
- [ ] **Dev commands**: `npm run dev:ui`, `npm run dev:daemon` with hot reload
- [ ] **Debugging tools**: Built-in profiler for routing decisions
- [ ] **Mock server**: Test UI without running full daemon

---

---

## Phase 6: Routing & Cost Intelligence

**Goal:** Make routing decisions smarter, measurable, and predictable in cost.

### 6.1 Routing Quality
- [ ] **Routing benchmarks**: Golden set of prompts scored against models to detect regressions
- [ ] **Outcome feedback loop**: Feed task success/failure and retries back into ranking weights
- [ ] **Provider failover**: Automatic failover to the next feasible candidate on provider outages
- [ ] **Routing explanation**: Show why a model was chosen (feasibility, tier, score, exclusions)
- [ ] **Per-project routing policy**: Allow project-level overrides (e.g. prefer subscription tier)

### 6.2 Cost Management
- [ ] **Cost forecasting**: Project spend from recent trend and warn before budget overruns
- [ ] **Budget guardrails per task/project**: Refuse or downgrade when a task would exceed its budget
- [ ] **Cost optimization suggestions**: Recommend cheaper feasible models for low-complexity work
- [ ] **Usage export**: CSV/JSON export for finance and chargeback reporting
- [ ] **Reported-vs-estimated cost reconciliation**: Track drift between estimated and provider-reported costs

### 6.3 Limits & Alerts Hardening
- [x] **Persistent cooldowns and issues**: Durable registry with expiry and resolution
- [ ] **Quota burn-rate alerts**: Warn when allowance consumption is ahead of schedule
- [ ] **Provider window calendar**: Visualize rolling and fixed rate-limit windows

---

## Phase 7: Orchestration & Agent Reliability

**Goal:** Make multi-agent work dependable, resumable, and easy to inspect.

### 7.1 Task Execution
- [ ] **Task templates**: Reusable definitions for bugfix, review, onboarding, and release tasks
- [ ] **Scheduled tasks**: Cron-style scheduling and recurring maintenance jobs
- [ ] **Checkpoint & resume**: Persist intermediate progress so interrupted tasks can continue
- [ ] **Task diff review**: Show changed files and commits per task in the dashboard
- [ ] **Sign-off workflow hardening**: Enforce approvals and surface pending sign-offs clearly

### 7.2 Agent Coordination
- [ ] **DAG visualization**: Show dependencies, parent/child links, and blocked tasks
- [ ] **Subagent budget propagation**: Pass remaining budget/timeout to child tasks
- [ ] **Conflict detection**: Warn when concurrent tasks touch the same files or branch
- [ ] **Follow-up continuity**: Preserve context reliably across follow-up tasks

### 7.3 Workspace & Git Lifecycle
- [x] **Worktree reliability**: Timeouts, caching, retries, and `GIT_TERMINAL_PROMPT=0`
- [ ] **Worktree quotas & auto-cleanup policy**: Cap worktrees and prune oldest idle ones
- [ ] **Branch naming & collision handling**: Deterministic branch names with conflict resolution
- [ ] **Git remote authentication guidance**: Clear errors and docs when push/fetch auth fails

---

## Phase 8: Security, Privacy & Data Safety

**Goal:** Protect local data and make the daemon safe to run unattended.

### 8.1 Access Control
- [ ] **Token rotation and scoping**: Rotate daemon auth token; scope API tokens for CLI/plugin
- [ ] **Loopback-only enforcement tests**: Verify non-loopback binding is refused by default
- [ ] **Desktop IPC validation**: Audit Electron preload/IPC surface for unsafe channels

### 8.2 Data Protection
- [ ] **Secret redaction in logs**: Scrub API keys/tokens before writing or exporting logs
- [ ] **Log retention enforcement**: Verify retention cleanup runs and reports failures
- [ ] **Encrypted backup/restore**: Export and restore SQLite state safely
- [ ] **Database integrity checks**: Startup integrity check plus repair guidance

### 8.3 Supply Chain
- [ ] **Dependency audit in CI**: Automated vulnerability and outdated-dependency checks
- [ ] **SBOM**: Generate software bill of materials per release
- [ ] **Signed releases**: Verify installer and update artifacts before in-place install

---

## Phase 9: Platform & Extensibility

**Goal:** Grow beyond a single-machine Windows setup without losing local-first simplicity.

### 9.1 Extensibility
- [ ] **Stable plugin API**: Documented hooks/tools contract with versioning
- [ ] **Custom tools registry**: Install and manage user tools from the dashboard
- [ ] **Webhook/event bus**: Emit task, alert, and usage events to external systems
- [ ] **Notification channels**: Discord, Slack, ntfy, email, and desktop preferences

### 9.2 Cross-platform & Packaging
- [ ] **macOS and Linux packaging**: Build, sign, and document desktop releases
- [ ] **Portable mode**: Run daemon from a directory with no installer
- [ ] **Bundled node freshness**: Automated update path for the bundled runtime
- [ ] **Multi-user / workspace support**: Isolated workspaces for shared installs

---

## Phase 10: Product Experience & UX

**Goal:** Reduce time-to-first-value and make the platform pleasant to operate.

### 10.1 Onboarding
- [ ] **First-run wizard**: Connect provider, pick defaults, create first project
- [ ] **Guided project onboarding**: Surface `AGENTS.md`/skills gaps with one-click fixes
- [ ] **Sample tasks**: Ready-to-run examples that demonstrate routing and orchestration

### 10.2 Dashboard & Desktop
- [ ] **Accessibility pass**: Keyboard navigation, focus states, contrast
- [ ] **Responsive layout**: Usable on smaller windows and tablets
- [ ] **Empty/error/loading states**: Consistent across every page
- [ ] **Desktop tray & quick actions**: Start/stop tasks and see status without opening the app

### 10.3 CLI Ergonomics
- [ ] **Shell completions**: Bash/PowerShell/Zsh completions for `agentos`
- [ ] **JSON output everywhere**: `--json` flag for scriptable commands
- [ ] **`agentos diagnose`**: Validate install, ports, git, and provider connectivity

---

## Maintenance & Technical Debt

Cross-cutting hygiene that keeps the above phases cheap to deliver.

- [x] **Coverage threshold enforcement**: 95% lines/statements/functions/branches
- [x] **Flaky test elimination**: Explicit timeouts for git/network tests; deterministic mocks
- [ ] **Lint/format pipeline**: ESLint + Prettier in CI
- [ ] **Dependency update cadence**: Monthly major review, automated patch updates
- [ ] **Integration test stability**: Keep `test:integration` green in CI with opencode CLI
- [ ] **Dead code and unused export audit**
- [ ] **Windows path/permission edge cases**: Document and test common failure modes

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
| Unit test pass rate | 95%+ | 575/575 non-skipped passing (43 suites) | ✅ |
| Routing decision latency | < 100ms | slow-op logging threshold 20ms; measure via logs | 📊 |
| Git operation success rate | 99%+ | retries + timeouts; measure via logs | 📊 |
| Budget overrun incidents | 0 | TBD | 📊 |
| Secret leaks in logs/exports | 0 | TBD | 📊 |
| Time to first task (new install) | < 5 min | TBD | 📊 |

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
