import { randomBytes } from "node:crypto"
import { describe, expect, it } from "vitest"
import { MemoryLimiter } from "../src/api"
import { Response, type Fetcher } from "../src/http"
import { MockWorld } from "../src/fixer-ports"
import type { ShopifyConfig } from "../src/shopify-connect"
import { encryptToken } from "../src/shopify-oauth"
import { handleSite, memoryStore, type SiteDeps } from "../src/sites"

const key = randomBytes(32).toString("base64")
const TOKEN = "t".repeat(32)
const CHECK = "raw_html_content"
const cfg: ShopifyConfig = { clientId: "c", clientSecret: "s", redirectUri: "https://x/api/shopify", encryptionKey: key }
const fetcher: Fetcher = async (url) => new Response(url, { status: 404, finalUrl: url })

/** A site with one open recommendation and the mock Fixer switched on. Any real network call fails the test. */
const setup = async (over: Partial<SiteDeps> = {}) => {
  const ms = memoryStore()
  const world = new MockWorld()
  const net: string[] = []
  const boom = async (u: string) => { net.push(u); throw new Error("no network in mock mode") }
  const deps: SiteDeps = { store: ms, fetcher, createLimiter: new MemoryLimiter(100), rescanLimiter: new MemoryLimiter(100), token: () => TOKEN, shopify: cfg, shopifyFetch: boom as never, agentFetch: boom as never, fixer: { world }, ...over }
  await handleSite({ client: "1.1.1.1", action: "create", url: "example-shop.com", platform: "shopify" } as never, deps)
  const far = new Date(Date.now() + 3600_000).toISOString()
  await ms.setShopify("site-1", { shop: "kemeja.myshopify.com", scopes: ["read_themes"], access_enc: encryptToken(key, "tok"), refresh_enc: encryptToken(key, "r"), expires_at: far, refresh_expires_at: far, connected_at: far })
  const fix = { check_id: CHECK, status: "open", tier: "essential", confirm: [] } as never
  await ms.addScan("site-1", { scanned_at: new Date(Date.now() + 1000).toISOString(), score: 40, label: "t", result: { platform: "shopify", checks: [{ id: CHECK, result: "partial", evidence: "Missing: headings in order (H2 is followed by H4, skipping a level).", details: { headings: [1, 2, 4] } }], fixes: [fix], fix_drafts: {} } as never })
  return { deps, ms, world, net }
}
const owner = (deps: SiteDeps, body: Record<string, unknown>) => handleSite({ client: "1.1.1.1", token: TOKEN, check_id: CHECK, ...body } as never, deps)
const start = (deps: SiteDeps, body: Record<string, unknown> = {}) => owner(deps, { action: "agent_start", consent: true, ...body })
type V = { id: string; status: string; mode: string; attempt: number; error_code: string; proposal: { hash: string; patch: string; files: string[]; stats: { added: number; removed: number } } | null; validation: { ok: boolean; checks: { id: string; ok: boolean }[] } | null; logs: { state: string; msg: string }[]; result: { outcome: string; verified: boolean; live_theme_touched: boolean; theme: string } | null }
const job = (r: { body: Record<string, unknown> }) => r.body["job"] as V
const approve = (deps: SiteDeps, hash: string, body: Record<string, unknown> = {}) => owner(deps, { action: "agent_approve", approve: true, proposal_hash: hash, ...body })
const LIVE = (w: MockWorld) => w.shopify.themes["mock/live"]!.files["sections/hero.liquid"]

