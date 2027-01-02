import type { PromptAnalysis } from "./classify.js";
import {
  candidateFromRef,
  cooldownModelKey,
  cooldownProviderKey,
  isLocalProvider,
  modelKey,
  type Candidate,
  type ModelRefLike,
  type RawModel,
  type RawProvider,
  type RouterState,
} from "./types.js";

export { isLocalProvider };
import { fitsContext as fitsContextEstimate } from "./estimate.js";
import { now, logIfSlow } from "./perf-timing.js";

export interface RankingOptions {
  now: number;
  allowPaid: boolean;
  excludeKeys?: ReadonlySet<string>;
  onlyNotCooling?: boolean;
}

export interface NormalizeOptions {
  /** When true (default), the local tier is tried before metered pay-per-token models. */
  localBeforePaid?: boolean;
  /** Cap local model context to the actual configured load size (LM Studio may advertise larger). */
  localContextLength?: number;
}

export interface RankedCandidate {
  candidate: Candidate;
  score: number;
  quality: number;
  penalty: number;
  cooled: boolean;
  cooldownUntil?: number;
  cooldownKey?: string;
}

export const TIER_LOCAL = 0;
export const TIER_FREE = 1;
export const TIER_SUBSCRIPTION = 2;
export const TIER_PAID = 3;

const BLOCKED_STATUS = new Set(["disabled", "inactive", "unavailable", "deprecated", "removed"]);

// Pre-compiled regex patterns for model family detection (order matters - first match wins)
const FAMILY_BASES: Array<[RegExp, number]> = [
  [/\bdeepseek\b/, 78],
  [/\bglm\b/, 76],
  [/\bkimi\b/, 76],
  [/\bmuse\b/, 74],
  [/\bqwen\b/, 74],
  [/\bgemini\b/, 74],
  [/\bclaude\b/, 74],
  [/\bgpt\b/, 74],
  [/\bgrok\b/, 74],
  [/\bnemotron\b/, 72],
  [/\bmimo\b/, 72],
  [/\bminimax\b/, 70],
  [/\bhy4\b|\bhy-flash\b/, 70],
  [/\bflint\b/, 68],
  [/\biceman\b/, 68],
  [/\bgemma\b/, 68],
  [/\blongcat\b/, 68],
  [/\bstep\b/, 68],
  [/\bhermes\b/, 68],
  [/\bsubq\b|\bsavant\b/, 66],
  [/\bmistral\b/, 66],
  [/\bintellect\b/, 64],
  [/\bparticle\b/, 64],
  [/\btoolcall\b/, 64],
  [/\bllama\b/, 62],
  [/\bbig[- ]?pickle\b/, 62],
  [/\bphi\b/, 58],
  [/\blfm\b/, 42],
  [/\bauto\b|\bfusion\b|\bpareto\b/, 45],
];

// Pre-compiled feature detection patterns
const FLASH_PATTERN = /\b(flash|fast|lightning|mini|nano|haiku|lite|air)\b/;
const PRO_PATTERN = /\b(pro|max|ultra|opus|sonnet|plus|heavy|super|frontier|large)\b/;
const REASON_PATTERN = /\b(reasoning|reasoner|thinking|think|r1|qwq|o1|o3|o4)\b|deepseek-r/;
const CODER_PATTERN = /\b(coder|coding|toolcall|devstral|swe)\b|pareto-code/;
const VISION_PATTERN = /\b(vl|vision|omni|multimodal)\b/;
const TINY_PATTERN = /\b[0-4](?:\.\d+)?b\b/;
const LIGHTNING_PATTERN = /\blightning\b/;

// Pre-compiled task-specific patterns
const CODING_FAMILIES = /(?:deepseek|glm|kimi|mimo|qwen|minimax|gpt|claude)/;

// Local provider detection lives in types.ts (shared with candidateFromRef). It is based on
// known local provider IDs, never on loopback base URL: users run ordinary OpenAI-compatible
// providers on localhost and those must not be treated as the managed local fallback.

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function costTiersOf(raw: RawModel): { input: number; output: number }[] {
  const list = Array.isArray(raw.cost) ? raw.cost : raw.cost ? [raw.cost] : [];
  return list.map((tier) => ({
    input: Math.max(0, finiteNumber(tier?.input) ?? 0),
    output: Math.max(0, finiteNumber(tier?.output) ?? 0),
  }));
}

function isOpenRouterExplicitFree(id: string): boolean {
  return id.endsWith(":free") || id === "openrouter/free";
}

