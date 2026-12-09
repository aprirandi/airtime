import { randomBytes } from "node:crypto"
import { describe, expect, it } from "vitest"
import { MemoryLimiter } from "../src/api"
import { Response, type Fetcher } from "../src/http"
import { ONLY_FOR, dispatchJob, keyOk, themeSources, type AgentConfig } from "../src/agent"
import type { ShopifyConfig } from "../src/shopify-connect"
import { encryptToken, type FetchJson } from "../src/shopify-oauth"
import { handleSite, memoryStore, type SiteDeps } from "../src/sites"

const key = randomBytes(32).toString("base64")
const TOKEN = "t".repeat(32)
const AGENT: AgentConfig = { key: "k".repeat(32), githubToken: "gh", repo: "o/r", workflow: "fixer-agent.yml", ref: "main" }
const LIVE = "gid://shopify/OnlineStoreTheme/1"
const hero = "<h4>Shop</h4>\n<h2>Featured</h2>\n"

/** A pretend store: one live theme with a few files. */
const store: FetchJson = async (_u, init) => {
  const b = JSON.parse(String(init?.body))
  const q: string = b.query
  let json: unknown
  if (/themes\(first/.test(q)) json = { data: { themes: { nodes: [{ id: LIVE, name: "Horizon", role: "MAIN", updatedAt: "2026-01-01T00:00:00Z" }] } } }
  else if (/pageInfo/.test(q)) json = { data: { theme: { files: { nodes: [{ filename: "sections/hero.liquid", size: "30" }, { filename: "config/settings_data.json", size: "9" }, { filename: "assets/a.png", size: "9" }], pageInfo: { hasNextPage: false, endCursor: null } } } } }
  else json = { data: { theme: { files: { nodes: (b.variables.names as string[]).map((n) => ({ filename: n, checksumMd5: "m", size: "30", body: { content: hero } })) } } } }
  return { ok: true, status: 200, json: async () => json }
}

describe("what the job may read", () => {
  it("is Liquid text only: never settings or images", async () => {
    const files = await themeSources({ shop: "a.myshopify.com", token: "t", fetch: store }, LIVE)
    expect(files).toEqual([{ filename: "sections/hero.liquid", content: hero }])
  })
  it("gives the agent only the files with the markup the finding is about", async () => {
    const plain = await themeSources({ shop: "a.myshopify.com", token: "t", fetch: store }, LIVE, /<table/)
    expect(plain).toEqual([])
    expect(await themeSources({ shop: "a.myshopify.com", token: "t", fetch: store }, LIVE, ONLY_FOR["raw_html_content"])).toHaveLength(1)
  })
  it("starts the workflow with the job id as its only input", async () => {
    let seen: { url: string; body: string } | null = null
    const r = await dispatchJob(AGENT, "id-1", async (url, init) => { seen = { url, body: String(init.body) }; return { status: 204 } as never })
    expect(r.ok).toBe(true)
    expect(seen!.url).toBe("https://api.github.com/repos/o/r/actions/workflows/fixer-agent.yml/dispatches")
    expect(JSON.parse(seen!.body)).toEqual({ ref: "main", inputs: { job_id: "id-1" } })
  })
  it("compares the key without leaking it", () => {
    expect(keyOk("k".repeat(32), AGENT.key)).toBe(true)
    expect(keyOk("k".repeat(31), AGENT.key)).toBe(false)
    expect(keyOk(undefined, AGENT.key)).toBe(false)
  })
})

describe("the agent job on the page", () => {
  const cfg: ShopifyConfig = { clientId: "c", clientSecret: "s", redirectUri: "https://x/api/shopify", encryptionKey: key }
  const fetcher: Fetcher = async (url) => new Response(url, { status: 404, finalUrl: url })
  const fix = { check_id: "raw_html_content", status: "open", tier: "essential", confirm: [] } as never
  const setup = async (over: Partial<SiteDeps> = {}) => {
    const ms = memoryStore()
    const sent: string[] = []
    const deps: SiteDeps = { store: ms, fetcher, createLimiter: new MemoryLimiter(100), rescanLimiter: new MemoryLimiter(100), token: () => TOKEN, shopify: cfg, shopifyFetch: store, agent: AGENT, agentFetch: async (_u, i) => { sent.push(String(i.body)); return { status: 204 } }, ...over }
    await handleSite({ client: "1.1.1.1", action: "create", url: "example-shop.com", platform: "shopify" } as never, deps)
    const far = new Date(Date.now() + 3600_000).toISOString()
    await ms.setShopify("site-1", { shop: "a.myshopify.com", scopes: ["read_themes"], access_enc: encryptToken(key, "tok"), refresh_enc: encryptToken(key, "r"), expires_at: far, refresh_expires_at: far, connected_at: far })
    await ms.addScan("site-1", { scanned_at: new Date(Date.now() + 1000).toISOString(), score: 40, label: "t", result: { platform: "shopify", checks: [{ id: "raw_html_content", result: "partial", evidence: "Missing: headings in order (H2 is followed by H4, skipping a level).", details: { text_chars: 700, ratio: 0.02, headings: [1, 2, 4], outline: [[1, "Shop"]] } }], fixes: [fix], fix_drafts: {} } as never })
    return { deps, ms, sent }
  }
  const owner = (deps: SiteDeps, body: Record<string, unknown>) => handleSite({ client: "1.1.1.1", token: TOKEN, ...body } as never, deps)
  const machine = (deps: SiteDeps, body: Record<string, unknown>, agent_key = AGENT.key) => handleSite({ client: "1.1.1.1", agent_key, ...body } as never, deps)

  it("needs the owner's consent, starts a job, and the job pulls files and returns a patch", async () => {
    const { deps, sent } = await setup()
    expect(await owner(deps, { action: "agent_start", check_id: "raw_html_content" })).toMatchObject({ status: 400, body: { error: "consent" } })
    const start = await owner(deps, { action: "agent_start", check_id: "raw_html_content", consent: true })
    expect(start.status).toBe(200)
    const id = (start.body["job"] as { id: string }).id
    expect(sent).toHaveLength(1)
    expect(JSON.parse(sent[0]!).inputs).toEqual({ job_id: id })
    const pulled = await machine(deps, { action: "agent_pull", job_id: id })
    expect(pulled.status).toBe(200)
    expect(pulled.body["files"]).toEqual([{ filename: "sections/hero.liquid", content: hero }])
    expect(String(pulled.body["prompt"])).toContain("H2 is followed by H4")
    expect(await machine(deps, { action: "agent_pull", job_id: id })).toMatchObject({ status: 409, body: { error: "not_queued" } })
    expect((start.body["job"] as { status: string }).status).toBe("agent_started")
    const fixed = hero.replace("<h4>Shop</h4>", "<h3>Shop</h3>")
    expect((await machine(deps, { action: "agent_push", job_id: id, files: [{ filename: "sections/hero.liquid", content: fixed }], summary: "m" })).status).toBe(200)
    const status = await owner(deps, { action: "agent_status", check_id: "raw_html_content" })
    expect(status.body["job"]).toMatchObject({ status: "awaiting_approval", mode: "production", patch: expect.stringContaining("hero.liquid"), validation: { ok: true } })
  })
  it("refuses the job without the key, and never accepts an owner token in its place", async () => {
    const { deps } = await setup()
    const id = ((await owner(deps, { action: "agent_start", check_id: "raw_html_content", consent: true })).body["job"] as { id: string }).id
    expect(await machine(deps, { action: "agent_pull", job_id: id }, "wrong")).toMatchObject({ status: 403 })
    expect(await handleSite({ client: "1", token: TOKEN, action: "agent_pull", job_id: id } as never, deps)).toMatchObject({ status: 403 })
  })
  it("is off without settings, limits runs per day, and marks a failed start", async () => {
    expect(await owner((await setup({ agent: null })).deps, { action: "agent_start", check_id: "raw_html_content", consent: true })).toMatchObject({ status: 503, body: { error: "agent_off" } })
    const bad = await setup({ agentFetch: async () => ({ status: 404 }) })
    expect(await owner(bad.deps, { action: "agent_start", check_id: "raw_html_content", consent: true })).toMatchObject({ status: 502 })
    expect((await owner(bad.deps, { action: "agent_status", check_id: "raw_html_content" })).body["job"]).toMatchObject({ status: "failed", error_code: "dispatch_failed" })
    const many = await setup()
    for (let i = 0; i < 3; i++) await many.ms.createJob("site-1", "other", "p")
    expect(await owner(many.deps, { action: "agent_start", check_id: "raw_html_content", consent: true })).toMatchObject({ status: 429 })
  })
  it("fails the job when nothing changed and when there is no free model result", async () => {
    const { deps } = await setup()
    const id = ((await owner(deps, { action: "agent_start", check_id: "raw_html_content", consent: true })).body["job"] as { id: string }).id
    await machine(deps, { action: "agent_pull", job_id: id })
    await machine(deps, { action: "agent_push", job_id: id, files: [] })
    expect((await owner(deps, { action: "agent_status", check_id: "raw_html_content" })).body["job"]).toMatchObject({ status: "failed", error: "The agent made no change.", error_code: "no_change" })
  })
})
