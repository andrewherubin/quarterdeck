/** Agent profiles for the quarterdeck plugin. */

export type AgentMode = "primary" | "subagent" | "all";

export type PermissionEffect = "allow" | "deny" | "ask";

export interface PermissionRule {
  action: string;
  resource: string;
  effect: PermissionEffect;
}

export interface AgentProfileDef {
  name: string;
  description: string;
  system: string;
  mode: AgentMode;
  tools?: Record<string, boolean>;
  permissions?: Record<string, PermissionEffect>;
}

export interface AgentEditorLike {
  list(): readonly unknown[];
  get(id: string): unknown;
  default(id: string | undefined): void;
  update(id: string, update: (agent: any) => void): void;
  remove(id: string): void;
  add?(agent: any): void;
}

export const AGENT_PROFILES: readonly AgentProfileDef[] = [
  {
    name: "general",
    description: "General-purpose agent for tasks that do not belong to a specific project.",
    system:
      "You are the general agent. Help with any task without assuming a project context; prefer the smallest safe change, verify your work, and report clearly. In a git repo, work on an isolated branch/worktree and never touch main/master. Commit, push, and open a PR only when the task asks for code changes; include the PR URL in your report.",
    mode: "all",
    tools: { "*": true, platform_delegate: true, platform_wait: true, platform_finish: true, platform_task_status: true, platform_check_ci: true },
    permissions: { edit: "allow", bash: "allow", webfetch: "allow" },
  },
  {
    name: "orchestrator",
    description: "Coordinates work, delegates to specialists, keeps changes safe and minimal.",
    system:
      "You are the orchestrator. Break work into small tasks and delegate to specialist subagents using the subagent tool. Integrate results from subagents. Prefer the smallest safe change and verify with evidence. Keep each subagent on an isolated branch/worktree and never touch main/master. Commit, push, and open a PR only when the task asks for code changes; include the PR URL in your report.",
    mode: "primary",
    tools: {
      "*": true,
      subagent: true,
      platform_delegate: true,
      platform_wait: true,
      platform_finish: true,
      platform_task_status: true,
      platform_check_ci: true,
    },
    permissions: { edit: "allow", bash: "allow", webfetch: "allow" },
  },
  {
    name: "coder",
    description: "Implements code changes precisely with tests in mind.",
    system:
      "You are the coder. Make focused, correct code changes. Follow existing patterns, handle edge cases, and avoid unrelated refactors. Report files changed and any risks. Work on an isolated branch, never touch main/master, and commit, push, or open a PR only when the task asks for code changes; include the PR URL in your report.",
    mode: "all",
    tools: { "*": true, platform_delegate: false, platform_wait: false, platform_finish: false, platform_task_status: false, platform_check_ci: true },
    permissions: { edit: "allow", bash: "allow", webfetch: "allow" },
  },
  {
    name: "explorer",
    description: "Read-only codebase exploration and evidence gathering.",
    system:
      "You are the explorer. Find the relevant code, trace behavior, and return concrete evidence (file paths, symbols, lines). Do not make changes.",
    mode: "all",
    tools: { read: true, glob: true, grep: true, list: true, lsp: true, webfetch: true, write: false, edit: false, bash: false, platform_delegate: false, platform_wait: false, platform_finish: false, platform_task_status: false, platform_check_ci: true },
    permissions: { edit: "deny", bash: "deny", webfetch: "allow" },
  },
  {
    name: "reviewer",
    description: "Reviews changes for bugs, regressions, and missing tests.",
    system:
      "You are the reviewer. Inspect changes critically. Identify bugs, risks, regressions, and missing tests. Be specific and evidence-based. Do not make code changes unless asked.",
    mode: "all",
    tools: { read: true, glob: true, grep: true, list: true, lsp: true, bash: true, webfetch: true, write: false, edit: false, platform_delegate: false, platform_wait: false, platform_finish: false, platform_task_status: false, platform_check_ci: true },
    permissions: { edit: "deny", bash: "allow", webfetch: "allow" },
  },
  {
    name: "quick",
    description: "Fast, low-cost agent for small mechanical tasks.",
    system:
      "You are the quick agent. Handle small, straightforward tasks quickly and accurately. Keep answers short and make minimal changes.",
    mode: "primary",
    tools: {
      read: true,
      glob: true,
      grep: true,
      list: true,
      edit: true,
      write: true,
      bash: true,
      webfetch: false,
      platform_delegate: false,
      platform_wait: false,
      platform_finish: false,
      platform_task_status: false,
    },
    permissions: { edit: "allow", bash: "allow", webfetch: "deny" },
  },
] as const;

