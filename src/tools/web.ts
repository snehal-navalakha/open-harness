import type { ToolDefinition } from "../types/index.js";

const BLOCKED_HOSTS = /^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.0\.0\.0|\[::1\])/i;

export function createWebTools(): ToolDefinition[] {
  const webFetch: ToolDefinition = {
    name: "web_fetch",
    description: "Fetch a public HTTP/HTTPS URL and return stripped readable text (max 20KB).",
    category: "web",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string", description: "Public http:// or https:// URL." },
      },
      required: ["url"],
    },
    execute: async (args, ctx) => {
      const rawUrl = String(args.url ?? "").trim();
      let parsed: URL;
      try {
        parsed = new URL(rawUrl);
      } catch {
        return { output: `Invalid URL: ${rawUrl}`, isError: true };
      }

      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return { output: "Only http:// and https:// URLs are supported.", isError: true };
      }
      if (BLOCKED_HOSTS.test(parsed.hostname)) {
        return { output: `Blocked private/local host: ${parsed.hostname}`, isError: true };
      }

      try {
        const res = await fetch(parsed.toString(), {
          headers: { "user-agent": "open-harness/0.1.0" },
          signal: ctx.signal,
        });
        if (!res.ok) {
          return { output: `HTTP ${res.status} ${res.statusText}`, isError: true };
        }
        const text = await res.text();
        const cleaned = text
          .replace(/<script[\s\S]*?<\/script>/gi, " ")
          .replace(/<style[\s\S]*?<\/style>/gi, " ")
          .replace(/<[^>]+>/g, " ")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 20_000);
        return { output: cleaned || "(empty response)" };
      } catch (err) {
        return { output: `Fetch failed: ${err instanceof Error ? err.message : String(err)}`, isError: true };
      }
    },
  };

  return [webFetch];
}
