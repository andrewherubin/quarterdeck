# Quarterdeck Roadmap

**Version:** 0.5.2 (Current)  
**Last Updated:** January 2027  
**Status:** Active Development

---

## Executive Summary

Quarterdeck is a self-hosted agent command center built on OpenCode V2, providing smart model routing, usage/cost tracking, task orchestration, and a live dashboard. The platform focuses on **stability**, **responsiveness**, and **local-first** operation with cloud fallback.

### Core Value Proposition
- **Smart Routing**: Automatic model selection (local → free → subscription → paid) based on request size, task type, and constraints
- **Usage & Cost Tracking**: Real-time tokens, cached tokens, estimated/reported cost per task/agent/model
- **Limits & Alerts**: OpenCode Go allowance monitoring, budgets, provider windows, desktop notifications
- **Task Orchestration**: Multi-agent workflows with dependency management, git guardrails, and sign-off approval
- **Dashboard**: Live activity feed, usage analytics, task management at `http://127.0.0.1:4097`
- **Desktop App**: Electron shell with auto-start on login, in-place updates, daemon management

---

## Current Status (v0.5.2)

### ✅ Implemented Features

| Component | Status | Notes |
|-----------|--------|-------|
| **Core Router** | ✅ Complete | Tier-based routing (local→free→subscription→paid), feasibility checks, manual model pinning |
| **Daemon** | ✅ Complete | SQLite persistence, HTTP API, task orchestration, notifications, dashboard hosting |
| **Plugin** | ✅ Complete | `session.context` routing, telemetry capture, task executor, platform tools, agent profiles |
| **CLI** | ✅ Complete | `agentos` commands for daemon, tasks, usage, limits, models, bugfix workflow |
| **Dashboard** | ✅ Complete | React + Vite SPA with live SSE updates, 8 pages (overview, activity, tasks, usage, limits, models, issues, settings) |
| **Desktop App** | ✅ Complete | Electron shell, auto-start, in-place updates, daemon lifecycle management |
| **Task Orchestration** | ✅ Complete | Task DAG, delegate/wait/finish tools, git guardrails, sign-off approval |
| **Usage Tracking** | ✅ Complete | Per-call metrics, rollups, cost estimation, budget monitoring |
| **Limits Monitoring** | ✅ Complete | OpenCode Go allowance, provider rate limits, alert thresholds |
| **Durable Logs** | ✅ Complete | JSONL logs, export, bugfix workflow with agent PR creation |
| **Git Worktrees** | ✅ Implemented | Isolated worktrees per task, auto-pruning, hygiene sync |
| **Agent Profiles** | ✅ Complete | 6 profiles (orchestrator, coder, explorer, reviewer, quick, general) |
| **Skills System** | ✅ Complete | 8 skills loaded on demand (orchestration, routing, bugfix, etc.) |

### ⚠️ Known Issues & Technical Debt

| Issue | Severity | Status |
|-------|----------|--------|
| **22 Failing Unit Tests** | 🔴 Critical | In Progress - Test infrastructure fixes needed |
| **Git Worktree Timeouts** | 🟡 High | In Progress - Windows git operations slow/unreliable |
| **Static File Serving Bugs** | 🟡 High | In Progress - Mock response stream interface issues |
| **GitHub Service Timeouts** | 🟡 Medium | In Progress - REST fallback needs network mocking |
| **Local LLM Test Timeouts** | 🟡 Medium | In Progress - Binary spawning issues |
| **Executor Test Flakiness** | 🟡 Medium | In Progress - Worktree isolation race conditions |
| **Dashboard Build Serving** | 🟢 Low | Pending - Static root detection needs improvement |

### 📊 Test Coverage Status

- **Total Tests:** 610
- **Passing:** 525 (86%)
- **Failing:** 22 (4%)
- **Skipped:** 63 (10%)
- **Target:** 95% pass rate
- **Coverage Threshold:** 95% all categories (lines, statements, functions, branches)

---

## Improvement Priorities (Q1 2027)

### 🔴 P0: Stability & Reliability (Current Focus)

**Goal:** Achieve 95%+ test pass rate and resolve critical stability issues.

#### 1. Test Stability Fixes
- **Owner:** Test Infrastructure Team
- **ETA:** Week 1-2
- **Tasks:**
  - Fix `static.test.ts` mock response stream interface (12 failures)
  - Fix git worktree service timeouts (2 failures)
  - Fix git worktree list timeouts (2 failures)
  - Fix executor test timeouts (4 failures)
  - Fix github service timeout (1 failure)
  - Fix local LLM test timeout (1 failure)
