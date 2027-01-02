import { randomUUID } from "node:crypto";
import {
  analyzePrompt,
  extractSubagentTask,
  normalizeTaskText,
  type PromptAnalysis,
  type PromptFileLike,
} from "../core/classify.js";
import type { RouterConfig } from "./config.js";
import { assessFailure } from "../core/limits.js";
import {
  activeCooldown,
  candidateCooldownKeys,
  normalizeModels,
  rankCandidates,
  TIER_FREE,
  type RankedCandidate,
} from "../core/ranking.js";
import { previousHitsFor, pruneState, recordAssessment, sanitizeState } from "../core/state.js";
import {
  candidateFromRef,
  emptyState,
  inferTierLabel,
  modelKey,
  type Candidate,
  type Issue,
  type RawFailure,
  type RawModel,
  type RawProvider,
  type RouterState,
} from "../core/types.js";
import { estimateRequestTokens, fitsContext } from "../core/estimate.js";
import { pruneRequestContext } from "../core/context.js";
import { now, logIfSlow } from "../core/perf-timing.js";

export interface PromptEventLike {
  sessionID: string;
  messageID?: string;
  prompt?: { text?: unknown; files?: unknown } | null;
}

export interface RetryEventLike {
  sessionID: string;
  agent?: string;
  model?: { providerID?: string; id?: string; modelID?: string } | null;
  error?: RawFailure | null;
  attempt?: number;
  decision?: { retry: false } | { retry: true; delay: number };
}

export interface ToolBeforeEventLike {
  tool: string;
  sessionID?: string;
  agent?: string;
  id?: string;
  input: unknown;
}

export interface HttpResponseEventLike {
  sessionID?: string;
  agent?: string;
  model?: { providerID?: string; id?: string; modelID?: string } | null;
  kind?: string;
  response?: {
    status?: number;
    headers?: Headers | Record<string, string | undefined>;
  } | null;
}

export interface SessionSnapshot {
  agent?: string;
  parentID?: string;
  model?: { providerID?: string; id?: string; modelID?: string };
  tokensInput?: number;
  pinnedModel?: string;
}

export interface ContextEventLike {
  sessionID?: string;
  model?: { providerID?: string; id?: string; modelID?: string } | null;
  system?: unknown;
  messages?: Array<{ role?: string; content?: unknown }>;
  tools?: Record<string, { description?: string; input?: unknown; inputSchema?: unknown }>;
  agent?: string;
  kind?: string;
}

/** Everything the router needs from OpenCode or LM Studio. Kept small so unit tests can fake it. */
export interface RouterHost {
  listModels(): Promise<readonly RawModel[]>;
  listProviders(): Promise<readonly RawProvider[]>;
  switchModel(sessionID: string, model: { providerID: string; id: string }): Promise<void>;
  getSession?(sessionID: string): Promise<SessionSnapshot | undefined>;
  ensureLocal(candidate: Candidate): Promise<boolean>;
  storageGet(key: string): Promise<unknown>;
  storageSet(key: string, value: unknown): Promise<void>;
  now?(): number;
  log?(line: string): void;

  // Hybrid daemon hooks (optional; default no-ops).
  reportCooldown?(keys: string[], assessment: unknown, now: number): Promise<void>;
  reportIssue?(issue: Issue, now: number): Promise<void>;
  acquireLease?(slot: string, sessionID: string, requestID: string, ttlMs: number): Promise<{
    granted: boolean;
    holder?: string;
    expiresAt?: number;
    reason?: string;
  }>;
  renewLease?(slot: string, requestID: string, ttlMs: number): Promise<void>;
  releaseLease?(slot: string, requestID: string): Promise<void>;
  reportDecision?(decision: unknown): Promise<void>;
  reportCall?(call: unknown): Promise<void>;
}

interface SessionRouting {
  sessionID: string;
  promptMessageID?: string;
  analysis: PromptAnalysis;
  excluded: Set<string>;
  attempts: number;
  currentKey?: string;
  /** Last model the router chose per task kind, kept so repeated turns of the same
   *  kind in one session reuse one model (prompt-cache locality). */
  lockedByKind?: Map<string, string>;
  lastSeenAt: number;
  isChild: boolean;
  agent?: string;
}

interface SubagentIntent {
  agent?: string;
  task: string;
  modelKey: string;
  at: number;
}

const INTENT_TTL_MS = 120_000;
const MAX_INTENTS = 40;
const SESSION_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_SESSIONS = 400;

