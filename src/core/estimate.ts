import type { Candidate } from "./types.js";
import { now, logIfSlow } from "./perf-timing.js";

export interface EstimateRequest {
  system?: string | Array<{ text?: string; type?: string; [key: string]: unknown }>;
  messages?: Array<{ role?: string; content?: unknown }>;
  tools?: Record<string, { description?: string; input?: unknown; inputSchema?: unknown }>;
  attachments?: Array<{ kind?: string }>;
}

/** Simple LRU cache for text token estimations. */
class TokenCache {
  private readonly cache = new Map<string, number>();
  private readonly maxEntries: number;

  constructor(maxEntries: number = 500) {
    this.maxEntries = maxEntries;
  }

  get(key: string): number | undefined {
    return this.cache.get(key);
  }

  set(key: string, value: number): void {
    if (this.cache.size >= this.maxEntries) {
      // Remove oldest entry (first inserted)
      const firstKey = this.cache.keys().next().value;
      if (firstKey) this.cache.delete(firstKey);
    }
    this.cache.set(key, value);
  }

  clear(): void {
    this.cache.clear();
  }

  get size(): number {
    return this.cache.size;
  }
}

const textTokenCache = new TokenCache(500);

// Fast hash for cache keys (FNV-1a variant)
function fastHash(str: string): string {
  if (str.length < 50) return str; // Short strings as-is
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash.toString(36) + str.length.toString(36);
}

function systemToText(system: EstimateRequest["system"]): string {
  if (system == null) return "";
  if (typeof system === "string") return system;
  if (Array.isArray(system)) {
    return system
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object") {
          if (typeof part.text === "string") return part.text;
          try {
            return JSON.stringify(part);
          } catch {
            return String(part);
          }
        }
        return String(part);
      })
      .join("\n");
  }
  try {
    return JSON.stringify(system);
  } catch {
    return String(system);
  }
}

function stringifyContent(content: unknown): string {
  if (content == null) return "";
  if (typeof content === "string") return content;
  if (typeof content === "number" || typeof content === "boolean") return String(content);
  if (Array.isArray(content)) return content.map(stringifyContent).join("\n");
  if (typeof content === "object") {
    const obj = content as Record<string, unknown>;
    if (typeof obj.text === "string") return obj.text;
    if (typeof obj.content === "string") return obj.content;
    try {
      return JSON.stringify(obj);
    } catch {
      return String(obj);
    }
  }
  return String(content);
}

function messagesToText(messages: EstimateRequest["messages"]): { text: string; count: number } {
  let text = "";
  let count = 0;
  for (const message of messages ?? []) {
    count += 1;
    if (message?.role) text += `${message.role}: `;
    text += stringifyContent(message?.content);
    text += "\n";
  }
  return { text, count };
}

function toolsToText(tools: EstimateRequest["tools"]): string {
  if (!tools) return "";
  return Object.entries(tools)
    .map(([name, tool]) => {
      const description = tool?.description ?? "";
      const schema = tool?.inputSchema ?? tool?.input;
      let schemaText = "";
      if (schema != null) {
        try {
          schemaText = JSON.stringify(schema);
        } catch {
          schemaText = String(schema);
        }
      }
      return `${name}: ${description}\n${schemaText}`;
    })
    .join("\n");
}

function attachmentTokens(attachments: EstimateRequest["attachments"]): number {
  let total = 0;
  for (const attachment of attachments ?? []) {
    const kind = String(attachment?.kind ?? "").toLowerCase();
    if (kind === "image") total += 1000;
    else if (kind === "pdf") total += 2000;
    else if (kind === "audio" || kind === "video") total += 1000;
    else total += 500;
  }
  return total;
}

export function estimateRequestTokens(request: EstimateRequest): number {
  const start = now();
  
  // Create cache key from request structure
  const systemText = systemToText(request?.system);
  const { text: messagesText, count: messageCount } = messagesToText(request?.messages);
  const toolsText = toolsToText(request?.tools);
  const allText = [systemText, messagesText, toolsText].filter(Boolean).join("\n");
  
  // Use cache for repeated estimations
  const cacheKey = fastHash(allText);
  const cached = textTokenCache.get(cacheKey);
  if (cached !== undefined) {
    logIfSlow("estimate.cached", now() - start, 1);
    return cached;
  }
  
  const charTokens = allText.length / 3.6;
  const overhead = messageCount * 8 + 64;
  const tokens = Math.ceil(charTokens + overhead + attachmentTokens(request?.attachments));
  
  textTokenCache.set(cacheKey, tokens);
  logIfSlow("estimate.request", now() - start, 10);
  return tokens;
}

export function fitsContext(candidate: Candidate, estimatedInput: number, outputReserve?: number): boolean {
  const reserve = outputReserve ?? (candidate.local ? 1024 : 4096);
  const factor = candidate.local ? 0.9 : 0.95;
  const estimated = candidate.local
    ? Math.max(estimatedInput, Math.ceil(estimatedInput * 1.4) + 1200)
    : estimatedInput;
  const required = estimated + reserve;
  return required <= candidate.context * factor;
}
