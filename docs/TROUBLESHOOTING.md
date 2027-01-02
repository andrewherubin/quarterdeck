# Quarterdeck Troubleshooting Guide

Common issues and solutions for Quarterdeck. If your issue isn't listed here, check the [GitHub Issues](https://github.com/andrewherubin/quarterdeck/issues) or create a new issue with diagnostics.

## Table of Contents

- [Daemon Startup Issues](#daemon-startup-issues)
- [Git Worktree Problems](#git-worktree-problems)
- [Model Routing Problems](#model-routing-problems)
- [Test Failures](#test-failures)
- [Desktop App Issues](#desktop-app-issues)
- [Plugin Issues](#plugin-issues)
- [Database Issues](#database-issues)
- [Common Error Messages](#common-error-messages)

---

## Daemon Startup Issues

### Daemon won't start

**Symptoms:**
- `agentos daemon status` shows daemon is not running
- Dashboard won't load at `http://127.0.0.1:4097`
- Plugin reports "daemon unavailable"

**Solutions:**

1. **Check if port is in use:**
   ```sh
   netstat -ano | findstr :4097
   ```
   If another process is using port 4097, either stop that process or change the port:
   ```sh
   set AGENT_PLATFORM_PORT=4098
   npm run daemon
   ```

2. **Check database lock:**
   The daemon may fail if the SQLite database is locked by another process.
   ```sh
   # Check for other daemon processes
   tasklist | findstr node
   # Kill stale processes if found
   ```

3. **Check logs:**
   ```sh
   agentos logs --level error --since 1h
   ```
   Look for startup errors in `<AGENT_PLATFORM_HOME>/logs/`.

4. **Reset daemon:**
   ```sh
   agentos daemon stop
   agentos daemon start
   ```

### Daemon crashes on startup

**Symptoms:**
- Daemon starts then immediately exits
- Error in logs about database migration or schema

**Solutions:**

1. **Database corruption:**
   ```sh
   # Backup and remove database
   copy %LOCALAPPDATA%\quarterdeck\platform.db %LOCALAPPDATA%\quarterdeck\platform.db.backup
   del %LOCALAPPDATA%\quarterdeck\platform.db
   agentos daemon start
   ```

2. **Check Node version:**
   Quarterdeck requires Node 24+.
   ```sh
   node --version
   ```

3. **Reinstall dependencies:**
   ```sh
   npm ci
   npm run build
   ```

---

## Git Worktree Problems

### Worktree creation fails

**Symptoms:**
- Task fails with "worktree creation failed"
- Error: "worktree already exists"

**Solutions:**

1. **Clean stale worktrees:**
   ```sh
   git worktree prune
   # Remove orphaned worktrees manually
   rmdir /s /q .quarterdeck\worktrees\dev-*
   ```

2. **Check for uncommitted changes:**
   Worktree creation may fail if there are uncommitted changes in the main checkout.
   ```sh
   git status
   git stash  # if needed
   ```

3. **Verify git is available:**
   ```sh
   git --version
   ```

### Worktree path issues (Windows)

**Symptoms:**
- Double `.quarterdeck/worktrees` in paths
- Path separator errors

**Solutions:**

1. **Use canonical paths:**
   Ensure project paths are absolute and don't contain redundant segments.

2. **Update to latest version:**
   Path canonicalization was fixed in v0.5.2 (#55).

### Can't switch worktrees

**Symptoms:**
- Worktree switch fails
- "worktree is already being used"

**Solutions:**

1. **Close other instances:**
   Ensure no other OpenCode/VS Code instances are using the worktree.

2. **Force remove worktree:**
   ```sh
   git worktree remove --force <path>
   ```

---

## Model Routing Problems

### All requests route to paid models

**Symptoms:**
- Free/subscription models never selected
- High costs despite having free tier available

**Solutions:**

1. **Check model inventory:**
   ```sh
   agentos models
   ```
   Verify free/subscription models are listed and not cooling.

2. **Check cooldowns:**
   ```sh
   agentos issues --open
   ```
   Clear cooldowns if needed:
   ```sh
   agentos models clear <model-key>
   ```

3. **Verify settings:**
   ```sh
   agentos policy show
   ```
   Ensure `allowPaid` isn't forcing paid-only routing.

### Local model never used

**Symptoms:**
- Local LLM enabled but never selected
- Requests always go to cloud

**Solutions:**

1. **Verify local is enabled:**
   Check Settings page or:
   ```sh
   agentos policy show | findstr local
   ```

2. **Check LM Studio:**
   - Ensure LM Studio is running
   - Verify model is loaded: `http://127.0.0.1:1234/v1/models`
   - Check model context length matches configuration

3. **Local model busy:**
   If another request is using the local slot, new requests offload to cloud. Check dashboard for local slot status.

4. **Request too large:**
   Local models have smaller context windows. Large requests automatically route to cloud. Check routing decisions in dashboard.

### Routing rejections

**Symptoms:**
- Request rejected with "no eligible model"
- All models cooling or unavailable

**Solutions:**

1. **Check model health:**
   ```sh
   agentos models
   agentos issues --open
   ```

2. **Wait for cooldown expiry:**
   Check cooldown reset times in dashboard Models page.

3. **Reduce request size:**
   - Compaction may help: ask to summarize history
   - Remove large attachments

4. **Adjust policy:**
   Temporarily allow paid models or disable local-only restrictions.

---

## Test Failures

### Unit tests fail

**Symptoms:**
- `npm run test:unit` fails
- Specific test failures

**Solutions:**

1. **Check test isolation:**
   Tests should not touch real daemon or providers.
   ```sh
   npm run test:coverage
   ```

2. **Verify build:**
   ```sh
   npm run build
   npm run typecheck
   ```

3. **Check coverage config:**
   Duplicate coverage keys can cause failures (fixed in v0.4.5).

4. **Clean test cache:**
   ```sh
   rm -rf node_modules/.vite
   npm run test:unit
   ```

### Integration tests fail

**Symptoms:**
- `npm run test:integration` fails
- Requires opencode CLI

**Solutions:**

1. **Install opencode:**
   ```sh
   # Ensure opencode CLI is available
   opencode --version
   ```

2. **Check plugin installation:**
   ```sh
   npm run install:plugin
   npm run install:config
   ```

3. **Verify daemon is running:**
   ```sh
   agentos daemon status
   ```

### CI test failures

**Symptoms:**
- GitHub Actions CI fails
- Tests pass locally but fail in CI

**Solutions:**

1. **Check CI logs:**
   Review GitHub Actions workflow run details.

2. **Use platform_check_ci tool:**
   ```sh
   # In a task
   Use platform_check_ci to check CI status
   ```

3. **Verify coverage thresholds:**
   Updated coverage requirements may cause failures. Check vitest.config.ts.

---

## Desktop App Issues

### App won't start

**Symptoms:**
- Desktop app crashes on launch
- Blank window or immediate exit

**Solutions:**

1. **Check logs:**
   ```sh
   # Desktop logs at
   %LOCALAPPDATA%\quarterdeck\logs\desktop.jsonl
   ```

2. **Clear app cache:**
   ```sh
   # Close app
   del /q "%LOCALAPPDATA%\quarterdeck\Cache"
   ```

3. **Reinstall:**
   Download latest installer from GitHub Releases.

### App crashes after reboot (Windows)

**Symptoms:**
- App worked before reboot
- Now crashes on startup (fixed in v0.5.2 #56)

**Solutions:**

1. **Update to v0.5.2+:**
   This was fixed in v0.5.2.

2. **Manual fix:**
   ```sh
   # Remove startup entry
   shell:startup
   # Remove Quarterdeck shortcut
   # Re-register: agentos service install
   ```

### In-place update fails

**Symptoms:**
- Update downloads but doesn't install
- Version doesn't change after update

**Solutions:**

1. **Check installer:**
   Ensure installer downloaded completely (check size).

2. **Manual update:**
   Download and run installer from GitHub Releases.

3. **Version check:**
   ```sh
   agentos daemon status
   # Check version field
   ```

---

## Plugin Issues

### Plugin won't load

**Symptoms:**
- OpenCode starts but plugin not active
- No routing decisions logged

**Solutions:**

1. **Reinstall plugin:**
   ```sh
   npm run install:plugin
   ```

2. **Check plugin path:**
   Verify `dist/plugin.js` exists and is copied to:
   ```
   ~/.config/opencode/plugins/agent-platform.js
   ```

3. **Restart OpenCode:**
   Plugin loads on OpenCode startup.

4. **Check for `--standalone` flag:**
   Removed in v0.5.2; ensure you're not using it.

### Plugin causes OpenCode to crash

**Symptoms:**
- OpenCode crashes when plugin is active
- Plugin works without plugin

**Solutions:**

1. **Check compatibility:**
   Ensure OpenCode V2 is installed (plugin requires V2).

2. **Temporarily disable:**
   ```sh
   # Rename plugin file
   mv ~/.config/opencode/plugins/agent-platform.js agent-platform.js.bak
   ```

3. **Check logs:**
   ```sh
   # Plugin log
   cat $SMART_ROUTER_LOG_FILE
   ```

---

## Database Issues

### Database locked

**Symptoms:**
- "database is locked" errors
- Daemon won't start

**Solutions:**

1. **Find locking process:**
   ```sh
   # Windows
   handle.exe platform.db
   # Or check for node processes
   tasklist | findstr node
   ```

2. **Kill stale processes:**
   ```sh
   taskkill /F /IM node.exe
   ```

3. **Enable WAL mode:**
   Database should use WAL mode by default. Check `db.ts` configuration.

### Schema migration fails

**Symptoms:**
- "migration failed" on startup
- Version mismatch

**Solutions:**

1. **Check migration status:**
   ```sh
   # In daemon logs
   agentos logs --scope db --level error
   ```

2. **Manual migration:**
   ```sh
   # Backup database
   # Start daemon (auto-migrates)
   ```

3. **Reset database:**
   Last resort:
   ```sh
   del %LOCALAPPDATA%\quarterdeck\platform.db
   agentos daemon start
   ```

---

## Common Error Messages

### "SessionID must start with 'ses'"

**Cause:** OpenCode V2 compatibility issue (fixed in v0.4.4 #30)

**Solution:** Update to latest version.

### "Schema validation failed"

**Cause:** Schema mismatch after credit exhaustion (fixed in v0.5.2 #49)

**Solution:** Update to v0.5.2+.

### "Follow-up tasks blocked while parent is running"

**Cause:** Follow-up task creation logic (fixed in v0.5.2 #53)

**Solution:** Update to v0.5.2+.

### "Quick agent unable to edit files"

**Cause:** Quick agent profile missing edit tool (fixed in v0.5.2 #64)

**Solution:** Update to v0.5.2+.

### "Orchestrator agents not creating subagents"

**Cause:** Standalone flag blocking plugin loading (fixed in v0.5.2 #71)

**Solution:** Update to v0.5.2+ (remove `--standalone` flag).

---

## Getting Help

### Collect diagnostics

```sh
# Export logs
agentos logs export --since 7d --out logs.json

# Check system status
agentos daemon status
agentos limits
agentos models

# Check tasks
agentos tasks --status running
```

### Create bug report

```sh
# Use bugfix command
agentos bugfix "Description of issue" --since 24h --level warn --wait

# Or manually
# 1. Export logs
# 2. Note reproduction steps
# 3. Open GitHub issue with logs attached
```

### Dashboard Logs page

1. Open `http://127.0.0.1:4097`
2. Go to **Logs** page
3. Filter by level, time, scope
4. Click **Fix with agent** to create bugfix task

---

## Additional Resources

- [Bugfix Workflow Guide](BUGFIX-WORKFLOW.md)
- [API Contract](API-CONTRACT.md)
- [Design Document](../DESIGN.md)
- [GitHub Issues](https://github.com/andrewherubin/quarterdeck/issues)
