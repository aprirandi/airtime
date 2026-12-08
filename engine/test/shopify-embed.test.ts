import { randomBytes } from "node:crypto"
import { describe, expect, it } from "vitest"
import { MemoryLimiter } from "../src/api"
import { Response, type Fetcher } from "../src/http"
import { embedState, activateUrl, publishCard } from "../src/shopify-embed"
import type { ShopifyConfig } from "../src/shopify-connect"
import { encryptToken, type FetchJson } from "../src/shopify-oauth"
import { handleSite, memoryStore, type SiteDeps } from "../src/sites"

const key = randomBytes(32).toString("base64")
const LIVE = "gid://shopify/OnlineStoreTheme/1"
const card = { "@context": "https://schema.org", "@type": "Organization", name: "Shop </script><b>", url: "https://shop.example/", description: "d {{ x }}", contactPoint: [{ "@type": "ContactPoint", telephone: "1", contactType: "customer service" }], address: [{ "@type": "PostalAddress", streetAddress: "1 High St", addressCountry: "AU" }] }
const fx = (id: string) => ({ check_id: id, status: "open", confirm: [] }) as never
const settings = (blocks: Record<string, unknown>) => `/*\n * comment\n */\n${JSON.stringify({ current: { blocks } })}`

describe("is the app embed on", () => {
  const type = "shopify://apps/airtime/blocks/airtime-business-card/abc-123"
  it("reads the theme's settings file, comment block and all", () => {
    expect(embedState(settings({ a: { type } }))).toBe("active")
    expect(embedState(settings({ a: { type, disabled: false } }))).toBe("active")
    expect(embedState(settings({ a: { type, disabled: true } }))).toBe("off")
    expect(embedState(settings({ a: { type: "shopify://apps/other/blocks/x/1" } }))).toBe("absent")
    expect(embedState(settings({}))).toBe("absent")
    expect(embedState("not json")).toBe("unknown")
    expect(embedState(null)).toBe("unknown")
  })
  it("builds the editor link that switches it on", () => {
    expect(activateUrl("a.myshopify.com", "cid")).toBe("https://a.myshopify.com/admin/themes/current/editor?context=apps&activateAppId=cid/airtime-business-card")
  })
})

