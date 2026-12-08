import { randomBytes } from "node:crypto"
import { describe, expect, it } from "vitest"
import { MemoryLimiter } from "../src/api"
import { Response, type Fetcher } from "../src/http"
import { SIGNAL_CHOICES, businessCard, signalsPackage } from "../src/package"
import { ROBOTS_FILE, SNIPPET_FILE, LAYOUT_FILE, planApply } from "../src/shopify-apply"
import type { ShopifyConfig } from "../src/shopify-connect"
import { encryptToken, type FetchJson } from "../src/shopify-oauth"
import type { ThemeFile } from "../src/shopify-themes"
import { handleSite, memoryStore, type SiteDeps } from "../src/sites"

const key = randomBytes(32).toString("base64")
const LIVE = "gid://shopify/OnlineStoreTheme/1"
const COPY = "gid://shopify/OnlineStoreTheme/2"
const LAYOUT = "<!doctype html>\n<html>\n<head>\n  <title>x</title>\n</head>\n<body></body></html>"
const card = { "@context": "https://schema.org", "@type": "Organization", name: "Shop", url: "https://shop.example/", description: "d", contactPoint: [{ "@type": "ContactPoint", telephone: "1", contactType: "customer service" }], address: [{ "@type": "PostalAddress", streetAddress: "1 High St", addressCountry: "AU" }] }
const fx = (id: string) => ({ check_id: id, status: "open", confirm: [] }) as never

const cardPkg = () => { const r = businessCard("shopify", { organization_completeness: card }, [fx("organization_completeness")]); if (!r.ready) throw new Error("x"); return r.package }
const signalsPkg = () => { const r = signalsPackage("shopify", [fx("content_signals")]); if (!r.ready) throw new Error("x"); return r.package }
const file = (filename: string, content: string): ThemeFile => ({ filename, content, checksum: "x", size: content.length })

describe("planning what to write", () => {
  it("writes the snippet first and the render line second, right under <head>", () => {
    const p = planApply(cardPkg(), [file(LAYOUT_FILE, LAYOUT)], undefined)
    if (!p.ok) throw new Error(p.message)
    expect(p.steps.map((g) => g.map((o) => o.filename))).toEqual([[SNIPPET_FILE], [LAYOUT_FILE]])
    expect(p.steps[1]![0]!.content).toBe(LAYOUT.replace("<head>", "<head>\n  {% render 'airtime-business-card' %}"))
  })
  it("adds nothing to the layout when the line is already there, and refuses a layout without a head", () => {
    const done = planApply(cardPkg(), [file(LAYOUT_FILE, `<head>{%- render "airtime-business-card" -%}</head>`)], undefined)
    expect(done.ok && done.steps.length).toBe(1)
    expect(planApply(cardPkg(), [file(LAYOUT_FILE, "<header></header>")], undefined)).toMatchObject({ ok: false, error: "no_head" })
    expect(planApply(cardPkg(), [], undefined)).toMatchObject({ ok: false, error: "no_head" })
  })
  it("writes the robots file from the owner's three answers, and never over someone else's", () => {
    const all = Object.fromEntries(SIGNAL_CHOICES.map((c) => [c.key, "no"]))
    const p = planApply(signalsPkg(), [], all)
    if (!p.ok) throw new Error(p.message)
    expect(p.steps[0]![0]!.filename).toBe(ROBOTS_FILE)
    expect(p.steps[0]![0]!.content).toContain("ai-train=no, search=no, ai-input=no")
    expect(p.steps[0]![0]!.content).not.toContain("__CONTENT_SIGNAL_VALUES__")
    expect(planApply(signalsPkg(), [], { ...all, search: "maybe" })).toMatchObject({ ok: false, error: "bad_answers" })
    expect(planApply(signalsPkg(), [], null)).toMatchObject({ ok: false, error: "bad_answers" })
    expect(planApply(signalsPkg(), [file(ROBOTS_FILE, "User-agent: *\nDisallow: /secret")], all)).toMatchObject({ ok: false, error: "robots_custom" })
    expect(planApply(signalsPkg(), [file(ROBOTS_FILE, "{% comment %} Added by Airtime {% endcomment %}")], all).ok).toBe(true)
  })
})

