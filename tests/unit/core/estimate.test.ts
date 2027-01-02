import { describe, expect, it } from "vitest";
import { estimateRequestTokens } from "../../../src/core/estimate.js";

describe("estimateRequestTokens", () => {
  it("returns consistent results for repeated requests", () => {
    const request = {
      messages: [
        { role: "user", content: "Hello, how are you?" },
        { role: "assistant", content: "I'm doing well, thank you!" },
      ],
    };

    const first = estimateRequestTokens(request);
    const second = estimateRequestTokens(request);

    expect(first).toBe(second);
    expect(first).toBeGreaterThan(0);
  });

  it("handles different requests independently", () => {
    const request1 = {
      messages: [{ role: "user", content: "Short" }],
    };

    const request2 = {
      messages: [{ role: "user", content: "This is a much longer message that should produce more tokens" }],
    };

    const tokens1 = estimateRequestTokens(request1);
    const tokens2 = estimateRequestTokens(request2);

    expect(tokens2).toBeGreaterThan(tokens1);
  });

  it("handles system messages", () => {
    const request = {
      system: "You are a helpful assistant.",
      messages: [{ role: "user", content: "Hi" }],
    };

    const tokens = estimateRequestTokens(request);
    expect(tokens).toBeGreaterThan(0);
  });

  it("handles tools", () => {
    const request = {
      messages: [{ role: "user", content: "Use a tool" }],
      tools: {
        search: {
          description: "Search for information",
          inputSchema: { type: "object", properties: { query: { type: "string" } } },
        },
      },
    };

    const tokens = estimateRequestTokens(request);
    expect(tokens).toBeGreaterThan(0);
  });

  it("handles attachments", () => {
    const request = {
      messages: [{ role: "user", content: "Analyze this" }],
      attachments: [{ kind: "image" }, { kind: "pdf" }],
    };

    const tokens = estimateRequestTokens(request);
    expect(tokens).toBeGreaterThan(3000); // 1000 for image + 2000 for pdf + message tokens
  });

  it("handles empty requests", () => {
    const tokens = estimateRequestTokens({});
    expect(tokens).toBe(64); // Base overhead
  });
});