describe("a mock Fixer job, from the click to a proposal", () => {
  it("needs consent, then walks every step and stops at awaiting_approval with nothing applied", async () => {
    const { deps, world, net } = await setup()
    expect(await start(deps, { consent: false })).toMatchObject({ status: 400, body: { error: "consent" } })
    const r = await start(deps)
    expect(r.status).toBe(200)
    expect(r.body["mode"]).toBe("mock")
    const j = job(r)
    expect(j).toMatchObject({ status: "awaiting_approval", mode: "mock", attempt: 1, validation: { ok: true } })
    expect([...new Set(j.logs.map((l) => l.state))]).toEqual(["recommendation_selected", "job_created", "agent_started", "analyzing", "preparing_fix", "validating", "awaiting_approval"])
    expect(j.logs.every((l) => l.msg.length > 0)).toBe(true)
    expect(j.proposal!.patch).toContain("-  <h4>Free shipping over 500k</h4>")
    expect(j.proposal!.patch).toContain("+  <h3>Free shipping over 500k</h3>")
    expect(j.proposal!.files).toEqual(["sections/hero.liquid"])
    expect(j.result).toBeNull()
    expect(world.dispatcher.sent).toHaveLength(1)
    expect(world.shopify.writes).toHaveLength(0)
    expect(LIVE(world)).toContain("<h4>Free shipping")
    expect(net).toEqual([])
  })
  it("never shows the prompt or the whole files, only the diff", async () => {
    const { deps } = await setup()
    const text = JSON.stringify((await start(deps)).body)
    expect(text).not.toContain("prompt")
    expect(text).not.toContain("content_for_header")
  })
  it("returns the same job for a second click, and for two clicks at once", async () => {
    const { deps, world, ms } = await setup()
    const [a, b] = await Promise.all([start(deps), start(deps)])
    const again = await start(deps)
    expect(new Set([job(a).id, job(b).id, job(again).id]).size).toBe(1)
    expect(again.body["reused"]).toBe(true)
    expect(world.dispatcher.sent).toHaveLength(1)
    expect(await ms.jobsSince("site-1", "2000-01-01T00:00:00Z")).toBe(1)
  })
  it("reports status and the job survives a page reload", async () => {
    const { deps } = await setup()
    const id = job(await start(deps)).id
    expect(job(await owner(deps, { action: "agent_status" }))).toMatchObject({ id, status: "awaiting_approval" })
  })
  it("is off, with the reason, when neither mock nor production is on", async () => {
    const { deps } = await setup({ fixer: null, fixerReason: "FIXER_MODE is not set." })
    expect(await start(deps)).toMatchObject({ status: 503, body: { error: "agent_off", message: "FIXER_MODE is not set." } })
  })
})

describe("simulated failures", () => {
  const cases: [string, string, string][] = [
    ["agent_crash", "failed", "agent_failed"],
    ["no_change", "failed", "no_change"],
    ["bad_output", "failed", "validation_failed"],
    ["read_fail", "failed", "read_failed"],
  ]
  for (const [scenario, status, code] of cases) {
    it(`${scenario} fails the job with a reason, and a retry then succeeds`, async () => {
      const { deps } = await setup()
      const j = job(await start(deps, { scenario }))
      expect(j).toMatchObject({ status, error_code: code })
      const bad = j as unknown as { error: string }
      expect(bad.error.length).toBeGreaterThan(5)
      const retry = await owner(deps, { action: "agent_retry", consent: true })
      expect(job(retry)).toMatchObject({ status: "awaiting_approval", attempt: 2 })
    })
  }
  it("shows which check failed when the validation stops a bad change", async () => {
    const { deps } = await setup()
    const j = job(await start(deps, { scenario: "bad_output" }))
    expect(j.validation!.ok).toBe(false)
    expect(j.validation!.checks.find((c) => !c.ok)!.id).toBe("no_active_content")
  })
  it("fails a dispatch that was refused, and says so", async () => {
    const { deps } = await setup()
    expect(await start(deps, { scenario: "dispatch_fail" })).toMatchObject({ status: 502, body: { error: "dispatch_failed" } })
    expect(job(await owner(deps, { action: "agent_status" }))).toMatchObject({ status: "failed", error_code: "dispatch_failed" })
  })
  it("will not retry a job that did not fail, and stops after three attempts and at the daily limit", async () => {
    const { deps } = await setup()
    await start(deps)
    expect(await owner(deps, { action: "agent_retry", consent: true })).toMatchObject({ status: 409, body: { error: "not_failed" } })
    const many = await setup()
    await start(many.deps, { scenario: "agent_crash" })
    await owner(many.deps, { action: "agent_retry", consent: true, scenario: "agent_crash" })
    await owner(many.deps, { action: "agent_retry", consent: true, scenario: "agent_crash" })
    expect(await owner(many.deps, { action: "agent_retry", consent: true })).toMatchObject({ status: 409, body: { error: "too_many_attempts" } })
    const busy = await setup()
    for (let i = 0; i < 3; i++) await busy.ms.createJob("site-1", "other", "p")
    expect(await start(busy.deps)).toMatchObject({ status: 429 })
  })
  it("retries a failed job from an older scan after a re-check, starting over on the new scan", async () => {
    const { deps, ms } = await setup()
    expect(job(await start(deps, { scenario: "agent_crash" })).status).toBe("failed")
    await ms.addScan("site-1", { scanned_at: new Date(Date.now() + 60_000).toISOString(), score: 41, label: "t", result: (await ms.latestScan("site-1"))!.result })
    expect(job(await owner(deps, { action: "agent_status" })).status).toBe("failed")
    expect(job(await owner(deps, { action: "agent_retry", consent: true }))).toMatchObject({ status: "awaiting_approval", attempt: 1 })
  })
  it("takes its daily and attempt limits from settings", async () => {
    const { deps, ms } = await setup({ fixerLimits: { perDay: 5, attempts: 5 } })
    for (let i = 0; i < 4; i++) await ms.createJob("site-1", "other", "p")
    expect(job(await start(deps)).status).toBe("awaiting_approval")
    expect(await start(deps, {})).toMatchObject({ status: 200 })
    const tight = await setup({ fixerLimits: { perDay: 1, attempts: 1 } })
    await start(tight.deps, { scenario: "agent_crash" })
    expect(await owner(tight.deps, { action: "agent_retry", consent: true })).toMatchObject({ status: 409, body: { error: "too_many_attempts" } })
  })
  it("ignores a scenario that is not on the list, and never reads one outside mock mode", async () => {
    const { deps } = await setup()
    expect(job(await start(deps, { scenario: "rm -rf" })).status).toBe("awaiting_approval")
  })
})