- **Deliverables:** All tests passing, coverage thresholds met
- **Files:** `tests/unit/daemon/static.test.ts`, `src/daemon/static.ts`, `tests/unit/daemon/git-worktree-*.test.ts`

#### 2. Git Worktree Reliability
- **Owner:** Platform Team
- **ETA:** Week 2-3
- **Tasks:**
  - Add proper timeouts to git commands
  - Improve error handling for git operations
  - Optimize repeated git calls with caching
  - Add better logging for debugging
  - Ensure worktree cleanup is reliable
- **Deliverables:** No git-related test timeouts, production reliability improved
- **Files:** `src/daemon/git-worktree-service.ts`, `src/daemon/git-worktree-list.ts`

#### 3. Error Handling & Recovery
- **Owner:** Platform Team
- **ETA:** Week 3-4
- **Tasks:**
  - Improve daemon crash recovery (task state, leases)
  - Add retry logic with exponential backoff
  - Enhance error messages in CLI and dashboard
  - Ensure lease cleanup on restart
  - Add recovery for interrupted tasks
- **Deliverables:** Robust error handling, graceful degradation
- **Files:** `src/daemon/executor.ts`, `src/daemon/main.ts`, `src/daemon/task-service.ts`

### 🟡 P1: Performance & Responsiveness

**Goal:** Optimize routing decisions and dashboard responsiveness.

#### 4. Routing Performance Optimization
- **Owner:** Core Team
- **ETA:** Week 4-5
- **Tasks:**
  - Profile routing decision pipeline
  - Optimize token estimation algorithm
  - Add caching for model inventory and health checks
  - Optimize SQLite queries for metrics
  - Improve dashboard SSE update efficiency
- **Deliverables:** <100ms routing decisions, <1s dashboard updates
- **Files:** `src/core/estimate.ts`, `src/core/ranking.ts`, `src/daemon/metrics-service.ts`

#### 5. Dashboard UI Improvements
- **Owner:** UI Team
- **ETA:** Week 5-6
- **Tasks:**
  - Fix static file serving bugs
  - Improve build artifact serving
  - Add loading states and error boundaries
  - Optimize re-renders and SSE handling
  - Add performance monitoring
- **Deliverables:** Fast, responsive dashboard with no serving errors
- **Files:** `src/daemon/static.ts`, `ui/src/`

### 🟢 P2: Feature Enhancements

**Goal:** Add high-value features based on user feedback.

#### 6. Enhanced Usage Analytics
- **Owner:** Platform Team
- **ETA:** Week 6-8
- **Tasks:**
  - Add per-model performance tracking
  - Implement success/failure rate analytics
  - Create cost optimization recommendations
  - Add comparative model analysis
  - Export advanced reports (CSV, JSON)
- **Deliverables:** Rich analytics dashboard, actionable insights
- **Files:** `src/daemon/metrics-service.ts`, `ui/src/pages/Usage.tsx`

#### 7. Notification System Enhancements
- **Owner:** Platform Team
- **ETA:** Week 8-10
- **Tasks:**
  - Add webhook integrations (Discord, Slack, ntfy)
  - Improve desktop notifications
  - Add notification preferences UI
  - Implement alert deduplication
  - Add notification history
- **Deliverables:** Multi-channel notifications, user preferences
- **Files:** `src/daemon/notifications.ts`, `ui/src/pages/Settings.tsx`

#### 8. Advanced Task Orchestration
- **Owner:** Platform Team
- **ETA:** Week 10-12
- **Tasks:**
  - Add task templates for common workflows
  - Implement task scheduling (cron-like)
  - Add task dependency visualization
  - Improve follow-up task handling
  - Add task result comparison
- **Deliverables:** Flexible task management, automation capabilities
- **Files:** `src/daemon/task-service.ts`, `ui/src/pages/Tasks.tsx`

### 🔵 P3: Long-term Vision

**Goal:** Strategic improvements for platform maturity.

#### 9. Multi-User Support
- **ETA:** Q2 2027
- **Scope:** User authentication, role-based access, shared workspaces

#### 10. Plugin Ecosystem
- **ETA:** Q3 2027
- **Scope:** Third-party plugins, marketplace, extension API

#### 11. Cloud Sync (Optional)
- **ETA:** Q4 2027
- **Scope:** Encrypted backup, multi-device sync, disaster recovery

