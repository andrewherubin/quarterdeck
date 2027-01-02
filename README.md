# quarterdeck

Self-hosted agent platform built on top of OpenCode V2.

- **Smart routing**: local for quick tasks, then free -> subscription -> local fallback -> paid for real work, based on the real request size
- **Usage & cost tracking**: tokens, cached tokens, estimated/reported cost, per task/agent/model
- **Limits & alerts**: OpenCode Go allowance, budgets, provider windows, desktop notifications
- **Standalone-first**: prompting and orchestration go through the platform; OpenCode is used as an execution backend when needed
- **Orchestration**: hand off work to agents that can spin up sub-agents (task DAG, sign-off)
- **Dashboard**: `http://127.0.0.1:4097`
- **Projects optional**: run the `general` agent without registering a project; project folders add repo context and onboarding
- **Durable logs & agent bugfixes**: JSONL logs for daemon, executor, plugin, and desktop; filter,
  export, or turn log evidence into an agent task that fixes the bug and opens a PR. See
  [docs/BUGFIX-WORKFLOW.md](docs/BUGFIX-WORKFLOW.md).
- **In-place updates**: the desktop app's Settings page downloads a new release and launches the NSIS
  installer silently (`/S --updated --force-run`), then restarts itself. No manual installer run needed.
- **Starts on login (Windows)**: the desktop app registers itself to launch at login and restarts the
  local daemon automatically if it exits unexpectedly, so the platform comes back after a reboot
  without a manual reinstall.

## Status

Active development. Core daemon, router, plugin integration, task orchestration, and a basic
dashboard are implemented. See [DESIGN.md](DESIGN.md).

**Current Version:** v0.5.2 (January 2027)

**Recent Improvements:**
- Comprehensive project roadmap ([ROADMAP.md](ROADMAP.md))
- Configurable task timeouts with safety clamps (#69)
- Task retry CLI command (`agentos task retry <id>`) (#61)
- Single source of truth for agent profiles (#51)
- Enhanced test coverage and configuration (#67)
- Bugfix workflow improvements with tests (#70)
- Orchestrator subagent fixes (#71)

See [CHANGELOG.md](docs/CHANGELOG.md) for full version history.

## Quick start (dev)

```sh
npm ci
npm run build
npm run daemon          # starts on 127.0.0.1:4097
npm run cli -- daemon status
```

Install the OpenCode plugin:

```sh
npm run install:plugin   # copies dist/plugin.js to ~/.config/opencode/plugins/agent-platform.js
```

Install agent profiles and skills (ensures OpenCode and Quarterdeck agents behave identically):

```sh
npm run install:config   # copies agents.jsonc, AGENTS.md, and skills to ~/.config/opencode/
```

Then restart OpenCode. The plugin auto-starts the daemon if it is not running.

## Configuration

Environment variables (prefix `SMART_ROUTER_` for router settings, `AGENT_PLATFORM_` for platform):

| Variable | Default | Description |
|----------|---------|-------------|
| `AGENT_PLATFORM_HOME` | OS app data dir | Platform data directory (db, auth token) |
| `AGENT_PLATFORM_PORT` | `4097` | Daemon listen port |
| `AGENT_PLATFORM_DB` | `<home>/platform.db` | SQLite database path |
| `AGENT_PLATFORM_URL` | `http://127.0.0.1:4097` | Daemon URL used by plugin/CLI |
| `SMART_ROUTER_LOCAL_FALLBACK` | `false` | (Advanced) Enable local LLM usage (LM Studio/Ollama). Disabled by default; not exposed in the UI. |
| `SMART_ROUTER_LOCAL_MODEL` | *(auto-detect)* | Pin a specific local model (LM Studio). Only used when local LLM usage is enabled. |
| `SMART_ROUTER_LMS_CONTEXT` | `0` (auto) | Local model context length cap for routing/loading; `0` uses the model's reported context |
| `SMART_ROUTER_ALLOW_PAID` | `true` | Allow paid models |
| `SMART_ROUTER_MANUAL_MODEL` | (none) | Pin a model for all requests |
| `QUARTERDECK_LOG_LEVEL` | `info` | Minimum daemon log level (`debug`/`info`/`warn`/`error`) |
| `QUARTERDECK_LOG_RETENTION_DAYS` | `30` | Days of daemon JSONL logs to keep |
| `QUARTERDECK_REPO_PATH` | auto-detect | Quarterdeck checkout used for agent bugfix PRs |

## Debugging with logs

Logs are durable JSONL files under `<AGENT_PLATFORM_HOME>/logs/` (daemon daily files, desktop shell
log) plus the plugin log (`SMART_ROUTER_LOG_FILE`, forwarded to the daemon when connected).

## Documentation

- **[ROADMAP.md](ROADMAP.md)** — Project roadmap, completed features, and future priorities
- **[CHANGELOG.md](docs/CHANGELOG.md)** — Version history and breaking changes
- **[TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md)** — Common issues and solutions
- **[API-CONTRACT.md](docs/API-CONTRACT.md)** — Complete API reference
- **[DESIGN.md](DESIGN.md)** — Architecture and design document
- **[BUGFIX-WORKFLOW.md](docs/BUGFIX-WORKFLOW.md)** — Log-driven bug fix workflow
- **[AGENT-PROFILES.md](docs/AGENT-PROFILES.md)** — Agent role definitions

## Isolated dev work

Agents and experiments should not touch your main checkout. Create an isolated git worktree:

\`\`\`sh
node scripts/dev-worktree.mjs my-feature
\`\`\`

This creates `.quarterdeck/worktrees/dev-my-feature` on branch `dev/my-feature`. Open that folder in OpenCode instead of the main repo. Daemon tasks already run in isolated worktrees automatically.

```sh
agentos logs --level warn --since 24h
agentos logs export --since 7d --out logs.json
agentos bugfix "Tasks fail right after spawn" --since 24h --level warn --wait
```

The dashboard has a **Logs** page with the same filters, JSON export, recent diagnostics, and a
"Fix with agent" form. Bugfix tasks instruct the agent to reproduce, fix, test, push a
`fix/qd-<id>` branch, and open a PR with `gh pr create`. See
[docs/BUGFIX-WORKFLOW.md](docs/BUGFIX-WORKFLOW.md).

## Development

```sh
npm run typecheck
npm run test:unit
npm run test:coverage  # unit tests + coverage report
npm run test:integration   # requires opencode CLI
npm test                   # build + all tests
```

## License

MIT