/** A pretend store with one app installation that keeps its metafield. */
function shop(over: { refuse?: boolean; drop?: boolean; embed?: string } = {}) {
  const meta: Record<string, string> = {}
  const calls: string[] = []
  const fetch: FetchJson = async (_u, init) => {
    const b = JSON.parse(String(init?.body))
    calls.push(b.query.trim().slice(0, 30))
    let json: unknown
    if (/currentAppInstallation \{ id \}/.test(b.query)) json = { data: { currentAppInstallation: { id: "gid://shopify/AppInstallation/7" } } }
    else if (/metafieldsSet/.test(b.query)) {
      const m = b.variables.m[0]
      if (over.refuse) json = { data: { metafieldsSet: { userErrors: [{ message: "bad" }] } } }
      else { if (!over.drop) meta[`${m.ownerId}|${m.namespace}|${m.key}`] = m.value; json = { data: { metafieldsSet: { userErrors: [] } } } }
    } else if (/metafield\(namespace/.test(b.query)) json = { data: { currentAppInstallation: { metafield: meta["gid://shopify/AppInstallation/7|airtime|business_card"] ? { value: meta["gid://shopify/AppInstallation/7|airtime|business_card"] } : null } } }
    else if (/themes\(first/.test(b.query)) json = { data: { themes: { nodes: [{ id: LIVE, name: "Horizon", role: "MAIN", updatedAt: "2026-01-01T00:00:00Z" }] } } }
    else json = { data: { theme: { files: { nodes: over.embed === undefined ? [] : [{ filename: "config/settings_data.json", checksumMd5: "m", size: "5", body: { content: over.embed } }] } } } }
    return { ok: true, status: 200, json: async () => json }
  }
  return { fetch, meta, calls }
}

describe("saving the card", () => {
  it("stores it escaped and reads it back", async () => {
    const s = shop()
    const r = await publishCard({ shop: "a.myshopify.com", token: "t", fetch: s.fetch }, card)
    expect(r.verified).toBe(true)
    const stored = Object.values(s.meta)[0]!
    expect(stored).not.toMatch(/<|>|\{\{|\{%/)
    expect(JSON.parse(stored)).toMatchObject({ "@type": "Organization", name: "Shop </script><b>" })
  })
  it("says it is not verified when the store does not hold what was sent, and fails on a refusal", async () => {
    expect((await publishCard({ shop: "a.myshopify.com", token: "t", fetch: shop({ drop: true }).fetch }, card)).verified).toBe(false)
    await expect(publishCard({ shop: "a.myshopify.com", token: "t", fetch: shop({ refuse: true }).fetch }, card)).rejects.toMatchObject({ code: "refused" })
  })
})

describe("on the page", () => {
  const TOKEN = "t".repeat(32)
  const cfg: ShopifyConfig = { clientId: "client-1", clientSecret: "s", redirectUri: "https://x/api/shopify", encryptionKey: key }
  const fetcher: Fetcher = async (url) => new Response(url, { status: 404, finalUrl: url })
  const setup = async (s = shop()) => {
    const ms = memoryStore()
    const deps: SiteDeps = { store: ms, fetcher, createLimiter: new MemoryLimiter(100), rescanLimiter: new MemoryLimiter(100), token: () => TOKEN, shopify: cfg, shopifyFetch: s.fetch }
    await handleSite({ client: "1.1.1.1", action: "create", url: "example-shop.com", platform: "shopify" } as never, deps)
    const far = new Date(Date.now() + 3600_000).toISOString()
    await ms.setShopify("site-1", { shop: "a.myshopify.com", scopes: ["read_themes"], access_enc: encryptToken(key, "tok"), refresh_enc: encryptToken(key, "r"), expires_at: far, refresh_expires_at: far, connected_at: far })
    await ms.addScan("site-1", { scanned_at: new Date(Date.now() + 1000).toISOString(), score: 40, label: "t", result: { platform: "shopify", checks: [], fixes: [fx("organization_completeness")], fix_drafts: { organization_completeness: card } } })
    return { deps, s }
  }
  const call = (deps: SiteDeps, body: Record<string, unknown>) => handleSite({ client: "1.1.1.1", token: TOKEN, ...body } as never, deps)

  it("publishes the card without writing any theme file, and says whether the embed is on in the live theme", async () => {
    const off = await setup(shop({ embed: settings({}) }))
    const r = await call(off.deps, { action: "shopify_publish_card" })
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ published: { verified: true }, embed: "absent", activate_url: "https://a.myshopify.com/admin/themes/current/editor?context=apps&activateAppId=client-1/airtime-business-card" })
    expect(off.s.calls.some((c) => /themeFiles/.test(c))).toBe(false)
    const on = await setup(shop({ embed: settings({ a: { type: "shopify://apps/airtime/blocks/airtime-business-card/u" } }) }))
    expect((await call(on.deps, { action: "shopify_publish_card" })).body["embed"]).toBe("active")
  })
  it("needs a connected store and something to publish", async () => {
    const { deps } = await setup()
    const ms = deps.store!
    await ms.deleteShopify("site-1")
    expect(await call(deps, { action: "shopify_publish_card" })).toMatchObject({ status: 409, body: { error: "not_connected" } })
    const none = await setup()
    await none.deps.store!.addScan("site-1", { scanned_at: new Date(Date.now() + 5000).toISOString(), score: 90, label: "t", result: { platform: "shopify", checks: [], fixes: [], fix_drafts: {} } })
    expect(await call(none.deps, { action: "shopify_publish_card" })).toMatchObject({ status: 409, body: { error: "nothing_to_apply" } })
  })
})