describe("approving and applying on the mock store", () => {
  it("applies only after an explicit approval of the exact proposal, to a copy, and verifies it", async () => {
    const { deps, world } = await setup()
    const j = job(await start(deps))
    expect(await owner(deps, { action: "agent_approve", proposal_hash: j.proposal!.hash })).toMatchObject({ status: 400, body: { error: "approve" } })
    expect(await approve(deps, "0".repeat(64))).toMatchObject({ status: 409, body: { error: "stale_proposal" } })
    expect(world.shopify.writes).toHaveLength(0)
    const done = job(await approve(deps, j.proposal!.hash))
    expect(done).toMatchObject({ status: "completed", result: { outcome: "applied_to_theme_copy", verified: true, live_theme_touched: false } })
    expect(done.logs.map((l) => l.state)).toEqual(expect.arrayContaining(["applying", "verifying", "completed"]))
    expect(world.shopify.writes).toEqual([{ theme: "mock/copy", files: ["sections/hero.liquid"] }])
    expect(world.shopify.themes["mock/copy"]!.files["sections/hero.liquid"]).toContain("<h3>Free shipping over 500k</h3>")
    expect(LIVE(world)).toContain("<h4>Free shipping over 500k</h4>")
  })
  it("is idempotent: approving a finished job again writes nothing", async () => {
    const { deps, world } = await setup()
    const j = job(await start(deps))
    await approve(deps, j.proposal!.hash)
    const again = await approve(deps, j.proposal!.hash)
    expect(again).toMatchObject({ status: 200, body: { already: true } })
    expect(world.shopify.writes).toHaveLength(1)
  })
  it("applies once even when approved twice at the same moment", async () => {
    const { deps, world } = await setup()
    const j = job(await start(deps))
    const [a, b] = await Promise.all([approve(deps, j.proposal!.hash), approve(deps, j.proposal!.hash)])
    expect([a.status, b.status].sort()).toEqual([200, 409])
    expect(world.shopify.writes).toHaveLength(1)
  })
  it("cannot approve a job that has no proposal or that failed validation", async () => {
    const { deps } = await setup()
    expect(await approve(deps, "x")).toMatchObject({ status: 404, body: { error: "no_proposal" } })
    const bad = job(await start(deps, { scenario: "bad_output" }))
    expect(await approve(deps, bad.proposal!.hash)).toMatchObject({ status: 409 })
  })
  it("waits for a manual apply when Shopify refuses the write, then applies once it is allowed", async () => {
    const { deps, world } = await setup()
    const j = job(await start(deps))
    const held = job(await approve(deps, j.proposal!.hash, { scenario: "write_denied" }))
    expect(held).toMatchObject({ status: "ready_to_apply", error_code: "no_permission", result: { outcome: "manual_patch", verified: false, live_theme_touched: false } })
    expect(held.proposal!.patch).toContain("<h3>")
    expect(world.shopify.themes["mock/copy"]!.files["sections/hero.liquid"]).toContain("<h4>Free shipping")
    // the owner pastes each changed file by hand: its new content is offered only while the job waits for that
    expect((held as unknown as { contents: { filename: string; content: string }[] }).contents).toEqual([{ filename: "sections/hero.liquid", content: expect.stringContaining("<h3>") }])
    const done = job(await approve(deps, j.proposal!.hash))
    expect(done).toMatchObject({ status: "completed", result: { verified: true } })
    expect((done as unknown as { contents: unknown[] }).contents).toEqual([])
  })
  it("lets the owner discard a proposal that was not applied; it does not count as an attempt, and a fresh run can start", async () => {
    const { deps, world } = await setup()
    const j = job(await start(deps))
    expect(j.status).toBe("awaiting_approval")
    const gone = job(await owner(deps, { action: "agent_discard" }))
    expect(gone).toMatchObject({ status: "failed", error_code: "discarded", attempt: 1 })
    expect(world.shopify.writes).toHaveLength(0)
    // a failed job is retried at the same attempt number
    expect(job(await owner(deps, { action: "agent_retry", consent: true }))).toMatchObject({ status: "awaiting_approval", attempt: 1 })
    // after a refused write the same discard works, but never on a finished or applied job
    const h = job(await approve(deps, job(await owner(deps, { action: "agent_status" })).proposal!.hash, { scenario: "write_denied" }))
    expect(h.status).toBe("ready_to_apply")
    expect(job(await owner(deps, { action: "agent_discard" }))).toMatchObject({ status: "failed", error_code: "discarded" })
    expect(await owner(deps, { action: "agent_discard" })).toMatchObject({ status: 409, body: { error: "not_discardable" } })
  })
  it("fails, and says so, when the written copy does not match", async () => {
    for (const scenario of ["write_corrupt", "verify_fail"]) {
      const { deps } = await setup()
      const j = job(await start(deps))
      expect(job(await approve(deps, j.proposal!.hash, { scenario }))).toMatchObject({ status: "failed", error_code: "verify_mismatch" })
    }
  })
  it("never writes to the live theme, whatever happens", async () => {
    const { deps, world } = await setup()
    for (const scenario of ["success", "write_denied", "write_corrupt"]) {
      const j = job(await start(deps, scenario === "success" ? {} : { scenario: "success" }))
      await approve(deps, j.proposal!.hash, { scenario })
    }
    expect(world.shopify.writes.every((w) => w.theme !== "mock/live")).toBe(true)
    expect(LIVE(world)).toContain("<h4>Free shipping")
  })
})

