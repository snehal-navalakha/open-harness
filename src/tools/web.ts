import dns from "node:dns/promises";
import net from "node:net";
import type { ToolDefinition } from "../types/index.js";

const MAX_REDIRECTS = 5;

function isPrivateIp(ip: string): boolean {
  const family = net.isIP(ip);
  if (family === 4) {
    const parts = ip.split(".").map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (family === 6) {
    const lower = ip.toLowerCase();
    if (lower === "::1" || lower === "::") return true;
    if (lower.startsWith("fc") || lower.startsWith("fd")) return true; // ULA fc00::/7
    if (lower.startsWith("fe8") || lower.startsWith("fe9") || lower.startsWith("fea") || lower.startsWith("feb")) return true; // fe80::/10
    if (lower.startsWith("::ffff:")) {
      return isPrivateIp(lower.slice(7));
    }
    return false;
  }
  return true;
}

async function validatePublicUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Only http:// and https:// URLs are supported.");
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal")) {
    throw new Error(`Blocked private/local host: ${host}`);
  }

  if (net.isIP(host)) {
    if (isPrivateIp(host)) {
      throw new Error(`Blocked private/local IP: ${host}`);
    }
    return parsed;
  }

  const resolved = await dns.lookup(host, { all: true });
  if (!resolved.length) {
    throw new Error(`Could not resolve host: ${host}`);
  }
  for (const record of resolved) {
    if (isPrivateIp(record.address)) {
      throw new Error(`Host ${host} resolved to private IP ${record.address}`);
    }
  }
  return parsed;
}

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
      try {
        let currentUrl = await validatePublicUrl(rawUrl);
        let res: Response | null = null;

        for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
          res = await fetch(currentUrl.toString(), {
            headers: { "user-agent": "open-harness/0.1.0" },
            redirect: "manual",
            signal: ctx.signal,
          });
          if (res.status >= 300 && res.status < 400) {
            const loc = res.headers.get("location");
            if (!loc) break;
            if (hop === MAX_REDIRECTS) {
              return { output: `Too many redirects (>${MAX_REDIRECTS}).`, isError: true };
            }
            const nextRaw = new URL(loc, currentUrl).toString();
            currentUrl = await validatePublicUrl(nextRaw);
            continue;
          }
          break;
        }

        if (!res || !res.ok) {
          return { output: `HTTP ${res?.status ?? 0} ${res?.statusText ?? "request failed"}`, isError: true };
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
