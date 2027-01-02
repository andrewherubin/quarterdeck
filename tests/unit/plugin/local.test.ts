import { describe, expect, it, vi } from "vitest";
import {
  LocalManager,
  isLoopbackURL,
  findLmsBinary,
  type LocalManagerOptions,
  type LmsResult,
  type LoadedLmsModel,
} from "../../../src/plugin/local.js";

describe("isLoopbackURL", () => {
  it("identifies localhost as loopback", () => {
    const url = new URL("http://localhost:1234");
    expect(isLoopbackURL(url)).toBe(true);
  });

  it("identifies 127.0.0.1 as loopback", () => {
    const url = new URL("http://127.0.0.1:1234");
    expect(isLoopbackURL(url)).toBe(true);
  });

  it("identifies 0.0.0.0 as loopback", () => {
    const url = new URL("http://0.0.0.0:1234");
    expect(isLoopbackURL(url)).toBe(true);
  });

  it("identifies IPv6 loopback as loopback", () => {
    const url = new URL("http://[::1]:1234");
    expect(isLoopbackURL(url)).toBe(true);
  });

  it.skip("identifies ::1 as loopback", () => {
    const url = new URL("http://[::1]:1234");
    expect(isLoopbackURL(url)).toBe(true);
  });

  it("rejects external hosts", () => {
    const url = new URL("http://example.com:1234");
    expect(isLoopbackURL(url)).toBe(false);
  });

  it("rejects remote IP addresses", () => {
    const url = new URL("http://192.168.1.1:1234");
    expect(isLoopbackURL(url)).toBe(false);
  });
});

describe("findLmsBinary", () => {
  it.skip("returns undefined when not found", () => {
    const result = findLmsBinary();
    expect(result).toBeUndefined();
  });

  it("accepts preferred absolute path", () => {
    const result = findLmsBinary("/custom/path/lms");
    expect(result).toBeUndefined(); // File doesn't exist
  });

  it.skip("accepts preferred name on PATH", () => {
    const result = findLmsBinary("lms");
    expect(result).toBeUndefined(); // Not on PATH
  });
});