function tierFor(
  providerID: string,
  free: boolean,
  local: boolean,
  subscription: boolean,
  _localBeforePaid: boolean,
): { tier: number; label: string } {
  if (local) return { tier: TIER_LOCAL, label: "local" };
  if (free) {
    const label =
      providerID === "opencode"
        ? "free:opencode"
        : providerID === "opencode-go"
          ? "free:opencode-go"
          : providerID === "openrouter"
            ? "free:openrouter"
            : "free:custom";
    return { tier: TIER_FREE, label };
  }
  if (subscription) return { tier: TIER_SUBSCRIPTION, label: "subscription:opencode-go" };
  return { tier: TIER_PAID, label: "paid" };
}

export function isSubscriptionProvider(providerID: string): boolean {
  return providerID === "opencode-go";
}

/** Turn OpenCode's model inventory into router candidates. */
export function normalizeModels(
  models: readonly RawModel[],
  providers: readonly RawProvider[] = [],
  options: NormalizeOptions = {},
): Candidate[] {
  const localBeforePaid = options.localBeforePaid ?? true;
  const providerMap = new Map(providers.map((provider) => [provider.id, provider]));
  const seen = new Set<string>();
  const result: Candidate[] = [];

  for (const raw of models) {
    const id = String(raw?.id ?? raw?.modelID ?? "").trim();
    const providerID = String(raw?.providerID ?? "").trim();
    if (!id || !providerID) continue;
    const key = modelKey(providerID, id);
    if (seen.has(key)) continue;

    const type = raw.type ?? "chat";
    if (type !== "chat") continue;
    if (raw.enabled === false) continue;
    if (raw.status && BLOCKED_STATUS.has(raw.status.toLowerCase())) continue;
    if (raw.capabilities?.tools === false) continue;
    const outputs = raw.capabilities?.output;
    if (Array.isArray(outputs) && outputs.length > 0 && !outputs.includes("text")) continue;

    const provider = providerMap.get(providerID);
    if (provider?.activation === "disabled") continue;
    const rawBaseURL = typeof raw.settings?.baseURL === "string" ? raw.settings.baseURL : undefined;
    const providerBaseURL = typeof provider?.settings?.baseURL === "string" ? provider.settings.baseURL : undefined;
    const baseURL = rawBaseURL ?? providerBaseURL;
    const local = isLocalProvider(providerID);
    const costTiers = costTiersOf(raw);
    const explicitZero = costTiers.length > 0 && costTiers.every((tier) => tier.input === 0 && tier.output === 0);
    // OpenRouter exposes meta-routers (auto/fusion/pareto-code) with empty prices; they can route to paid models.
    const openRouterSafe = providerID !== "openrouter" || isOpenRouterExplicitFree(id);
    const free = !local && explicitZero && openRouterSafe;
    const subscription = !free && !local && isSubscriptionProvider(providerID);
    const { tier, label } = tierFor(providerID, free, local, subscription, localBeforePaid);

    const inputPrice = costTiers.length ? Math.min(...costTiers.map((entry) => entry.input)) : 0;
    const outputPrice = costTiers.length ? Math.min(...costTiers.map((entry) => entry.output)) : 0;
    const rawContext = finiteNumber(raw.limit?.context) ?? 128_000;
    const configuredLocalContext = options.localContextLength;
    const context = local && configuredLocalContext && configuredLocalContext > 0
      ? Math.min(rawContext, configuredLocalContext)
      : rawContext;
    const maxOutput = finiteNumber(raw.limit?.output) ?? 16_384;
    const inputModalities = Array.isArray(raw.capabilities?.input) && raw.capabilities.input.length
      ? raw.capabilities.input.map((item) => String(item).toLowerCase())
      : ["text"];

    seen.add(key);
    result.push({
      key,
      providerID,
      id,
      name: raw.name || id,
      family: raw.family,
      context: Math.max(0, context),
      maxOutput: Math.max(0, maxOutput),
      inputModalities,
      tools: true,
      status: raw.status,
      enabled: true,
      costTiers,
      inputPrice,
      outputPrice,
      free,
      local,
      tier,
      tierLabel: label,
      providerName: provider?.name,
      baseURL,
      raw,
    });
  }
  return result;
}

export function candidateFromModelRef(ref: ModelRefLike, model?: Candidate): Candidate {
  return model ?? candidateFromRef(ref);
}

export function candidateCooldownKeys(candidate: Candidate): string[] {
  const keys = [cooldownModelKey(candidate.key), cooldownProviderKey(candidate.providerID)];
  if (candidate.free && candidate.providerID === "openrouter") keys.push("openrouter:free");
  if (candidate.free && candidate.providerID === "opencode") keys.push("opencode:free");
  return keys;
}

export function activeCooldown(
  state: RouterState,
  candidate: Candidate,
  now: number,
): { entry: RouterState["cooldowns"][string]; key: string } | undefined {
  let best: { entry: RouterState["cooldowns"][string]; key: string } | undefined;
  for (const key of candidateCooldownKeys(candidate)) {
    const entry = state.cooldowns[key];
    if (!entry || entry.until <= now) continue;
    if (!best || entry.until > best.entry.until) best = { entry, key };
  }
  return best;
}

