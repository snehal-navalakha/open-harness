import type { HarnessConfig } from "../types/index.js";
import { AnthropicProvider } from "./anthropic.js";
import type { LLMProvider } from "./base.js";
import { GeminiProvider } from "./gemini.js";
import { MockProvider } from "./mock.js";
import { OpenAICompatibleProvider } from "./openai.js";

export function createProvider(config: HarnessConfig): LLMProvider {
  switch (config.provider) {
    case "anthropic":
      return new AnthropicProvider({ apiKey: config.apiKey, baseUrl: config.baseUrl });
    case "openai":
      return new OpenAICompatibleProvider({
        name: "openai",
        apiKey: config.apiKey || process.env.OPENAI_API_KEY,
        baseUrl: config.baseUrl || "https://api.openai.com/v1",
      });
    case "openrouter":
      return new OpenAICompatibleProvider({
        name: "openrouter",
        apiKey: config.apiKey || process.env.OPENROUTER_API_KEY,
        baseUrl: config.baseUrl || "https://openrouter.ai/api/v1",
        extraHeaders: {
          "HTTP-Referer": "https://github.com/open-harness",
          "X-Title": "open-harness",
        },
      });
    case "ollama": {
      const host = (config.baseUrl || process.env.OLLAMA_HOST || "http://localhost:11434").replace(/\/$/, "");
      return new OpenAICompatibleProvider({
        name: "ollama",
        apiKey: "ollama",
        baseUrl: host.endsWith("/v1") ? host : `${host}/v1`,
      });
    }
    case "gemini":
      return new GeminiProvider({ apiKey: config.apiKey, baseUrl: config.baseUrl });
    case "mock":
    default:
      return new MockProvider();
  }
}