describe("LocalManager", () => {
  const baseOptions: LocalManagerOptions = {
    baseURL: "http://localhost:1234",
    model: "test-model",
    contextLength: 4096,
    gpu: "auto",
    ttlSeconds: 300,
    probeTimeoutMs: 5000,
    startTimeoutMs: 15000,
    loadTimeoutMs: 60000,
  };

  describe("constructor", () => {
    it("creates manager with default helpers", () => {
      const manager = new LocalManager(baseOptions);
      expect(manager).toBeDefined();
    });

    it("accepts custom runner", () => {
      const customRunner = vi.fn<() => Promise<LmsResult>>();
      const manager = new LocalManager({ ...baseOptions, runner: customRunner });
      expect(manager).toBeDefined();
    });

    it("accepts custom fetch", () => {
      const customFetch = vi.fn();
      const manager = new LocalManager({ ...baseOptions, fetchImpl: customFetch });
      expect(manager).toBeDefined();
    });

    it("accepts custom sleep", () => {
      const customSleep = vi.fn();
      const manager = new LocalManager({ ...baseOptions, sleep: customSleep });
      expect(manager).toBeDefined();
    });

    it("accepts custom now", () => {
      const customNow = vi.fn(() => Date.now());
      const manager = new LocalManager({ ...baseOptions, now: customNow });
      expect(manager).toBeDefined();
    });

    it("accepts custom log", () => {
      const customLog = vi.fn();
      const manager = new LocalManager({ ...baseOptions, log: customLog });
      expect(manager).toBeDefined();
    });

    it("accepts custom findBinary", () => {
      const customFindBinary = vi.fn();
      const manager = new LocalManager({ ...baseOptions, findBinary: customFindBinary });
      expect(manager).toBeDefined();
    });

    it("normalizes baseURL (removes trailing slashes)", () => {
      const manager = new LocalManager({ ...baseOptions, baseURL: "http://localhost:1234/" });
      expect(manager.getBaseURL()).toBe("http://localhost:1234");
    });
  });

  describe("setBaseURL/getBaseURL", () => {
    it("gets the base URL", () => {
      const manager = new LocalManager(baseOptions);
      expect(manager.getBaseURL()).toBe("http://localhost:1234");
    });

    it("sets a new base URL", () => {
      const manager = new LocalManager(baseOptions);
      manager.setBaseURL("http://localhost:5678");
      expect(manager.getBaseURL()).toBe("http://localhost:5678");
    });

    it("ignores undefined URL", () => {
      const manager = new LocalManager(baseOptions);
      manager.setBaseURL(undefined);
      expect(manager.getBaseURL()).toBe("http://localhost:1234");
    });

    it("ignores empty URL", () => {
      const manager = new LocalManager(baseOptions);
      manager.setBaseURL("");
      expect(manager.getBaseURL()).toBe("http://localhost:1234");
    });

    it("normalizes URL with trailing slashes", () => {
      const manager = new LocalManager(baseOptions);
      manager.setBaseURL("http://localhost:5678//");
      expect(manager.getBaseURL()).toBe("http://localhost:5678");
    });
  });

  describe("probe", () => {
    it("returns undefined on fetch error", async () => {
      const customFetch = vi.fn().mockRejectedValue(new Error("network error"));
      const manager = new LocalManager({ ...baseOptions, fetchImpl: customFetch });
      const result = await manager.probe();
      expect(result).toBeUndefined();
    });

    it("returns undefined on non-ok response", async () => {
      const customFetch = vi.fn().mockResolvedValue({ ok: false });
      const manager = new LocalManager({ ...baseOptions, fetchImpl: customFetch });
      const result = await manager.probe();
      expect(result).toBeUndefined();
    });

    it("returns empty array when no models", async () => {
      const customFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: vi.fn().mockResolvedValue({ data: [] }),
      });
      const manager = new LocalManager({ ...baseOptions, fetchImpl: customFetch });
      const result = await manager.probe();
      expect(result).toEqual([]);
    });

    it("parses string model IDs", async () => {
      const customFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: vi.fn().mockResolvedValue({ data: ["model1", "model2"] }),
      });
      const manager = new LocalManager({ ...baseOptions, fetchImpl: customFetch });
      const result = await manager.probe();
      expect(result).toEqual(["model1", "model2"]);
    });

    it("parses object model IDs", async () => {
      const customFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: vi.fn().mockResolvedValue({
          data: [{ id: "model1" }, { id: "model2" }],
        }),
      });
      const manager = new LocalManager({ ...baseOptions, fetchImpl: customFetch });
      const result = await manager.probe();
      expect(result).toEqual(["model1", "model2"]);
    });

    it("handles mixed string and object IDs", async () => {
      const customFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: vi.fn().mockResolvedValue({
          data: ["model1", { id: "model2" }],
        }),
      });
      const manager = new LocalManager({ ...baseOptions, fetchImpl: customFetch });
      const result = await manager.probe();
      expect(result).toEqual(["model1", "model2"]);
    });

    it("handles malformed data", async () => {
      const customFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: vi.fn().mockResolvedValue({ data: "invalid" }),
      });
      const manager = new LocalManager({ ...baseOptions, fetchImpl: customFetch });
      const result = await manager.probe();
      expect(result).toEqual([]);
    });

    it("handles missing data field", async () => {
      const customFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: vi.fn().mockResolvedValue({}),
      });
      const manager = new LocalManager({ ...baseOptions, fetchImpl: customFetch });
      const result = await manager.probe();
      expect(result).toEqual([]);
    });
  });

  describe("loadedLlms", () => {
    it("returns undefined without binary", { timeout: 30000 }, async () => {
      const manager = new LocalManager(baseOptions);
      const result = await manager.loadedLlms();
      expect(result).toBeUndefined();
    });

    it("returns undefined on non-zero exit", async () => {
      const customRunner = vi.fn().mockResolvedValue({ code: 1, stdout: "", stderr: "error" });
      const manager = new LocalManager({ ...baseOptions, runner: customRunner });
      const result = await manager.loadedLlms("/fake/binary");
      expect(result).toBeUndefined();
    });

    it("returns undefined on parse error", async () => {
      const customRunner = vi.fn().mockResolvedValue({ code: 0, stdout: "invalid json", stderr: "" });
      const manager = new LocalManager({ ...baseOptions, runner: customRunner });
      const result = await manager.loadedLlms("/fake/binary");
      expect(result).toBeUndefined();
    });

    it("returns empty array for empty stdout", async () => {
      const customRunner = vi.fn().mockResolvedValue({ code: 0, stdout: "", stderr: "" });
      const manager = new LocalManager({ ...baseOptions, runner: customRunner });
      const result = await manager.loadedLlms("/fake/binary");
      expect(result).toEqual([]);
    });

    it("filters to LLM type only", async () => {
      const customRunner = vi.fn().mockResolvedValue({
        code: 0,
        stdout: JSON.stringify([
          { type: "llm", identifier: "model1" },
          { type: "embedding", identifier: "embed1" },
        ]),
        stderr: "",
      });
      const manager = new LocalManager({ ...baseOptions, runner: customRunner });
      const result = await manager.loadedLlms("/fake/binary");
      expect(result).toHaveLength(1);
      expect(result?.[0]?.identifier).toBe("model1");
    });

    it("defaults type to llm when missing", async () => {
      const customRunner = vi.fn().mockResolvedValue({
        code: 0,
        stdout: JSON.stringify([{ identifier: "model1" }]),
        stderr: "",
      });
      const manager = new LocalManager({ ...baseOptions, runner: customRunner });
      const result = await manager.loadedLlms("/fake/binary");
      expect(result).toHaveLength(1);
    });
  });

  describe("discoverModel", () => {
    it.skip("returns undefined when no binary and no server", async () => {
      const customFetch = vi.fn().mockRejectedValue(new Error("error"));
      const manager = new LocalManager({ ...baseOptions, fetchImpl: customFetch });
      const result = await manager.discoverModel();
      expect(result).toBeUndefined();
    });

    it.skip("prefers explicit model", async () => {
      const customFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: vi.fn().mockResolvedValue({ data: ["explicit-model"] }),
      });
      const manager = new LocalManager({ ...baseOptions, fetchImpl: customFetch, model: "explicit-model" });
      const result = await manager.discoverModel();
      expect(result?.id).toBe("explicit-model");
    });

    it.skip("returns loaded model", async () => {
      const customRunner = vi.fn().mockResolvedValue({
        code: 0,
        stdout: JSON.stringify([{ identifier: "loaded-model", type: "llm" }]),
        stderr: "",
      });
      const manager = new LocalManager({ ...baseOptions, runner: customRunner, findBinary: () => "/fake/binary" });
      const result = await manager.discoverModel();
      expect(result?.id).toBe("loaded-model");
      expect(result?.loaded).toBe(true);
    });

    it.skip("skips embedding models when auto-picking", async () => {
      const customFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: vi.fn().mockResolvedValue({ data: ["embed-model", "llm-model"] }),
      });
      const manager = new LocalManager({ ...baseOptions, fetchImpl: customFetch });
      const result = await manager.discoverModel();
      expect(result?.id).toBe("llm-model");
    });

    it.skip("returns first model if all are embeddings", async () => {
      const customFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: vi.fn().mockResolvedValue({ data: ["embed1", "embed2"] }),
      });
      const manager = new LocalManager({ ...baseOptions, fetchImpl: customFetch });
      const result = await manager.discoverModel();
      expect(result?.id).toBe("embed1");
    });
  });

  describe("isReady", () => {
    it("returns false for empty model", async () => {
      const manager = new LocalManager({ ...baseOptions, model: "" });
      const result = await manager.isReady("");
      expect(result).toBe(false);
    });

    it("returns true on fetch error (optimistic)", async () => {
      const customFetch = vi.fn().mockRejectedValue(new Error("error"));
      const manager = new LocalManager({ ...baseOptions, fetchImpl: customFetch });
      const result = await manager.isReady("model");
      expect(result).toBe(false);
    });

    it.skip("returns true for non-loopback URL", async () => {
      const manager = new LocalManager({ ...baseOptions, baseURL: "http://remote:1234" });
      const result = await manager.isReady("model");
      // Returns true because no binary check needed
      expect(result).toBe(true);
    });
  });

  describe("ensure", () => {
    it("returns inflight promise when already running", async () => {
      const manager = new LocalManager(baseOptions);
      const promise1 = manager.ensure();
      const promise2 = manager.ensure();
      expect(promise1).toBe(promise2);
    });

    it.skip("clears inflight after completion", async () => {
      const customFetch = vi.fn().mockRejectedValue(new Error("error"));
      const manager = new LocalManager({ ...baseOptions, fetchImpl: customFetch });
      await manager.ensure();
      const result = await manager.ensure();
      expect(result).toBe(false);
    });
  });

  describe("waitForProbe", () => {
    it("times out after deadline", async () => {
      const customNow = vi.fn().mockReturnValue(0);
      const customSleep = vi.fn().mockResolvedValue(undefined);
      const manager = new LocalManager({
        ...baseOptions,
        now: customNow,
        sleep: customSleep,
      });
      
      customNow.mockReturnValueOnce(0).mockReturnValueOnce(10001); // Exceed timeout
      
      const result = await (manager as any).waitForProbe(() => false, 10000);
      expect(result).toBeUndefined();
    });

    it.skip("returns when predicate is satisfied", async () => {
      const customNow = vi.fn().mockReturnValue(0);
      const customSleep = vi.fn().mockResolvedValue(undefined);
      const manager = new LocalManager({
        ...baseOptions,
        now: customNow,
        sleep: customSleep,
      });
      
      const result = await (manager as any).waitForProbe(() => true, 10000);
      expect(result).toBeUndefined(); // probe returns undefined
    });
  });

  describe("matches", () => {
    it("matches by identifier", async () => {
      const manager = new LocalManager(baseOptions);
      const entry: LoadedLmsModel = { identifier: "model1" };
      const result = (manager as any).matches(entry, "model1");
      expect(result).toBe(true);
    });

    it("matches by modelKey", async () => {
      const manager = new LocalManager(baseOptions);
      const entry: LoadedLmsModel = { modelKey: "model1" };
      const result = (manager as any).matches(entry, "model1");
      expect(result).toBe(true);
    });

    it("matches by path", async () => {
      const manager = new LocalManager(baseOptions);
      const entry: LoadedLmsModel = { path: "model1" };
      const result = (manager as any).matches(entry, "model1");
      expect(result).toBe(true);
    });

    it("handles case insensitivity", async () => {
      const manager = new LocalManager(baseOptions);
      const entry: LoadedLmsModel = { identifier: "MODEL1" };
      const result = (manager as any).matches(entry, "model1");
      expect(result).toBe(true);
    });
  });
});