/** A pretend store that keeps its files, so what was written can be read back. */
function store(over: { refuse?: string; drop?: boolean } = {}) {
  const files: Record<string, Record<string, string>> = { [LIVE]: { [LAYOUT_FILE]: LAYOUT }, [COPY]: { [LAYOUT_FILE]: LAYOUT } }
  const writes: { theme: string; filename: string }[] = []
  const fetch: FetchJson = async (_u, init) => {
    const b = JSON.parse(String(init?.body))
    let json: unknown
    if (/themes\(first/.test(b.query)) json = { data: { themes: { nodes: [
      { id: LIVE, name: "Horizon", role: "MAIN", updatedAt: "2026-01-01T00:00:00Z" }, { id: COPY, name: "Copy of Horizon", role: "UNPUBLISHED", updatedAt: "2026-12-01T00:00:00Z" }] } } }
    else if (/themeFilesUpsert/.test(b.query)) {
      const errs = over.refuse ? [{ filename: over.refuse, message: "nope" }] : []
      if (!errs.length) for (const f of b.variables.files) { writes.push({ theme: b.variables.id, filename: f.filename }); if (!over.drop) files[b.variables.id]![f.filename] = f.body.value }
      json = { data: { themeFilesUpsert: { userErrors: errs } } }
    } else {
      const t = files[b.variables.id] ?? {}
      json = { data: { theme: { files: { nodes: (b.variables.names as string[]).filter((n) => n in t).map((n) => ({ filename: n, checksumMd5: "m", size: String(t[n]!.length), body: { content: t[n] } })) } } } }
    }
    return { ok: true, status: 200, json: async () => json }
  }
  return { fetch, files, writes }
}

describe("on the page", () => {
  const TOKEN = "t".repeat(32)
  const cfg: ShopifyConfig = { clientId: "id", clientSecret: "s", redirectUri: "https://x/api/shopify", encryptionKey: key }
  const fetcher: Fetcher = async (url) => new Response(url, { status: 404, finalUrl: url })
  const setup = async (s = store()) => {
    const ms = memoryStore()
    const deps: SiteDeps = { store: ms, fetcher, createLimiter: new MemoryLimiter(100), rescanLimiter: new MemoryLimiter(100), token: () => TOKEN, shopify: cfg, shopifyFetch: s.fetch }
    await handleSite({ client: "1.1.1.1", action: "create", url: "example-shop.com", platform: "shopify" } as never, deps)
    const far = new Date(Date.now() + 3600_000).toISOString()
    await ms.setShopify("site-1", { shop: "a.myshopify.com", scopes: ["write_themes"], access_enc: encryptToken(key, "tok"), refresh_enc: encryptToken(key, "r"), expires_at: far, refresh_expires_at: far, connected_at: far })
    // what the latest check found: an open business card and an open Content-Signal item
    await ms.addScan("site-1", { scanned_at: new Date(Date.now() + 1000).toISOString(), score: 40, label: "t", result: { platform: "shopify", checks: [], fixes: [fx("organization_completeness"), fx("content_signals")], fix_drafts: { organization_completeness: card } } })
    return { ms, deps, s }
  }
  const call = (deps: SiteDeps, body: Record<string, unknown>) => handleSite({ client: "1.1.1.1", token: TOKEN, ...body } as never, deps)

  it("puts the business card into a copy, reads it back, and has backed the files up first", async () => {
    const { deps, s, ms } = await setup()
    const r = await call(deps, { action: "shopify_apply", theme_id: COPY, what: "business_card" })
    expect(r.status).toBe(200)
    expect(r.body["applied"]).toMatchObject({ what: "business_card", verified: true, files: [{ filename: SNIPPET_FILE, verified: true }, { filename: LAYOUT_FILE, verified: true }] })
    expect(s.files[COPY]![SNIPPET_FILE]).toContain("application/ld+json")
    expect(s.files[COPY]![LAYOUT_FILE]).toContain("{% render 'airtime-business-card' %}")
    expect(r.body["inspection"]).toMatchObject({ layout: { rendersCard: true }, cardSnippet: true })
    expect(s.writes.map((w) => w.filename)).toEqual([SNIPPET_FILE, LAYOUT_FILE])
    // the backup holds the layout as it was before
    expect((await ms.getBackups("site-1", COPY)).find((b) => b.filename === LAYOUT_FILE)?.content).toBe(LAYOUT)
    // running it again changes nothing more and is still verified
    const again = await call(deps, { action: "shopify_apply", theme_id: COPY, what: "business_card" })
    expect(again.body["applied"]).toMatchObject({ verified: true })
    expect(s.files[COPY]![LAYOUT_FILE]!.match(/render 'airtime/g)).toHaveLength(1)
    expect((await ms.getBackups("site-1", COPY)).find((b) => b.filename === LAYOUT_FILE)?.content).toBe(LAYOUT)
  })
  it("never writes to the live theme", async () => {
    const { deps, s } = await setup()
    expect(await call(deps, { action: "shopify_apply", theme_id: LIVE, what: "business_card" })).toMatchObject({ status: 403, body: { error: "live_theme" } })
    expect(s.writes).toEqual([])
    expect(await call(deps, { action: "shopify_apply", theme_id: "gid://shopify/OnlineStoreTheme/9", what: "business_card" })).toMatchObject({ status: 404 })
  })
  it("writes the Content-Signal file only with all three answers", async () => {
    const { deps, s } = await setup()
    expect(await call(deps, { action: "shopify_apply", theme_id: COPY, what: "content_signals", answers: { "ai-train": "no" } })).toMatchObject({ status: 409, body: { error: "bad_answers" } })
    expect(s.writes).toEqual([])
    const ok = await call(deps, { action: "shopify_apply", theme_id: COPY, what: "content_signals", answers: { "ai-train": "no", search: "yes", "ai-input": "yes" } })
    expect(ok.body["applied"]).toMatchObject({ verified: true })
    expect(s.files[COPY]![ROBOTS_FILE]).toContain("ai-train=no, search=yes, ai-input=yes")
  })
  it("says so when the store does not hold what was sent, or refuses a file, and does not touch the layout after a failed snippet", async () => {
    const dropped = await setup(store({ drop: true }))
    expect((await call(dropped.deps, { action: "shopify_apply", theme_id: COPY, what: "business_card" })).body["applied"]).toMatchObject({ verified: false })
    const refused = await setup(store({ refuse: SNIPPET_FILE }))
    expect(await call(refused.deps, { action: "shopify_apply", theme_id: COPY, what: "business_card" })).toMatchObject({ status: 502, body: { error: "shopify_error" } })
    expect(refused.s.files[COPY]![LAYOUT_FILE]).toBe(LAYOUT)
  })
  it("says the app lacks permission, not that the connection is broken, when Shopify refuses the write", async () => {
    const deny: FetchJson = async (_u, init) => {
      const b = JSON.parse(String(init?.body))
      const json = /themeFilesUpsert/.test(b.query)
        ? { errors: [{ message: "Access denied for themeFilesUpsert field. Required access: write_themes and an exemption.", extensions: { code: "ACCESS_DENIED" } }] }
        : await (await store().fetch(_u, init)).json()
      return { ok: true, status: 200, json: async () => json }
    }
    const { deps } = await setup({ ...store(), fetch: deny })
    const r = await call(deps, { action: "shopify_apply", theme_id: COPY, what: "business_card" })
    expect(r).toMatchObject({ status: 403, body: { error: "no_permission" } })
    expect(String(r.body["message"])).toContain("exemption")
  })
  it("refuses an unknown item and an item with nothing to put in", async () => {
    const { deps } = await setup()
    expect(await call(deps, { action: "shopify_apply", theme_id: COPY, what: "llms_txt" })).toMatchObject({ status: 400 })
    const none = await setup()
    await none.ms.addScan("site-1", { scanned_at: new Date(Date.now() + 5000).toISOString(), score: 90, label: "t", result: { platform: "shopify", checks: [], fixes: [], fix_drafts: {} } })
    expect(await call(none.deps, { action: "shopify_apply", theme_id: COPY, what: "business_card" })).toMatchObject({ status: 409, body: { error: "nothing_to_apply" } })
  })
})
