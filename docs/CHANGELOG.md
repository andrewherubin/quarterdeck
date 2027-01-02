# Quarterdeck Changelog

All notable changes to Quarterdeck are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Configurable task timeout with safety clamps (#69)
- Timeout warnings at 80%, 90%, 95% thresholds (#68)
- `platform_check_ci` tool for checking CI workflow status

### Changed
- Improved test coverage requirements and configuration (#67)

### Fixed
- Orchestrator agents not creating subagents (#71)
- Bug fix tasks now include tests to confirm behavior (#70)

---

## [0.5.2] - 2027-01-02

### Added
- Comprehensive project roadmap (ROADMAP.md)
- UI responsiveness improvements for Logs and Agents pages
- Task retry CLI command (`agentos task retry <id>`)
- Improved retry event logging with attempt, timing, and error details

### Changed
- Removed `--standalone` flag to enable plugin loading for subagent orchestration
- Improved test coverage configuration and requirements

### Fixed
- Quick agent unable to edit files (#64)
- Latest version of Quarterdeck won't open (#59)
- Windows app renderer crash after reboot (#56)
- Canonicalize project paths to prevent double `.quarterdeck/worktrees` paths (#55)
- Follow-up tasks blocked while parent is running (#53)
- Schema validation failed error after credit exhaustion (#49)

---

## [0.5.1] - 2027-01-01

### Added
- Single source of truth for agent profiles (#51)
- Agent profiles now synchronize between Quarterdeck and OpenCode automatically

### Changed
- Route multi-part requests to orchestrator for proper task decomposition (#48)
- Improved agent interface clarity and organization (#47)

### Fixed
- Sync & clean worktrees now correctly handles path separators on Windows (#46)
- Recenter main worktree to base branch and show default branch in projects page (#45)

---

## [0.5.0] - 2026-12-31

### Added
- Performance optimizations: context budget, earlier compaction, cheaper tiers (#44)
- Snappier dashboard with visual overhaul (#43)
- Agents org chart, project onboarding, GitHub integration (#40)

### Changed
- Clear stale task worktrees even with uncommitted changes (#42)
- Fold task worktrees under their parent project (#41)

### Fixed
- Follow-ups continue their session (not subagents); dashboard cleanup (#39)
- Stop free models outranking subscriber's opencode-go capacity (#38)
- Stop agents timing out when the free-tier bucket is exhausted (#37)

---

## [0.4.5] - 2026-12-30

### Added
- CI integration: run unit coverage and integration tests in CI (#34, #35)
- GitHub Actions CI, CODEOWNERS, and dev worktree helper (#23)

### Changed
- De-duplicate coverage config keys in vitest.config.ts (#36)

### Fixed
- Resolve daemon startup race and add regression-test coverage (#33)
- Executor concurrency, stale worktree cleanup, and PR link navigation (#32)

---

## [0.4.4] - 2026-12-29

### Added
- Rank free vs subscription models on capability and add per-kind stickiness (#31)

### Fixed
- Ensure sessionID starts with 'ses' prefix for OpenCode V2 compatibility (#30)
- Sanitize task worktree branch names (#29)

---

## [0.4.3] - 2026-12-28

### Added
- Isolated worktree and PR guidance for agent git coordination (#28)
- Visual-first dashboard with git worktree tree view (#27)

### Fixed
- Avoid misclassifying parent sessions as subagents (#26)

---

## [0.4.2] - 2026-12-27

### Added
- Overhaul agents UI with session follow-ups (#24)

### Fixed
- Correct tier categorization and overhaul metrics dashboard (#25)

---

## [0.4.1] - 2026-12-26

### Fixed
- Fully disable local LLM with no UI toggle
- Disable local LLM by default with settings toggle and fix updater versioning

---

## [0.4.0] - 2026-12-25

### Added
- Durable structured logs and log-driven agent bugfix PRs
- In-place updates for desktop app

### Fixed
- Metrics not populating correctly
- Safe git sync and prune for projects
- Improve auto-routing, orchestration prompts, and dashboard UX
- Auto-discover local LM Studio model and sync daemon settings
- Show app icon in desktop tray
- App icon in desktop tray
- Local model context window auto-detection

---

## [0.3.0] - 2026-12-24

### Added
- Allow projectless runs and add general agent
- Isolate task execution in git worktrees and auto-select agents

### Fixed
- Legacy home migration (AGENT_PLATFORM_HOME no longer shadows old data dir)
- Rebrand to Quarterdeck with new logo; fix agent prompting

---

## [0.2.0] - 2026-12-23

### Added
- Initial public release with core features:
  - Smart routing across local/free/subscription/paid tiers
  - Usage & cost tracking
  - Limits & alerts
  - Task orchestration
  - Dashboard UI
  - Desktop app

---

## Breaking Changes

### v0.5.2
- Removed `--standalone` flag from CLI; plugin loading is now always enabled for subagent orchestration

### v0.4.1
- Local LLM is now disabled by default; must be explicitly enabled in settings

### v0.3.0
- `AGENT_PLATFORM_HOME` no longer shadows old data directory; legacy users may need to migrate data

---

## Version History

| Version | Release Date | Key Highlights |
|---------|--------------|----------------|
| 0.5.2   | 2027-01-02   | Roadmap, task timeout, subagent fixes |
| 0.5.1   | 2027-01-01   | Agent profiles sync, UI improvements |
| 0.5.0   | 2026-12-31   | Performance optimizations, dashboard overhaul |
| 0.4.5   | 2026-12-30   | CI integration, daemon race fix |
| 0.4.4   | 2026-12-29   | Model ranking improvements |
| 0.4.3   | 2026-12-28   | Worktree isolation, git coordination |
| 0.4.2   | 2026-12-27   | Agents UI overhaul |
| 0.4.1   | 2026-12-26   | Local LLM defaults |
| 0.4.0   | 2026-12-25   | Durable logs, bugfix workflow |
| 0.3.0   | 2026-12-24   | Projectless runs, worktree isolation |
| 0.2.0   | 2026-12-23   | Initial release |