export function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) return seconds ? `${minutes}m${seconds}s` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const restMinutes = minutes % 60;
  if (hours < 24) return restMinutes ? `${hours}h${restMinutes}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  const restHours = hours % 24;
  return restHours ? `${days}d${restHours}h` : `${days}d`;
}

function quote(text: unknown, max = 110): string {
  const clean = String(text ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/"/g, "'");
  const clipped = clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
  return `"${clipped}"`;
}

function shortSession(id: string | undefined): string {
  const value = String(id ?? "");
  return value.length > 10 ? `${value.slice(0, 8)}…` : value;
}

function describeError(error: RawFailure | null | undefined): string {
  if (!error) return "";
  const parts = [error.status ? String(error.status) : "", error.type ?? "", error.message ?? ""].filter(Boolean);
  return parts.join(" · ");
}

function messageText(value: unknown): string {
  if (value == null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return value.map(messageText).join("\n");
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    if (typeof obj.text === "string") return obj.text;
    if (typeof obj.content === "string") return obj.content;
    try {
      return JSON.stringify(obj);
    } catch {
      return String(obj);
    }
  }
  return String(value);
}

export class SmartRouter {
  readonly config: RouterConfig;
  private readonly host: RouterHost;
  private readonly now: () => number;
  private state: RouterState = emptyState();
  private stateLoaded = false;
  private stateLoading?: Promise<void>;
  private dirty = false;
  private saveChain: Promise<void> = Promise.resolve();
  private candidates: Candidate[] = [];
  private candidatesAt = Number.NEGATIVE_INFINITY;
  private refreshing?: Promise<Candidate[]>;
  private readonly known = new Map<string, Candidate>();
  private readonly sessions = new Map<string, SessionRouting>();
  private intents: SubagentIntent[] = [];

  constructor(config: RouterConfig, host: RouterHost) {
    this.config = config;
    this.host = host;
    this.now = host.now ? () => host.now!() : () => Date.now();
  }

  async init(): Promise<void> {
    await this.ensureStateLoaded();
  }

  /** Resolve a tier label for a provider/model, using cached inventory when possible. */
  async resolveTierLabel(providerID: string, modelID: string): Promise<string> {
    try {
      await this.refreshCandidates();
    } catch {
      // ignore; fall back to heuristic
    }
    const key = modelKey(providerID, modelID);
    const candidate = this.known.get(key);
    if (candidate) return candidate.tierLabel;
    return inferTierLabel(providerID, modelID);
  }

  snapshotState(): RouterState {
    return JSON.parse(JSON.stringify(this.state)) as RouterState;
  }

  private log(line: string): void {
    if (this.host.log) this.host.log(line);
  }

  private async ensureStateLoaded(): Promise<void> {
    if (this.stateLoaded) return;
    if (this.stateLoading) {
      await this.stateLoading;
      return;
    }
    this.stateLoading = (async () => {
      try {
        const raw = await this.host.storageGet(this.config.storageKey);
        this.state = sanitizeState(raw);
        pruneState(this.state, this.now());
      } catch (error) {
        this.state = emptyState();
        this.log(`warn state-load-failed error=${quote(String(error))}`);
      } finally {
        this.stateLoaded = true;
      }
    })();
    try {
      await this.stateLoading;
    } finally {
      this.stateLoading = undefined;
    }
  }

  private persist(): Promise<void> {
    this.dirty = true;
    this.saveChain = this.saveChain
      .catch(() => undefined)
      .then(async () => {
        if (!this.dirty) return;
        this.dirty = false;
        pruneState(this.state, this.now());
        try {
          await this.host.storageSet(this.config.storageKey, JSON.parse(JSON.stringify(this.state)));
        } catch (error) {
          this.dirty = true;
          this.log(`warn state-save-failed error=${quote(String(error))}`);
        }
      });
    return this.saveChain;
  }

  private async safeGetSession(sessionID: string): Promise<SessionSnapshot | undefined> {
    if (!this.host.getSession) return undefined;
    try {
      const snapshot = await this.host.getSession(sessionID);
      if (!snapshot || typeof snapshot !== "object") return undefined;
      return snapshot;
    } catch {
      return undefined;
    }
  }

  private async refreshCandidates(force = false): Promise<Candidate[]> {
    const start = now();
    const nowMs = this.now();
    if (!force && this.candidates.length > 0 && nowMs - this.candidatesAt < this.config.refreshMs) {
      return this.candidates;
    }
    if (this.refreshing) return this.refreshing;
    this.refreshing = (async () => {
      let models: readonly RawModel[] | undefined;
      let providers: readonly RawProvider[] = [];
      try {
        models = await this.host.listModels();
      } catch (error) {
        this.log(`warn model-list-failed error=${quote(String(error))}`);
      }
      try {
        providers = await this.host.listProviders();
      } catch {
        providers = [];
      }
      if (models === undefined) {
        return this.candidates;
      }
      const normalized = normalizeModels(models, providers, {
        localBeforePaid: this.config.localBeforePaid,
        localContextLength: this.config.lmsContextLength,
      });
      this.candidates = normalized;
      this.candidatesAt = this.now();
      for (const candidate of normalized) this.known.set(candidate.key, candidate);
      if (this.candidates.length > 0) {
        this.log(
          `debug inventory models=${models.length} candidates=${normalized.length} free=${normalized.filter((c) => c.tier === 0).length} local=${normalized.filter((c) => c.local).length} paidAllowed=${this.config.allowPaid}`,
        );
      }
      const elapsed = now() - start;
      logIfSlow("refreshCandidates", elapsed, 100);
      return normalized;
    })();
    try {
      return await this.refreshing;
    } finally {
      this.refreshing = undefined;
    }
  }

  private isEligible(candidate: Candidate): boolean {
    if (this.config.includeProviders.length > 0 && !this.config.includeProviders.includes(candidate.providerID)) return false;
    if (this.config.excludeProviders.includes(candidate.providerID)) return false;
    if (!candidate.local) return true;
    if (!this.config.localFallback) return false;
    const wanted = this.config.localModel.trim().toLowerCase();
    if (!wanted) return true;
    return candidate.id.toLowerCase() === wanted || candidate.key.toLowerCase() === wanted;
  }

  private async resolveCandidate(ref: { providerID?: string; id?: string; modelID?: string } | null | undefined): Promise<Candidate | undefined> {
    if (!ref || !ref.providerID) return undefined;
    const providerID = String(ref.providerID);
    const id = String(ref.id ?? ref.modelID ?? "").trim();
    if (!id) return undefined;
    const key = modelKey(providerID, id);
    const inventory = await this.refreshCandidates();
    const fromInventory = inventory.find((candidate) => candidate.key === key);
    if (fromInventory) return fromInventory;
    const remembered = this.known.get(key);
    if (remembered) return remembered;
    const fallback = candidateFromRef({ providerID, id });
    this.known.set(fallback.key, fallback);
    return fallback;
  }

  private async choose(
    session: SessionRouting,
    analysis: PromptAnalysis,
  ): Promise<{ chosen: RankedCandidate; pool: RankedCandidate[]; cooledOnly: boolean } | undefined> {
    const start = now();
    const candidates = (await this.refreshCandidates()).filter((candidate) => this.isEligible(candidate));
    const localFailures = new Set<string>();
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const excludeKeys = new Set<string>([...session.excluded, ...localFailures]);
      const nowMs = this.now();
      const base = { now: nowMs, allowPaid: this.config.allowPaid, excludeKeys };
      let pool = rankCandidates(candidates, analysis, this.state, { ...base, onlyNotCooling: true });
      let cooledOnly = false;
      if (pool.length === 0) {
        pool = rankCandidates(candidates, analysis, this.state, { ...base, onlyNotCooling: false });
        cooledOnly = true;
      }
      const chosen = pool[0];
      if (!chosen) return undefined;
      if (chosen.candidate.local) {
        let ready = false;
        try {
          ready = await this.host.ensureLocal(chosen.candidate);
        } catch (error) {
          this.log(`warn local-ensure-failed model=${chosen.candidate.key} error=${quote(String(error))}`);
          ready = false;
        }
        if (!ready) {
          localFailures.add(chosen.candidate.key);
          this.log(`warn local-unavailable model=${chosen.candidate.key}; trying next candidate`);
          continue;
        }
      }
      logIfSlow("choose", now() - start, 10);
      return { chosen, pool, cooledOnly };
    }
    return undefined;
  }

  /**
   * Session stickiness: prefer the model the router last chose for this task kind
   * when it is still viable, so repeated turns of the same kind in one session keep
   * one model and preserve prompt-cache locality instead of re-ranking to a slightly
   * different model on every request. We fall back to the freshly-ranked winner only
   * when the preferred model is missing, cooling down, excluded after a failure, or is
   * a local model being asked to do real (non-quick) work while a cloud model is
   * available. Different task kinds keep their own lock, so switching topics still
   * picks a model that actually fits the new task.
   */
  private stickToCurrent(
    currentKey: string | undefined,
    analysis: PromptAnalysis,
    pool: RankedCandidate[],
    excluded: ReadonlySet<string>,
  ): RankedCandidate | undefined {
    if (!currentKey || excluded.has(currentKey)) return undefined;
    const currentIndex = pool.findIndex((entry) => entry.candidate.key === currentKey && !entry.cooled);
    if (currentIndex === -1) return undefined;
    const current = pool[currentIndex];
    const preferLocal = analysis.kind === "quick";
    if (!preferLocal && current.candidate.local && pool.some((entry) => !entry.candidate.local && !entry.cooled)) {
      return undefined;
    }
    // Don't keep a locked metered (subscription/paid) model when a non-cooled free
    // candidate now outranks it. Otherwise a session that fell back to paid stays
    // stuck there even after the free tier recovers.
    if (current.candidate.tier > TIER_FREE) {
      const freeAhead = pool.slice(0, currentIndex).some((entry) => !entry.cooled && entry.candidate.tier === TIER_FREE);
      if (freeAhead) return undefined;
    }
    return current;
  }

  private async emitDecision(input: {
    sessionID?: string;
    requestKind: string;
    origin: string;
    chosen: Candidate;
    reason: string;
    analysis: PromptAnalysis;
    pool?: RankedCandidate[];
    excludedCount?: number;
  }): Promise<void> {
    if (!this.host.reportDecision) return;
    const rejected: Array<{ model: string; reason: string }> = [];
    for (const entry of input.pool ?? []) {
      if (entry.candidate.key === input.chosen.key) continue;
      rejected.push({
        model: entry.candidate.key,
        reason: entry.cooled ? "cooling_down" : "lower_rank",
      });
      if (rejected.length >= 20) break;
    }
    if ((input.excludedCount ?? 0) > 0) {
      rejected.push({ model: "(session-excluded)", reason: `${input.excludedCount} excluded after prior failure` });
    }
    const decision = {
      id: randomUUID(),
      sessionID: input.sessionID,
      requestKind: input.requestKind,
      origin: input.origin,
      chosenProvider: input.chosen.providerID,
      chosenModel: input.chosen.id,
      chosenTier: input.chosen.tierLabel,
      reason: input.reason,
      estimatedInputTokens: input.analysis.estimatedTokens,
      outputReserve: input.analysis.outputReserve ?? 0,
      contextWindow: input.chosen.context,
      utilization: input.chosen.context > 0 ? input.analysis.estimatedTokens / input.chosen.context : 0,
      rejected,
      createdAt: this.now(),
    };
    try {
      await this.host.reportDecision(decision);
    } catch (error) {
      this.log(`warn decision-report-failed model=${input.chosen.key} error=${quote(String(error))}`);
    }
  }

  private ensureSession(sessionID: string, now: number, agent?: string): SessionRouting {
    let session = this.sessions.get(sessionID);
    if (!session) {
      session = {
        sessionID,
        analysis: analyzePrompt("", { subagentAgent: agent }),
        excluded: new Set<string>(),
        attempts: 0,
        lastSeenAt: now,
        isChild: false,
        agent,
      };
      this.sessions.set(sessionID, session);
    }
    session.lastSeenAt = now;
    return session;
  }

  private trimSessions(now: number): void {
    if (this.sessions.size <= MAX_SESSIONS / 2) return;
    for (const [id, session] of this.sessions) {
      if (now - session.lastSeenAt > SESSION_TTL_MS) this.sessions.delete(id);
    }
    if (this.sessions.size <= MAX_SESSIONS) return;
    const oldest = [...this.sessions.values()].sort((a, b) => a.lastSeenAt - b.lastSeenAt);
    for (const session of oldest.slice(0, this.sessions.size - MAX_SESSIONS)) {
      this.sessions.delete(session.sessionID);
    }
  }

  private rememberIntent(intent: SubagentIntent): void {
    this.intents = this.intents.filter((entry) => intent.at - entry.at <= INTENT_TTL_MS);
    this.intents.push(intent);
    if (this.intents.length > MAX_INTENTS) this.intents.splice(0, this.intents.length - MAX_INTENTS);
  }

  private findIntent(taskText: string, agent: string | undefined, now: number): SubagentIntent | undefined {
    const task = normalizeTaskText(taskText);
    if (!task) return undefined;
    const normalizedAgent = agent?.trim().toLowerCase();
    for (let index = this.intents.length - 1; index >= 0; index -= 1) {
      const intent = this.intents[index];
      if (!intent) continue;
      if (now - intent.at > INTENT_TTL_MS) continue;
      if (intent.agent && normalizedAgent && intent.agent !== normalizedAgent) continue;
      const exact = intent.task === task;
      const prefix =
        !exact &&
        Math.min(intent.task.length, task.length) >= 16 &&
        (intent.task.startsWith(task) || task.startsWith(intent.task));
      const nameMatch = !intent.agent || !normalizedAgent || task.includes(normalizedAgent) || intent.task.includes(normalizedAgent);
      if (exact || (prefix && nameMatch)) return intent;
    }
    return undefined;
  }

  async onPrompt(event: PromptEventLike): Promise<void> {
    const start = now();
    if (!this.config.enabled || !event?.sessionID) return;
    await this.ensureStateLoaded();
    const nowMs = this.now();
    const prompt = event.prompt ?? {};
    const text = typeof prompt.text === "string" ? prompt.text : "";
    const files: PromptFileLike[] = Array.isArray(prompt.files) ? (prompt.files as PromptFileLike[]) : [];
    const snapshot = await this.safeGetSession(event.sessionID);
    const { isSubagent } = extractSubagentTask(text);
    const isChild = isSubagent;
    const agent = snapshot?.agent;
    const analysis = analyzePrompt(text, {
      files,
      subagentAgent: isChild ? agent : undefined,
      sessionInputTokens: snapshot?.tokensInput ?? 0,
    });

    let session = this.sessions.get(event.sessionID);
    const isNewPrompt = !session || (event.messageID !== undefined && session.promptMessageID !== event.messageID);
    if (isNewPrompt) {
      session = {
        sessionID: event.sessionID,
        promptMessageID: event.messageID,
        analysis,
        excluded: new Set<string>(),
        attempts: 0,
        lastSeenAt: nowMs,
        isChild,
        agent,
        lockedByKind: session?.lockedByKind,
      };
      this.sessions.set(event.sessionID, session);
    } else if (session) {
      session.analysis = analysis;
      session.lastSeenAt = nowMs;
      session.isChild = isChild;
      session.agent = agent;
    }
    this.trimSessions(nowMs);
    const routing = session as SessionRouting;

    const currentId = snapshot?.model ? snapshot.model.id ?? snapshot.model.modelID : undefined;
    const observedKey = snapshot?.model?.providerID && currentId ? modelKey(String(snapshot.model.providerID), String(currentId)) : undefined;
    const currentKey = observedKey ?? routing.currentKey;
    if (observedKey) routing.currentKey = observedKey;

    let chosen: Candidate | undefined;
    let pool: RankedCandidate[] = [];
    let cooledOnly = false;
    let viaIntent = false;
    let pinnedReason: string | undefined;

    // Respect an explicit Quarterdeck manual override (env/settings). Do NOT
    // treat OpenCode's own session model selection as a pin: OpenCode has no
    // "auto-route" option, so honoring session.pinnedModel would defeat routing.
    const pinned = this.config.manualModel;
    if (pinned) {
      const candidates = await this.refreshCandidates();
      const candidate = candidates.find((c) => c.key === pinned || `${c.providerID}/${c.id}` === pinned);
      const feasible =
        !!candidate &&
        this.isEligible(candidate) &&
        !routing.excluded.has(candidate.key) &&
        !activeCooldown(this.state, candidate, nowMs) &&
        (analysis.requiredInputModalities.length === 0 ||
          analysis.requiredInputModalities.every((m: string) => candidate.inputModalities.includes(m))) &&
        fitsContext(candidate, analysis.estimatedTokens, analysis.outputReserve);
      if (feasible && candidate) {
        chosen = candidate;
        pinnedReason = "pinned";
      } else {
        this.log(
          `route action=keep-pinned-unavailable model=${String(pinned)} session=${shortSession(event.sessionID)} reason=${candidate ? "not-feasible" : "not-found"}`,
        );
        return;
      }
    }

    if (!chosen && isChild) {
      const intent = this.findIntent(analysis.taskText, agent, nowMs);
      if (intent) {
        const candidates = await this.refreshCandidates();
        const candidate = candidates.find((entry) => entry.key === intent.modelKey);
        if (
          candidate &&
          this.isEligible(candidate) &&
          !routing.excluded.has(candidate.key) &&
          !activeCooldown(this.state, candidate, nowMs)
        ) {
          chosen = candidate;
          viaIntent = true;
        }
      }
    }
    if (!chosen) {
      const result = await this.choose(routing, analysis);
      if (!result) {
        this.log(`no-model kind=${analysis.kind}${isChild ? " child=true" : ""} session=${shortSession(event.sessionID)} task=${quote(analysis.taskText)}`);
        return;
      }
      pool = result.pool;
      cooledOnly = result.cooledOnly;
      // Reuse the model last used for this task kind when it stays viable, to keep
      // the prompt cache warm across turns of the same kind.
      const locked = routing.lockedByKind?.get(analysis.kind);
      chosen = (this.stickToCurrent(locked, analysis, pool, routing.excluded) ?? result.chosen).candidate;
      routing.lockedByKind ??= new Map();
      routing.lockedByKind.set(analysis.kind, chosen.key);
    }

    const nextKey = chosen.key;
    const switched = nextKey !== currentKey;
    const cooled = cooledOnly || Boolean(activeCooldown(this.state, chosen, nowMs));
    const action = switched ? (this.config.dryRun ? "plan" : "switch") : "keep";
    const detail = `kind=${analysis.kind}${isChild ? " child=true" : ""}${viaIntent ? " via=intent" : ""}${pinnedReason ? ` via=${pinnedReason}` : ""} model=${chosen.key} tier=${chosen.tierLabel}${switched && currentKey ? ` from=${currentKey}` : ""}${cooled ? " cooled=true" : ""}${routing.excluded.size ? ` excluded=${routing.excluded.size}` : ""} session=${shortSession(event.sessionID)} task=${quote(analysis.taskText)}`;

    if (switched && !this.config.dryRun) {
      try {
        await this.host.switchModel(event.sessionID, { providerID: chosen.providerID, id: chosen.id });
      } catch (error) {
        this.log(`route action=switch-failed ${detail} error=${quote(String(error))}`);
        return;
      }
      routing.currentKey = nextKey;
      this.log(`route action=switch ${detail}`);
    } else if (switched) {
      this.log(`route action=plan ${detail}`);
    } else {
      routing.currentKey = nextKey;
      this.log(`route action=keep ${detail}`);
    }

    await this.emitDecision({
      sessionID: event.sessionID,
      requestKind: analysis.kind,
      origin: isChild ? "plugin.subagent" : "plugin.prompt",
      chosen,
      reason: `${action}${viaIntent ? ":intent" : ""}${cooled ? ":cooled" : ""}${switched && currentKey ? ` from=${currentKey}` : ""}`,
      analysis,
      pool,
      excludedCount: routing.excluded.size,
    });

    if (this.config.debug) {
      const top = pool
        .slice(0, 4)
        .map((entry) => `${entry.candidate.key}:${entry.score.toFixed(1)}${entry.cooled ? "(cooling)" : ""}`)
        .join(", ");
      this.log(`debug prompt candidates=${pool.length} top=[${top}] analysis=${quote(analysis.summary, 160)}`);
    }
    
    logIfSlow("onPrompt", now() - start, 20);
  }

  async onRetry(event: RetryEventLike): Promise<void> {
    if (!this.config.enabled || !event?.sessionID) return;
    await this.ensureStateLoaded();
    const now = this.now();
    const failed = await this.resolveCandidate(event.model);
    if (!failed) {
      this.log(`retry-ignored error=${quote(describeError(event.error))} reason=no-model`);
      return;
    }
    const keys = candidateCooldownKeys(failed);
    const priorHits = previousHitsFor(this.state, keys, now);
    const assessment = assessFailure({
      candidate: failed,
      phase: "retry",
      error: (event.error ?? undefined) as RawFailure | undefined,
      now,
      previousHits: priorHits,
    });
    if (!assessment) {
      this.log(`retry-ignored model=${failed.key} error=${quote(describeError(event.error))}`);
      return;
    }

    const entries = recordAssessment(this.state, assessment, now);
    await this.persist();

    try {
      await this.host.reportCooldown?.(assessment.keys, assessment, now);
    } catch {
      // ignore
    }

    const session = this.ensureSession(event.sessionID, now, event.agent);
    session.excluded.add(failed.key);
    session.attempts += 1;
    session.currentKey = failed.key;

    const recorded = entries.find((entry) => entry.key === assessment.keys[0]);
    const cooldownMs = recorded ? Math.max(0, recorded.until - now) : assessment.cooldownMs;

    const result = await this.choose(session, session.analysis);
    if (!result) {
      this.log(
        `fallback action=none failed=${failed.key} kind=${assessment.kind} scope=${assessment.scope} error=${quote(assessment.reason)} cooldown=${formatDuration(cooldownMs)} keys=${assessment.keys.join(",")} attempt=${session.attempts}`,
      );
      // No candidate left to try: surface the provider error instead of retrying
      // the same doomed model until the request (or an autonomous task) times out.
      if (event.decision) event.decision = { retry: false };
      return;
    }
    const next = result.chosen.candidate;

    // A shared free tier (opencode:free / openrouter:free) is a single account-wide
    // bucket. Once it cools, every model in that bucket fails the same way, so
    // "falling back" to another model in the same exhausted bucket just burns the
    // retry budget and, for autonomous agents, the executor's task timeout. Stop
    // retrying and let the quota error surface.
    const exhaustedFreeBucket = assessment.scope === "opencode-free" || assessment.scope === "openrouter-free";
    if (exhaustedFreeBucket && candidateCooldownKeys(next).some((key) => assessment.keys.includes(key))) {
      this.log(
        `fallback action=halt failed=${failed.key} kind=${assessment.kind} scope=${assessment.scope} error=${quote(assessment.reason)} cooldown=${formatDuration(cooldownMs)} keys=${assessment.keys.join(",")} reason=free-tier-exhausted attempt=${session.attempts} session=${shortSession(event.sessionID)}`,
      );
      if (event.decision) event.decision = { retry: false };
      return;
    }

    const cooled = result.cooledOnly || Boolean(activeCooldown(this.state, next, now));
    const detail = `failed=${failed.key} kind=${assessment.kind} scope=${assessment.scope} error=${quote(assessment.reason)} cooldown=${formatDuration(cooldownMs)} keys=${assessment.keys.join(",")} next=${next.key} tier=${next.tierLabel}${cooled ? " cooled=true" : ""} attempt=${session.attempts} hits=${recorded?.hits ?? 1} session=${shortSession(event.sessionID)}`;

    if (this.config.dryRun) {
      this.log(`fallback action=plan ${detail}`);
      await this.emitDecision({
        sessionID: event.sessionID,
        requestKind: session.analysis.kind,
        origin: "plugin.retry",
        chosen: next,
        reason: `fallback:plan from=${failed.key} kind=${assessment.kind}`,
        analysis: session.analysis,
        pool: result.pool,
        excludedCount: session.excluded.size,
      });
      return;
    }
    try {
      await this.host.switchModel(event.sessionID, { providerID: next.providerID, id: next.id });
    } catch (error) {
      this.log(`fallback action=switch-failed ${detail} error=${quote(String(error))}`);
      return;
    }
    session.currentKey = next.key;
    if (event.decision) event.decision = { retry: true, delay: this.config.retryDelayMs };
    this.log(`fallback action=switch ${detail} delay=${this.config.retryDelayMs}ms`);
    await this.emitDecision({
      sessionID: event.sessionID,
      requestKind: session.analysis.kind,
      origin: "plugin.retry",
      chosen: next,
      reason: `fallback:switch from=${failed.key} kind=${assessment.kind}`,
      analysis: session.analysis,
      pool: result.pool,
      excludedCount: session.excluded.size,
    });
  }

  async onSubagentTool(event: ToolBeforeEventLike): Promise<void> {
    if (!this.config.enabled) return;
    if (event?.tool !== "subagent") return;
    const input = event.input;
    if (!input || typeof input !== "object" || Array.isArray(input)) return;
    const record = input as Record<string, unknown>;
    const agent = typeof record.agent === "string" ? record.agent : undefined;
    const promptText = typeof record.prompt === "string" ? record.prompt : "";
    await this.ensureStateLoaded();
    const now = this.now();
    const analysis = analyzePrompt(promptText, { subagentAgent: agent });
    const taskKind = analysis.kind;
    const pseudo: SessionRouting = {
      sessionID: `tool:${event.id ?? ""}`,
      analysis,
      excluded: new Set<string>(),
      attempts: 0,
      lastSeenAt: now,
      isChild: true,
      agent,
    };
    const result = await this.choose(pseudo, analysis);
    if (!result) {
      this.log(`subagent action=none agent=${agent ?? "-"} kind=${taskKind} task=${quote(analysis.taskText)}`);
      return;
    }
    const next = result.chosen.candidate;
    const cooled = result.cooledOnly || Boolean(activeCooldown(this.state, next, now));
    const ref = `${next.providerID}/${next.id}`;
    if (!this.config.dryRun) record.model = ref;
    this.rememberIntent({
      agent: agent?.trim().toLowerCase(),
      task: normalizeTaskText(promptText),
      modelKey: next.key,
      at: now,
    });
    const detail = `agent=${agent ?? "-"} kind=${taskKind} model=${next.key} tier=${next.tierLabel}${cooled ? " cooled=true" : ""} ref=${quote(ref)} task=${quote(analysis.taskText)}`;
    this.log(`subagent action=${this.config.dryRun ? "plan" : "set"} ${detail}`);
    if (cooled) {
      this.log(`subagent-cooling agent=${agent ?? "-"} model=${next.key} until=${result.chosen.cooldownUntil ?? "unknown"} task=${quote(analysis.taskText)}`);
    }
    await this.emitDecision({
      requestKind: analysis.kind,
      origin: "plugin.subagent_tool",
      chosen: next,
      reason: `subagent:${this.config.dryRun ? "plan" : "set"}${cooled ? ":cooled" : ""}`,
      analysis,
      pool: result.pool,
    });
  }

  async onHttpResponse(event: HttpResponseEventLike): Promise<void> {
    if (!this.config.enabled || !this.config.observeHttp) return;
    const status = Number(event?.response?.status ?? 0);
    const tracked = status === 401 || status === 402 || status === 403 || status === 404 || status === 429 || (status >= 500 && status <= 599);
    if (!tracked) return;
    await this.ensureStateLoaded();
    const now = this.now();
    const candidate = await this.resolveCandidate(event.model);
    if (!candidate) return;
    const keys = candidateCooldownKeys(candidate);
    const priorHits = previousHitsFor(this.state, keys, now);
    const assessment = assessFailure({
      candidate,
      phase: "http",
      status,
      headers: event.response?.headers,
      now,
      previousHits: priorHits,
    });
    if (!assessment) return;
    const entries = recordAssessment(this.state, assessment, now);
    await this.persist();
    try {
      await this.host.reportCooldown?.(assessment.keys, assessment, now);
    } catch {
      // ignore
    }
    const recorded = entries.find((entry) => entry.key === assessment.keys[0]);
    const cooldownMs = recorded ? Math.max(0, recorded.until - now) : assessment.cooldownMs;
    this.log(
      `observe action=cooldown status=${status} model=${candidate.key} kind=${assessment.kind} scope=${assessment.scope} cooldown=${formatDuration(cooldownMs)} keys=${assessment.keys.join(",")} request=${event.kind ?? "-"} hits=${recorded?.hits ?? 1}`,
    );
  }

  async onContext(event: ContextEventLike): Promise<Candidate> {
    if (!this.config.enabled) {
      const err = new Error("NO_ELIGIBLE_MODEL");
      (err as { code?: string }).code = "NO_ELIGIBLE_MODEL";
      throw err;
    }
    await this.ensureStateLoaded();
    const now = this.now();

    const messages = Array.isArray(event.messages) ? event.messages : [];
    let lastUserText = "";
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i];
      if (m && m.role === "user") {
        lastUserText = messageText(m.content);
        break;
      }
    }
    if (!lastUserText && messages.length > 0) {
      lastUserText = messageText(messages[messages.length - 1]?.content);
    }

    // Trim accumulated history/tool output before estimation so the provider
    // request (and the router's context fit test) sees the reduced request.
    const pruned = pruneRequestContext(
      {
        system: event.system as any,
        messages: messages as Array<{ role?: string; content?: unknown }>,
        tools: event.tools as any,
      },
      { budgetTokens: this.config.contextBudgetTokens },
    );
    let estimatedMessages = messages;
    if (pruned.pruned) {
      event.messages = pruned.messages;
      estimatedMessages = pruned.messages;
      this.log(
        `context action=prune before=${pruned.beforeTokens} after=${pruned.afterTokens} parts=${pruned.truncatedParts} session=${shortSession(event.sessionID)}`,
      );
    }

    const estimated = estimateRequestTokens({
      system: event.system as any,
      messages: estimatedMessages as Array<{ role?: string; content?: unknown }>,
      tools: event.tools as any,
    });

    const analysis = analyzePrompt(lastUserText, { outputReserve: this.config.outputReserve });
    if (estimated > analysis.estimatedTokens) analysis.estimatedTokens = estimated;

    // Auxiliary request kinds carry no meaningful task text; route them on the
    // cheap/summarization profile instead of the raw last-user text.
    if (event.kind === "title") analysis.kind = "quick";
    else if (event.kind === "compaction") analysis.kind = "explore";

    const sessionID = event.sessionID ?? "context";
    const session = this.ensureSession(sessionID, now, event.agent);
    session.analysis = analysis;
    session.lastSeenAt = now;

    // Explicit Quarterdeck manual override only; ignore OpenCode session model
    // picker selection so auto-routing can work.
    const pinned = this.config.manualModel;
    let chosen: Candidate | undefined;
    let pool: RankedCandidate[] = [];
    let reason = "context";
    if (pinned) {
      const candidates = await this.refreshCandidates();
      const candidate = candidates.find((c) => c.key === pinned || `${c.providerID}/${c.id}` === pinned);
      const feasible =
        !!candidate &&
        this.isEligible(candidate) &&
        !session.excluded.has(candidate.key) &&
        !activeCooldown(this.state, candidate, now) &&
        (analysis.requiredInputModalities.length === 0 ||
          analysis.requiredInputModalities.every((m: string) => candidate.inputModalities.includes(m))) &&
        fitsContext(candidate, analysis.estimatedTokens, analysis.outputReserve);
      if (!feasible) {
        const err = new Error("NO_ELIGIBLE_MODEL");
        (err as { code?: string }).code = "NO_ELIGIBLE_MODEL";
        throw err;
      }
      chosen = candidate;
      reason = "pinned";
    } else {
      const result = await this.choose(session, analysis);
      if (!result) {
        const err = new Error("NO_ELIGIBLE_MODEL");
        (err as { code?: string }).code = "NO_ELIGIBLE_MODEL";
        throw err;
      }
      pool = result.pool;
      // Reuse the model last used for this task kind when it stays viable, so a
      // multi-step session keeps one model per kind and preserves prompt cache.
      const locked = session.lockedByKind?.get(analysis.kind);
      chosen = (this.stickToCurrent(locked, analysis, pool, session.excluded) ?? result.chosen).candidate;
      session.lockedByKind ??= new Map();
      session.lockedByKind.set(analysis.kind, chosen.key);
      reason = result.cooledOnly || Boolean(activeCooldown(this.state, chosen, now)) ? "context:cooled" : "context";
    }
    await this.emitDecision({
      sessionID: event.sessionID ?? sessionID,
      requestKind: analysis.kind,
      origin: "plugin.context",
      chosen,
      reason,
      analysis,
      pool,
      excludedCount: session.excluded.size,
    });
    if (!this.config.dryRun) {
      event.model = { providerID: chosen!.providerID, id: chosen!.id };
    }
    session.currentKey = chosen!.key;
    return chosen!;
  }
}