interface ModelFlags {
  base: number;
  flash: boolean;
  pro: boolean;
  reason: boolean;
  coder: boolean;
  visionName: boolean;
  tiny: boolean;
  lightning: boolean;
}

// Cache model flags by candidate key to avoid re-computation
const flagsCache = new Map<string, ModelFlags>();
const MAX_FLAGS_CACHE = 200;

function flagsFor(candidate: Candidate): ModelFlags {
  // Check cache first
  const cached = flagsCache.get(candidate.key);
  if (cached) return cached;
  
  const text = `${candidate.providerID} ${candidate.id} ${candidate.name} ${candidate.family ?? ""}`.toLowerCase();
  let base = 55;
  for (const [pattern, value] of FAMILY_BASES) {
    if (pattern.test(text)) {
      base = value;
      break;
    }
  }
  const result: ModelFlags = {
    base,
    flash: FLASH_PATTERN.test(text),
    pro: PRO_PATTERN.test(text),
    reason: REASON_PATTERN.test(text),
    coder: CODER_PATTERN.test(text),
    visionName: VISION_PATTERN.test(text),
    tiny: TINY_PATTERN.test(text),
    lightning: LIGHTNING_PATTERN.test(text),
  };
  
  // Update cache with LRU eviction
  if (flagsCache.size >= MAX_FLAGS_CACHE) {
    const firstKey = flagsCache.keys().next().value;
    if (firstKey) flagsCache.delete(firstKey);
  }
  flagsCache.set(candidate.key, result);
  
  return result;
}

/** Capability/quality heuristic. Exposed for tests and tuning; higher is better. */
export function scoreModel(candidate: Candidate, analysis: PromptAnalysis): number {
  const flags = flagsFor(candidate);
  const text = `${candidate.id} ${candidate.name}`.toLowerCase();
  let bonus = 0;
  if (flags.pro) bonus += 4;
  if (flags.flash) bonus -= 4;
  if (flags.reason) bonus += 5;
  if (flags.coder) bonus += 4;
  if (flags.tiny) bonus -= 12;

  const raw = flags.base + bonus;
  const context = candidate.context;
  const projected = analysis.sessionInputTokens + analysis.estimatedTokens;
  const heavySession = projected > 120_000;
  const longCtx = context >= 1_000_000 ? 2 : context >= 500_000 ? 1 : 0;
  const sessionCtxPenalty = heavySession && context < 200_000 ? -4 : 0;
  const outputReserve = analysis.outputReserve ?? (candidate.local ? 1024 : 4096);
  const required = projected + outputReserve;
  const oversizePenalty =
    analysis.kind !== "explore" && context > Math.max(4 * required, 262_144) ? -3 : 0;
  const ctxBonus = longCtx + sessionCtxPenalty + oversizePenalty;

  const hasImage = candidate.inputModalities.includes("image");
  const hasVideo = candidate.inputModalities.includes("video");
  const hasAudio = candidate.inputModalities.includes("audio");
  const hasPdf = candidate.inputModalities.includes("pdf");

  switch (analysis.kind) {
    case "coding":
      return raw + (flags.coder ? 3 : 0) + (CODING_FAMILIES.test(text) ? 6 : 0) + (flags.tiny ? -8 : 0) + ctxBonus;
    case "reasoning":
      return raw + (flags.reason ? 4 : 0) + (flags.pro ? 3 : 0) + (flags.tiny ? -8 : 0) + ctxBonus;
    case "writing":
      return raw * 0.85 + bonus * 0.15 + (flags.pro ? 1 : 0) - (flags.coder ? 3 : 0) - (flags.tiny ? 4 : 0) + ctxBonus * 0.5;
    case "quick":
      return raw * 0.5 + (flags.flash ? 8 : 0) + (flags.lightning ? 4 : 0) + (flags.tiny ? 2 : 0) - (flags.pro ? 2 : 0) - (flags.reason ? 6 : 0);
    case "vision":
      return raw + bonus + (hasImage ? 5 : 0) + (hasVideo ? 2 : 0) + (hasAudio ? 1 : 0) + (hasPdf ? 1 : 0) + (flags.visionName ? 4 : 0) + (flags.tiny ? -6 : 0) + ctxBonus;
    case "explore":
      return raw * 0.5 + (flags.flash ? 6 : 0) + (flags.lightning ? 6 : 0) + (flags.coder ? 1 : 0) + (context >= 1_000_000 ? 5 : context >= 500_000 ? 3 : 0) - (flags.tiny ? 4 : 0) - (flags.reason ? 4 : 0);
    case "general":
    default:
      return raw + (flags.pro ? 2 : 0) + (flags.tiny ? -4 : 0) + ctxBonus;
  }
}

