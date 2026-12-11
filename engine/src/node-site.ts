/** The Node.js side of the site pages: reads a JSON request, calls handleSite, writes the JSON. A Vercel function. */
import type { IncomingMessage, ServerResponse } from "node:http"
import { clientOf } from "./node"
import { geminiProvider } from "./asker"
import { agentFromEnv } from "./agent"
import { fixerModeFromEnv } from "./fixer-jobs"
import { MockWorld } from "./fixer-ports"
import { handleSite, shopifyFromEnv, storeFromEnv, type SiteDeps } from "./sites"

// the agent job sends back the files it changed (up to 10 of 200 000 characters); every other request is small
const MAX_BODY = 1_000_000

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks: Buffer[] = []
    req.on("data", (c: Buffer) => {
      size += c.length
      if (size > MAX_BODY) reject(new Error("body too large"))
      else chunks.push(c)
    })
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")))
    req.on("error", reject)
  })
}

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "POST, OPTIONS",
    "access-control-allow-headers": "content-type",
    ...headers,
  })
  res.end(JSON.stringify(body))
}

/** A whole number from 1 to 100 from an environment variable, else the default. Each Fixer job can cost money, so there is a ceiling. */
const limit = (raw: string | undefined, fallback: number) => {
  const n = Number(raw)
  return raw !== undefined && raw.trim() !== "" && Number.isInteger(n) && n >= 1 ? Math.min(n, 100) : fallback
}

/** The settings the service reads from its environment: Supabase for storing pages, Gemini for asking the questions. */
export function depsFromEnv(env: Record<string, string | undefined> = process.env): SiteDeps {
  const key = env["GEMINI_API_KEY"]
  // One run is six questions and one reading. The default of one run a day is small on purpose: the free allowance of a
  // key is shared with everything else that uses it, and 0 switches asking off even with a key set.
  const raw = env["ASKER_DAILY_RUNS"]
  const daily = raw === undefined || raw.trim() === "" ? 1 : Number(raw)
  const runs = Number.isInteger(daily) && daily >= 0 ? daily : 1
  const fixer = fixerModeFromEnv(env)
  return {
    store: storeFromEnv(env),
    shopify: shopifyFromEnv(env),
    // production only with its secrets; mock only when FIXER_MODE allows it; otherwise off, with the reason. Never mock by fallback.
    agent: fixer.mode === "production" ? agentFromEnv(env) : null,
    fixer: fixer.mode === "mock" ? { world: new MockWorld() } : null,
    fixerReason: fixer.reason,
    fixerLimits: { perDay: limit(env["FIXER_JOBS_PER_DAY"], 3), attempts: limit(env["FIXER_MAX_ATTEMPTS"], 3) },
    secretKey: env["TOKEN_ENCRYPTION_KEY"] || undefined,
    asker: key && runs > 0 ? geminiProvider(key, { ask: env["GEMINI_ASK_MODEL"] || "gemini-3.8-flash", work: env["GEMINI_WORK_MODEL"] || "gemini-3.5-flash-lite" }) : null,
    askerLimits: { perSiteHours: 24, dailyRuns: runs },
  }
}

export function makeSiteHandler(deps: SiteDeps | (() => SiteDeps) = () => depsFromEnv()) {
  return async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method === "OPTIONS") return send(res, 204, {})
    if (req.method !== "POST") return send(res, 405, { error: "method", message: "Use POST." }, { allow: "POST, OPTIONS" })
    let body: Record<string, unknown>
    try {
      const given = (req as IncomingMessage & { body?: unknown }).body
      const parsed = typeof given === "string" ? JSON.parse(given) : given !== undefined && given !== null ? given : JSON.parse((await readBody(req)) || "{}")
      body = (typeof parsed === "object" && parsed !== null ? parsed : {}) as Record<string, unknown>
    } catch {
      return send(res, 400, { error: "bad_request", message: "The request could not be read." })
    }
    const d = typeof deps === "function" ? deps() : deps
    const out = await handleSite({ ...body, action: body["action"], client: clientOf(req) }, d)
    send(res, out.status, out.body, out.headers)
  }
}

export default makeSiteHandler()