describe("the job refers to its store", () => {
  it("records the connected shop, and the mock shop when none is connected", async () => {
    const { deps, ms } = await setup()
    await start(deps)
    expect((await ms.latestJob("site-1", CHECK))!.shop).toBe("kemeja.myshopify.com")
    await ms.deleteShopify("site-1")
    expect(await ms.latestJob("site-1", CHECK)).toMatchObject({ mode: "mock", check_id: CHECK, site_id: "site-1" })
  })
})

describe("how the server picks its Fixer", () => {
  it("wires mock locally, production with secrets, and nothing (with a reason) on a deployed server without them", async () => {
    const { depsFromEnv } = await import("../src/node-site")
    const local = depsFromEnv({})
    expect(local.fixer).not.toBeNull()
    expect(local.agent).toBeNull()
    const prod = depsFromEnv({ VERCEL: "1", AGENT_KEY: "k".repeat(30), GITHUB_DISPATCH_TOKEN: "t" })
    expect(prod.agent).not.toBeNull()
    expect(prod.fixer).toBeNull()
    expect(depsFromEnv({ FIXER_JOBS_PER_DAY: "20", FIXER_MAX_ATTEMPTS: "x" }).fixerLimits).toEqual({ perDay: 20, attempts: 3 })
    expect(depsFromEnv({ FIXER_JOBS_PER_DAY: "9999" }).fixerLimits?.perDay).toBe(100)
    expect(depsFromEnv({}).fixerLimits).toEqual({ perDay: 3, attempts: 3 })
    const off = depsFromEnv({ VERCEL: "1" })
    expect(off.agent).toBeNull()
    expect(off.fixer).toBeNull()
    expect(off.fixerReason).toContain("FIXER_MODE")
  })
})
