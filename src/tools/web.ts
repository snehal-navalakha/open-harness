import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import zlib from "node:zlib";
import type { ToolDefinition } from "../types/index.js";

const MAX_REDIRECTS = 5;
const MAX_RESPONSE_BYTES = 512_000;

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
    if (lower.startsWith("fc") || lower.startsWith("fd")) return true;
    if (lower.startsWith("fe8") || lower.startsWith("fe9") || lower.startsWith("fea") || lower.startsWith("feb")) return true;
    if (lower.startsWith("::ffff:")) {
      return isPrivateIp(lower.slice(7));
    }
    return false;
  }
  return true;
}

interface ValidatedTarget {
  url: URL;
  address: string;
  family: 4 | 6;
}

async function validatePublicUrl(rawUrl: string): Promise<ValidatedTarget> {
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

  const ipFamily = net.isIP(host);
  if (ipFamily === 4 || ipFamily === 6) {
    if (isPrivateIp(host)) {
      throw new Error(`Blocked private/local IP: ${host}`);
    }
    return { url: parsed, address: host, family: ipFamily };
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
  const chosen = resolved[0];
  return {
    url: parsed,
    address: chosen.address,
    family: chosen.family === 6 ? 6 : 4,
  };
}

function pinnedRequest(
  target: ValidatedTarget,
  signal?: AbortSignal
): Promise<{ status: number; statusText: string; location?: string; body: string }> {
  return new Promise((resolve, reject) => {
    const isHttps = target.url.protocol === "https:";
    const mod = isHttps ? https : http;
    const req = mod.request(
      target.url,
      {
        method: "GET",
        headers: {
          "user-agent": "open-harness/0.1.0",
          "accept-encoding": "gzip, deflate, br",
          host: target.url.host,
        },
        lookup: (_hostname, options, cb) => {
          if (options && (options as { all?: boolean }).all) {
            (cb as unknown as (err: null, addresses: Array<{ address: string; family: number }>) => void)(null, [
              { address: target.address, family: target.family },
            ]);
          } else {
            cb(null, target.address, target.family);
          }
        },
        signal,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let total = 0;
        res.on("data", (chunk: Buffer) => {
          total += chunk.length;
          if (total <= MAX_RESPONSE_BYTES) {
            chunks.push(chunk);
          }
        });
        res.on("end", () => {
          let buf = Buffer.concat(chunks);
          const enc = String(res.headers["content-encoding"] || "").toLowerCase();
          try {
            if (enc.includes("gzip")) buf = zlib.gunzipSync(buf);
            else if (enc.includes("br")) buf = zlib.brotliDecompressSync(buf);
            else if (enc.includes("deflate")) buf = zlib.inflateSync(buf);
          } catch {
            // Fall back to raw bytes if server sent malformed encoding header
          }
          resolve({
            status: res.statusCode ?? 0,
            statusText: res.statusMessage ?? "",
            location: typeof res.headers.location === "string" ? res.headers.location : undefined,
            body: buf.toString("utf-8"),
          });
        });
        res.on("error", reject);
      }
    );
    req.setTimeout(15_000, () => {
      req.destroy(new Error("Request timed out"));
    });
    req.on("error", reject);
    req.end();
  });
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
        let target = await validatePublicUrl(rawUrl);
        let res: { status: number; statusText: string; location?: string; body: string } | null = null;

        for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
          res = await pinnedRequest(target, ctx.signal);
          if (res.status >= 300 && res.status < 400 && res.location) {
            if (hop === MAX_REDIRECTS) {
              return { output: `Too many redirects (>${MAX_REDIRECTS}).`, isError: true };
            }
            const nextRaw = new URL(res.location, target.url).toString();
            target = await validatePublicUrl(nextRaw);
            continue;
          }
          break;
        }

        if (!res || res.status < 200 || res.status >= 300) {
          return { output: `HTTP ${res?.status ?? 0} ${res?.statusText ?? "request failed"}`, isError: true };
        }
        const cleaned = res.body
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