function costPenalty(candidate: Candidate): number {
  const label = candidate.tierLabel;
  if (label.startsWith("free") || label === "local") return 0;
  const rawCost = Math.max(0, candidate.inputPrice) + 0.5 * Math.max(0, candidate.outputPrice);
  const multiplier = label.startsWith("subscription") ? 2 : 4;
  return Math.log1p(rawCost) * multiplier;
}

function supportsRequiredModalities(candidate: Candidate, analysis: PromptAnalysis): boolean {
  if (analysis.requiredInputModalities.length === 0) return true;
  return analysis.requiredInputModalities.every((modality) => candidate.inputModalities.includes(modality));
}

function fitsContext(candidate: Candidate, analysis: PromptAnalysis): boolean {
  return fitsContextEstimate(candidate, analysis.estimatedTokens, analysis.outputReserve);
}

/**
 * Local models are tiny and should serve lightweight tasks (greetings, short replies), not
 * coding/reasoning/exploration. For those tasks they are only a fallback when nothing better
 * is available. This prevents a small local model from capturing every request just because
 * it fits the context window.
 */
function localPreferredFor(analysis: PromptAnalysis): boolean {
  return analysis.kind === "quick";
}

/**
 * Rank candidates for a prompt/request. Non-cooling candidates always beat cooling ones.
 * Within each bucket: local wins for quick tasks (tier 0), otherwise cloud tiers come first
 * (free -> subscription -> paid) and local is a fallback; within a tier, higher score then
 * lower price.
 */
export function rankCandidates(
  candidates: readonly Candidate[],
  analysis: PromptAnalysis,
  state: RouterState,
  options: RankingOptions,
): RankedCandidate[] {
  const start = now();
  const { now: nowMs, allowPaid, excludeKeys, onlyNotCooling } = options;

  let pool = candidates.filter((candidate) => {
    if (excludeKeys?.has(candidate.key)) return false;
    if (!allowPaid && candidate.tierLabel === "paid") return false;
    return true;
  });

  // Respect requested input modalities if at least one candidate supports them.
  if (analysis.requiredInputModalities.length > 0) {
    const modalityFit = pool.filter((candidate) => supportsRequiredModalities(candidate, analysis));
    if (modalityFit.length > 0) pool = modalityFit;
  }

  // Drop models that cannot hold the prompt when any candidate can. Local models are always
  // excluded if they cannot fit, so we never send an oversized prompt to a tiny local window.
  const contextFit = pool.filter((candidate) => fitsContext(candidate, analysis));
  pool = contextFit.length > 0 ? contextFit : pool.filter((candidate) => !candidate.local);

  const ranked: RankedCandidate[] = [];
  for (const candidate of pool) {
    const active = activeCooldown(state, candidate, nowMs);
    const cooled = Boolean(active);
    if (onlyNotCooling && cooled) continue;
    const quality = scoreModel(candidate, analysis);
    const penalty = costPenalty(candidate);
    ranked.push({
      candidate,
      quality,
      penalty,
      score: quality - penalty,
      cooled,
      cooldownUntil: active?.entry.until,
      cooldownKey: active?.key,
    });
  }

  const preferLocal = localPreferredFor(analysis);
  const order = (candidate: Candidate): number => {
    if (preferLocal) return candidate.tier;
    if (candidate.local) return TIER_SUBSCRIPTION + 0.5;
    if (candidate.tier === TIER_FREE || candidate.tier === TIER_SUBSCRIPTION) return TIER_FREE;
    return candidate.tier;
  };
  ranked.sort((a, b) => {
    if (a.cooled !== b.cooled) return a.cooled ? 1 : -1;
    if (a.cooled && b.cooled) {
      const untilA = a.cooldownUntil ?? Number.POSITIVE_INFINITY;
      const untilB = b.cooldownUntil ?? Number.POSITIVE_INFINITY;
      if (untilA !== untilB) return untilA - untilB;
    }
    const orderA = order(a.candidate);
    const orderB = order(b.candidate);
    if (orderA !== orderB) return orderA - orderB;
    if (b.score !== a.score) return b.score - a.score;
    const priceA = a.candidate.inputPrice + a.candidate.outputPrice;
    const priceB = b.candidate.inputPrice + b.candidate.outputPrice;
    if (priceA !== priceB) return priceA - priceB;
    return a.candidate.key.localeCompare(b.candidate.key);
  });
  
  logIfSlow("rank", now() - start, 5);
  return ranked;
}

export function formatCandidate(candidate: Candidate): string {
  return `${candidate.key} [${candidate.tierLabel}]`;
}
