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
    else if (/metafieldsDelete/.test(b.query)) { for (const k of Object.keys(meta)) delete meta[k]; json = { data: { metafieldsDelete: { userErrors: [] } } } }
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

import { validateContact, withContact } from "../src/contact"

describe("the owner's contact details", () => {
  it("checks what is typed, and says what is missing", () => {
    expect(validateContact({ phone: "+62 21 555 0123", email: "Hi@Shop.example" })).toMatchObject({ phone: "+62 21 555 0123", email: "hi@shop.example" })
    expect(() => validateContact({})).toThrow(/phone number, an email/)
    expect(() => validateContact({ phone: "abc" })).toThrow(/phone/)
    expect(() => validateContact({ email: "nope" })).toThrow(/email/)
    expect(() => validateContact({ street: "1 High St" })).toThrow(/street, the city/)
    expect(validateContact({ street: "1 <b>High</b> St", locality: "Jakarta", country: "ID" }).street).not.toMatch(/[<>]/)
  })
  it("puts them in the card in the shape the check reads, replacing what was found", () => {
    const out = withContact({ name: "Shop", contactPoint: { telephone: "old" } }, validateContact({ phone: "+62 21 555 0123", street: "1 High St", locality: "Jakarta", country: "ID", postcode: "10110" }))
    expect(out["contactPoint"]).toEqual({ "@type": "ContactPoint", contactType: "customer service", telephone: "+62 21 555 0123" })
    expect(out["address"]).toMatchObject({ "@type": "PostalAddress", streetAddress: "1 High St", addressLocality: "Jakarta", addressCountry: "ID", postalCode: "10110" })
    expect(withContact({ name: "Shop" }, null)).toEqual({ name: "Shop" })
  })
})

describe("the card job on the page", () => {
  const TOKEN = "t".repeat(32)
  const cfg: ShopifyConfig = { clientId: "client-1", clientSecret: "s", redirectUri: "https://x/api/shopify", encryptionKey: key }
  const fetcher: Fetcher = async (url) => new Response(url, { status: 404, finalUrl: url })
  const setup = async (s = shop()) => {
    const ms = memoryStore()
    const deps: SiteDeps = { store: ms, fetcher, createLimiter: new MemoryLimiter(100), rescanLimiter: new MemoryLimiter(100), token: () => TOKEN, shopify: cfg, shopifyFetch: s.fetch }
    await handleSite({ client: "1.1.1.1", action: "create", url: "example-shop.com", platform: "shopify" } as never, deps)
    const far = new Date(Date.now() + 3600_000).toISOString()
    await ms.setShopify("site-1", { shop: "a.myshopify.com", scopes: ["read_themes"], access_enc: encryptToken(key, "tok"), refresh_enc: encryptToken(key, "r"), expires_at: far, refresh_expires_at: far, connected_at: far })
    return { deps, s, ms }
  }
  const call = (deps: SiteDeps, body: Record<string, unknown>) => handleSite({ client: "1.1.1.1", token: TOKEN, ...body } as never, deps)
  const scanWith = (ms: ReturnType<typeof memoryStore>, drafts: Record<string, unknown>, fixes: unknown[], at: number) =>
    ms.addScan("site-1", { scanned_at: new Date(Date.now() + at).toISOString(), score: 40, label: "t", result: { platform: "shopify", checks: [], fixes, fix_drafts: drafts } })

  it("reports the state without changing anything", async () => {
    const { deps, s } = await setup()
    const r = await call(deps, { action: "shopify_card" })
    expect(r.body).toMatchObject({ saved: false, has_contact: false, published: null, removed: null })
    expect(Object.keys(s.meta)).toEqual([])
  })
  it("saves the owner's contact on the page, refuses bad input, and publishes it in the card", async () => {
    const { deps, ms } = await setup()
    await scanWith(ms, { organization_completeness: card }, [fx("organization_completeness")], 1000)
    expect(await call(deps, { action: "contact_set", contact: { phone: "x" } })).toMatchObject({ status: 400, body: { error: "bad_contact" } })
    const set = await call(deps, { action: "contact_set", contact: { phone: "+62 21 555 0123", street: "1 High St", locality: "Jakarta", country: "ID" } })
    expect(set.body["contact"]).toMatchObject({ phone: "+62 21 555 0123", locality: "Jakarta" })
    const r = await call(deps, { action: "shopify_publish_card" })
    expect(r.body).toMatchObject({ saved: true, has_contact: true, published: { verified: true } })
  })
  it("keeps what is already in the store when a later check no longer offers a card, so nothing is lost", async () => {
    const { deps, ms, s } = await setup()
    await scanWith(ms, { organization_completeness: card }, [fx("organization_completeness")], 1000)
    await call(deps, { action: "shopify_publish_card" })
    await scanWith(ms, {}, [], 5000)
    await call(deps, { action: "contact_set", contact: { phone: "+62 21 555 0123" } })
    const r = await call(deps, { action: "shopify_publish_card" })
    expect(r.status).toBe(200)
    const kept = JSON.parse(Object.values(s.meta)[0]!)
    expect(kept.description).toBe("d {{ x }}")
    expect(kept.contactPoint.telephone).toBe("+62 21 555 0123")
  })
  it("undoes: takes the card out of the store", async () => {
    const { deps, ms, s } = await setup()
    await scanWith(ms, { organization_completeness: card }, [fx("organization_completeness")], 1000)
    await call(deps, { action: "shopify_publish_card" })
    expect(Object.keys(s.meta)).toHaveLength(1)
    const r = await call(deps, { action: "shopify_unpublish_card" })
    expect(r.body).toMatchObject({ removed: { removed: true }, saved: false })
    expect(Object.keys(s.meta)).toEqual([])
  })
})