---

## Implementation Phases (from DESIGN.md)

| Phase | Scope | Status | Notes |
|-------|-------|--------|-------|
| **Phase 0** | Repo scaffold, build/test/CI | ✅ Complete | Core types, smart-router tests ported |
| **Phase 1** | Core router v2 | ✅ Complete | Feasibility, tier order, estimator, decisions |
| **Phase 2** | Daemon + SQLite + API + plugin bridge | ✅ Complete | Auto-start, auth, SSE, local leases |
| **Phase 3** | Plugin router v2 | ✅ Complete | Per-request routing, rejection, telemetry |
| **Phase 4** | Usage manager | ✅ Complete | Full metrics, budgets, limits polling, alerts |
| **Phase 5** | Slim context | ✅ Complete | Agent profiles, skills extraction, telemetry |
| **Phase 6** | Dashboard UI | ✅ Complete | 8 pages implemented |
| **Phase 7** | Orchestration engine | ✅ Complete | Tasks/DAG, handoff, platform tools, git guardrails |
| **Phase 8** | Hardening | 🟡 In Progress | Crash recovery, E2E suite, docs, export/retention |

---

## Technical Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                     OpenCode V2 (Backend)                        │
│  Model inventory, providers, inference, tool execution          │
└───────────────────────┬─────────────────────────────────────────┘
                        │ loopback HTTP + SSE
┌───────────────────────▼─────────────────────────────────────────┐
│                  Quarterdeck Daemon (Node 24)                    │
│  ┌─────────────┐ ┌──────────────┐ ┌──────────────────────────┐ │
│  │ Task Orch.  │ │ Usage Mgr    │ │ Router Services          │ │
│  │ Scheduler   │ │ Costs/Limits │ │ Cooldowns/Issues/Leases  │ │
│  └──────┬──────┘ └──────┬───────┘ └──────────┬───────────────┘ │
│         │               │                      │                 │
│  ┌──────▼───────────────▼──────────────────────▼──────────────┐ │
│  │                  SQLite (WAL) + Migrations                  │ │
│  └─────────────────────────────────────────────────────────────┘ │
│  ┌─────────────────────┐ ┌──────────────────────────────────┐   │
│  │ Dashboard SPA + SSE │ │ Notifications (toast/webhook)    │   │
│  └─────────────────────┘ └──────────────────────────────────┘   │
└───────────────────────┬─────────────────────────────────────────┘
                        │ HTTP API
┌───────────────────────▼─────────────────────────────────────────┐
│                    Quarterdeck Plugin                            │
│  session.context routing, telemetry, task executor, tools       │
└─────────────────────────────────────────────────────────────────┘

┌───────────────────────┐     ┌──────────────────────────────────┐
│   agentos CLI         │     │  Desktop App (Electron)          │
│  Task handoff, usage  │     │  Auto-start, updates, UI         │
└───────────────────────┘     └──────────────────────────────────┘
```

---

## Success Metrics

| Metric | Current | Target | Timeline |
|--------|---------|--------|----------|
| **Test Pass Rate** | 86% | 95%+ | Week 2 |
| **Test Coverage** | ~85% | 95%+ | Week 2 |
| **Routing Latency** | ~200ms | <100ms | Week 5 |
| **Dashboard Load** | ~2s | <1s | Week 6 |
| **Git Operation Success** | ~90% | 99%+ | Week 3 |
| **Daemon Uptime** | ~95% | 99.9% | Week 4 |
| **Task Success Rate** | ~85% | 95%+ | Week 4 |

---

## How to Contribute

### For Developers
1. **Isolated Worktrees:** Use `node scripts/dev-worktree.mjs <feature>` for all development
2. **Test First:** Write tests before features, maintain 95%+ coverage
3. **Small PRs:** Keep changes focused and reviewable
4. **Documentation:** Update docs when behavior changes

### For Users
1. **Report Bugs:** Use `agentos bugfix` command or dashboard Logs page
2. **Feature Requests:** Open GitHub issues with use cases
3. **Feedback:** Share experience with routing, orchestration, dashboard

---

## Contact & Resources

- **Repository:** `andrewherubin/quarterdeck`
- **Dashboard:** `http://127.0.0.1:4097`
- **Documentation:** `docs/` folder, `DESIGN.md`
- **CLI Help:** `agentos --help`

---

*This roadmap is living document. Last updated: January 2027*
