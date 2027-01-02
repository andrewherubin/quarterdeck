import { describe, expect, it } from "vitest";
import { AGENT_PROFILES, applyAgentProfiles, rulesForProfile, type AgentEditorLike } from "../../../src/plugin/agents.js";

function fakeEditor(initial: Array<{ id: string; name: string; mode: string; permissions: Array<{ action: string; resource: string; effect: string }> }>) {
  const agents = new Map(initial.map((agent) => [agent.id, { ...agent, permissions: [...agent.permissions] }]));
  const editor: AgentEditorLike & { agents: typeof agents; defaultID?: string } = {
    agents,
    list: () => [...agents.values()],
    get: (id: string) => agents.get(id),
    default: (id: string | undefined) => {
      editor.defaultID = id;
    },
    update: (id: string, update: (agent: any) => void) => {
      let agent = agents.get(id);
      if (!agent) {
        agent = { id, name: id, mode: "primary", permissions: [{ action: "*", resource: "*", effect: "allow" }] };
        agents.set(id, agent);
      }
      update(agent);
    },
    remove: (id: string) => {
      agents.delete(id);
    },
  };
  return editor;
}

describe("agent profiles", () => {
  it("registers subagent-capable modes for delegated specialists", () => {
    const editor = fakeEditor([
      { id: "general", name: "general", mode: "subagent", permissions: [{ action: "*", resource: "*", effect: "allow" }] },
    ]);
    applyAgentProfiles(editor);

    expect(editor.agents.get("orchestrator")?.mode).toBe("primary");
    expect(editor.agents.get("coder")?.mode).toBe("all");
    expect(editor.agents.get("explorer")?.mode).toBe("all");
    expect(editor.agents.get("reviewer")?.mode).toBe("all");
    expect(editor.agents.get("general")?.mode).toBe("all");
    expect(editor.defaultID).toBe("orchestrator");
  });

  it("translates tool maps to OpenCode V2 permission rules", () => {
    const explorer = AGENT_PROFILES.find((profile) => profile.name === "explorer");
    expect(explorer).toBeDefined();
    const rules = rulesForProfile(explorer!);
    const byAction = new Map(rules.map((rule) => [rule.action, rule.effect]));

    expect(byAction.get("*")).toBe("deny");
    expect(byAction.get("read")).toBe("allow");
    expect(byAction.get("glob")).toBe("allow");
    expect(byAction.get("grep")).toBe("allow");
    expect(byAction.get("shell")).toBe("deny");
    expect(byAction.get("edit")).toBe("deny");
    expect(byAction.get("platform_delegate")).toBe("deny");
  });

  it("maps legacy bash/write tool names to V2 permission actions", () => {
    const coder = AGENT_PROFILES.find((profile) => profile.name === "coder");
    const rules = rulesForProfile(coder!);
    const byAction = new Map(rules.map((rule) => [rule.action, rule.effect]));

    expect(byAction.get("shell")).toBe("allow");
    expect(byAction.get("edit")).toBe("allow");
    expect(byAction.get("platform_delegate")).toBe("deny");
  });

  it("allows quick agent to edit and bash for small mechanical tasks", () => {
    const quick = AGENT_PROFILES.find((profile) => profile.name === "quick");
    expect(quick).toBeDefined();

    // No wildcard allow in the tool map.
    expect(quick!.tools && "*" in quick!.tools && quick!.tools["*"] === true).toBe(false);

    const rules = rulesForProfile(quick!);
    const byAction = new Map(rules.map((rule) => [rule.action, rule.effect]));

    expect(byAction.get("*")).toBe("deny");
    expect(byAction.get("read")).toBe("allow");
    expect(byAction.get("glob")).toBe("allow");
    expect(byAction.get("grep")).toBe("allow");
    expect(byAction.get("shell")).toBe("allow");
    expect(byAction.get("edit")).toBe("allow");
    expect(byAction.get("platform_delegate")).toBe("deny");
    expect(byAction.get("webfetch")).toBe("deny");
  });

  it("keeps every profile system prompt short (<=400 chars)", () => {
    for (const profile of AGENT_PROFILES) {
      expect(profile.system.length, `${profile.name} system prompt too long`).toBeLessThanOrEqual(400);
    }
  });

  it("keeps coder able to edit/shell but unable to delegate", () => {
    const coder = AGENT_PROFILES.find((profile) => profile.name === "coder");
    const rules = rulesForProfile(coder!);
    const byAction = new Map(rules.map((rule) => [rule.action, rule.effect]));
    expect(byAction.get("shell")).toBe("allow");
    expect(byAction.get("edit")).toBe("allow");
    expect(byAction.get("platform_delegate")).toBe("deny");
  });

  it("allows orchestrator to use subagent tool for delegation", () => {
    const orchestrator = AGENT_PROFILES.find((profile) => profile.name === "orchestrator");
    expect(orchestrator).toBeDefined();

    // Orchestrator should have explicit subagent: true in its tools.
    expect(orchestrator!.tools && "subagent" in orchestrator!.tools && orchestrator!.tools.subagent === true).toBe(true);

    const rules = rulesForProfile(orchestrator!);
    const byAction = new Map(rules.map((rule) => [rule.action, rule.effect]));

    // Orchestrator should have wildcard allow and explicit subagent allow.
    expect(byAction.get("*")).toBe("allow");
    expect(byAction.get("subagent")).toBe("allow");
    expect(byAction.get("platform_delegate")).toBe("allow");
    expect(byAction.get("platform_wait")).toBe("allow");
  });
});