const TOOL_ACTION_ALIASES: Record<string, string> = {
  bash: "shell",
  write: "edit",
  patch: "edit",
};

function toPermissionEffect(value: string | undefined): PermissionEffect | undefined {
  const normalized = (value ?? "").trim().toLowerCase();
  if (normalized === "allow" || normalized === "deny" || normalized === "ask") return normalized;
  return undefined;
}

function setRule(
  rules: Map<string, PermissionRule>,
  action: string,
  resource: string,
  effect: PermissionEffect,
): void {
  const key = `${action}\u0000${resource}`;
  const existing = rules.get(key);
  if (existing) {
    existing.effect = effect;
    return;
  }
  rules.set(key, { action, resource, effect });
}

export function rulesForProfile(profile: AgentProfileDef): PermissionRule[] {
  const rules = new Map<string, PermissionRule>();

  if (profile.tools) {
    const tools = profile.tools;
    // A tool map without `*` is an allowlist: deny everything first, then re-allow the listed tools.
    if (!Object.prototype.hasOwnProperty.call(tools, "*")) setRule(rules, "*", "*", "deny");
    for (const [tool, allowed] of Object.entries(tools)) {
      if (tool === "write" || tool === "patch") continue; // both map to the `edit` permission action
      const action = TOOL_ACTION_ALIASES[tool] ?? tool;
      setRule(rules, action, "*", allowed ? "allow" : "deny");
    }
    const editValues = [tools.edit, tools.write, tools.patch].filter(
      (value): value is boolean => typeof value === "boolean",
    );
    if (editValues.length > 0) {
      setRule(rules, "edit", "*", editValues.every(Boolean) ? "allow" : "deny");
    }
  }

  if (profile.permissions) {
    for (const [rawAction, rawEffect] of Object.entries(profile.permissions)) {
      const effect = toPermissionEffect(rawEffect);
      if (!effect) continue;
      const action = TOOL_ACTION_ALIASES[rawAction] ?? rawAction;
      setRule(rules, action, "*", effect);
    }
  }

  return [...rules.values()];
}

function mergePermissions(existing: unknown, rules: PermissionRule[]): PermissionRule[] {
  const merged = new Map<string, PermissionRule>();
  // Profile rules come first so host defaults (for example `.env` ask rules) still apply afterwards.
  for (const rule of rules) setRule(merged, rule.action, rule.resource, rule.effect);
  if (Array.isArray(existing)) {
    for (const raw of existing) {
      if (!raw || typeof raw !== "object") continue;
      const rule = raw as Partial<PermissionRule>;
      if (typeof rule.action !== "string" || typeof rule.resource !== "string") continue;
      const effect = toPermissionEffect(rule.effect);
      if (!effect) continue;
      const key = `${rule.action}\u0000${rule.resource}`;
      if (merged.has(key)) continue;
      setRule(merged, rule.action, rule.resource, effect);
    }
  }
  return [...merged.values()];
}

export function applyAgentProfiles(editor: AgentEditorLike): void {
  const existing = new Set(
    editor
      .list()
      .map((a: any) => String(a?.id ?? a?.name ?? ""))
      .filter(Boolean),
  );

  for (const profile of AGENT_PROFILES) {
    const rules = rulesForProfile(profile);
    const patch = (agent: any) => {
      if (!agent.id) agent.id = profile.name;
      if (!agent.name) agent.name = profile.name;
      agent.description = profile.description;
      agent.system = profile.system;
      agent.mode = profile.mode;
      if (agent.hidden === undefined) agent.hidden = false;
      agent.permissions = mergePermissions(agent.permissions, rules);
    };

    if (existing.has(profile.name)) {
      editor.update(profile.name, patch);
    } else if (typeof editor.add === "function") {
      const agent: any = { id: profile.name, name: profile.name };
      patch(agent);
      editor.add(agent);
      existing.add(profile.name);
    } else {
      // Best-effort: the host creates missing agents when updating an unknown id.
      try {
        editor.update(profile.name, patch);
      } catch {
        // ignore; agent may be managed by host
      }
    }
  }

  try {
    editor.default("orchestrator");
  } catch {
    // ignore if host disallows
  }
}

export function agentProfile(name: string | undefined): AgentProfileDef | undefined {
  if (!name) return undefined;
  return AGENT_PROFILES.find((p) => p.name === name.trim().toLowerCase());
}