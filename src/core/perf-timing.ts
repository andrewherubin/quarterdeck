/**
 * Lightweight performance timing utilities for routing operations.
 * Zero dependencies - uses only performance.now() or Date.now() fallback.
 */

export interface TimingMark {
  name: string;
  durationMs: number;
  timestamp: number;
}

export interface TimingSession {
  id: string;
  marks: TimingMark[];
  startedAt: number;
}

const hasPerformanceNow = typeof performance !== "undefined" && typeof performance.now === "function";

export function now(): number {
  return hasPerformanceNow ? performance.now() : Date.now();
}

export function elapsed(start: number): number {
  return now() - start;
}

export function measure<T>(_name: string, fn: () => T): { result: T; durationMs: number } {
  const start = now();
  const result = fn();
  const durationMs = elapsed(start);
  return { result, durationMs };
}

export async function measureAsync<T>(_name: string, fn: () => Promise<T>): Promise<{ result: T; durationMs: number }> {
  const start = now();
  const result = await fn();
  const durationMs = elapsed(start);
  return { result, durationMs };
}

/**
 * Simple in-memory performance log for the current process lifetime.
 * Keeps last N entries to avoid unbounded growth.
 */
export class PerfLog {
  private readonly entries: TimingMark[] = [];
  private readonly maxEntries: number;

  constructor(maxEntries: number = 1000) {
    this.maxEntries = maxEntries;
  }

  record(name: string, durationMs: number): void {
    const entry: TimingMark = { name, durationMs, timestamp: Date.now() };
    this.entries.push(entry);
    if (this.entries.length > this.maxEntries) {
      this.entries.shift();
    }
  }

  getEntries(): readonly TimingMark[] {
    return [...this.entries];
  }

  getStats(namePattern?: string): { count: number; avg: number; min: number; max: number; p50: number; p95: number; p99: number } {
    const entries = namePattern ? this.entries.filter((e) => e.name.includes(namePattern)) : this.entries;
    if (entries.length === 0) {
      return { count: 0, avg: 0, min: 0, max: 0, p50: 0, p95: 0, p99: 0 };
    }
    const durations = entries.map((e) => e.durationMs).sort((a, b) => a - b);
    const sum = durations.reduce((a, b) => a + b, 0);
    const pick = (q: number) => durations[Math.min(durations.length - 1, Math.floor(q * durations.length))];
    return {
      count: durations.length,
      avg: sum / durations.length,
      min: durations[0] ?? 0,
      max: durations[durations.length - 1] ?? 0,
      p50: pick(0.5),
      p95: pick(0.95),
      p99: pick(0.99),
    };
  }

  clear(): void {
    this.entries.length = 0;
  }
}

/** Global performance log instance for routing metrics. */
export const routingPerfLog = new PerfLog(2000);

/** Log slow operations above threshold (ms). */
export function logIfSlow(name: string, durationMs: number, thresholdMs: number = 50): void {
  routingPerfLog.record(name, durationMs);
  if (durationMs > thresholdMs) {
    // In daemon context, this would be logged; plugin context just records
    const msg = `slow-op name=${name} duration=${durationMs.toFixed(2)}ms threshold=${thresholdMs}ms`;
    if (typeof console !== "undefined" && typeof console.log === "function") {
      console.log(msg);
    }
  }
}
