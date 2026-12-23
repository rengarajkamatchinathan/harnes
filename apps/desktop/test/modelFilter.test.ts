import { describe, expect, it } from "vitest";
import { chatModels, isChatModel } from "../src/state/modelFilter";
import { modelIcon } from "../src/ui/chat/Composer";

describe("chat model filter", () => {
  it("hides special-purpose models that aren't chat models", () => {
    for (const name of ["Gemini 2.5 Computer Use Preview 10-2025", "Deep Research Max Preview (Apr-21-2026)", "Antigravity Agent Preview", "Gemini 2.5 Flash Preview TTS", "Gemini 2.5 Flash Native Audio", "Gemini 2.5 Flash Image Preview", "Imagen 4", "Veo 3", "Gemini Robotics-ER", "Gemini Embedding 001"])
      expect(isChatModel({ id: `google/x`, name })).toBe(false);
  });
  it("keeps normal chat models", () => {
    for (const name of ["Gemini 2.5 Flash-Lite", "Gemini 2.5 Pro", "gpt-5.2-atg (gpt-5.2)", "Claude Sonnet 4.5", "Genie Test", "Llama 3.2"])
      expect(isChatModel({ id: "p/m", name })).toBe(true);
  });
  it("needs a ready provider", () => {
    const ms = [
      { id: "g/a", name: "Gemini 2.5 Pro", provider: "google" },
      { id: "g/b", name: "Deep Research Max Preview", provider: "google" },
      { id: "o/c", name: "GPT", provider: "openai" },
    ];
    expect(chatModels(ms, new Set(["google"])).map((m) => m.id)).toEqual(["g/a"]);
  });
});

describe("model icons", () => {
  it("shows the provider's mark, or Genie's own for anything else", () => {
    expect(modelIcon({ id: "azure-foundry/gpt-5.2-atg", provider: "azure-foundry" })).toBe("modelAzure");
    expect(modelIcon({ id: "google/gemini-2.5-pro", provider: "google" })).toBe("modelGemini");
    expect(modelIcon({ id: "google/x", name: "Nano Banana Pro" })).toBe("modelGemini");
    expect(modelIcon({ id: "anthropic/claude-sonnet", provider: "anthropic" })).toBe("modelClaude");
    expect(modelIcon({ id: "openai/gpt-4o", provider: "openai" })).toBe("modelDefault");
    expect(modelIcon({ id: "ollama/llama3.2", provider: "ollama" })).toBe("modelDefault");
    expect(modelIcon({ id: "mock/genie-test", name: "Genie Test", provider: "mock" })).toBe("modelDefault");
    expect(modelIcon(undefined)).toBe("modelDefault");
  });
});
