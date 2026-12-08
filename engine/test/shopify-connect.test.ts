import { createHmac, randomBytes } from "node:crypto"
import { describe, expect, it } from "vitest"
import { MemoryLimiter } from "../src/api"
import { Response, type Fetcher } from "../src/http"
import { accessTokenFor, connectStart, handleShopifyCallback, publicConnection, type ShopifyConfig } from "../src/shopify-connect"
import { decryptToken, makeState, type FetchJson } from "../src/shopify-oauth"
import { handleSite, hashToken, memoryStore, type SiteDeps } from "../src/sites"

const key = randomBytes(32).toString("base64")
const NOW = Date.UTC(2026, 11, 8, 3, 0, 0)
const grant = { access_token: "shpat_one", refresh_token: "shprt_one", expires_in: 3600, refresh_token_expires_in: 7776000, scope: "read_themes,write_themes" }
const config = (fetch: FetchJson, over: Partial<ShopifyConfig> = {}): ShopifyConfig => ({ clientId: "id", clientSecret: "secret", redirectUri: "https://airtime.example/api/shopify", encryptionKey: key, fetch, ...over })
const answers = (body: unknown, ok = true, status = 200): FetchJson => async () => ({ ok, status, json: async () => body })
const signed = (q: Record<string, string>) => ({ ...q, hmac: createHmac("sha256", "secret").update(Object.keys(q).sort().map((k) => `${k}=${q[k]}`).join("&")).digest("hex") })
const callback = (site: string, shop = "a.myshopify.com", over: Record<string, string> = {}) =>
  signed({ code: "c", shop, state: makeState("secret", site, shop, NOW), timestamp: "1", ...over })

describe("connecting a store to a page", () => {
  it("sends the owner to Shopify with a state for this page, and refuses a made-up address", () => {
    const r = connectStart(config(answers({})), "site-1", "My-Store", NOW)
    if (!r.ok) throw new Error("not ok")
    const u = new URL(r.url)
    expect(u.host).toBe("my-store.myshopify.com")
    expect(u.searchParams.get("redirect_uri")).toBe("https://airtime.example/api/shopify")
    expect(connectStart(config(answers({})), "site-1", "evil.com")).toMatchObject({ ok: false, error: "bad_shop" })
  })

  it("keeps the connection encrypted when Shopify sends the owner back correctly", async () => {
    const store = memoryStore()
    const out = await handleShopifyCallback(callback("site-1"), config(answers(grant)), store, NOW)
    expect(out.location).toBe("/#/shopify?status=ok")
    const c = (await store.getShopify("site-1"))!
    expect(c.shop).toBe("a.myshopify.com")
    expect(c.access_enc).not.toContain("shpat")
    expect(decryptToken(key, c.access_enc)).toBe("shpat_one")
    expect(decryptToken(key, c.refresh_enc)).toBe("shprt_one")
    expect(c.expires_at).toBe("2026-12-08T04:00:00.000Z")
    expect(JSON.stringify(publicConnection(c))).not.toMatch(/enc|shpat|shprt/)
  })

  it("does nothing when the signature, the state or the store do not match, or the owner refused", async () => {
    const store = memoryStore()
    const f = config(answers(grant))
    const cases: [string, Record<string, string>][] = [
      ["invalid", { ...callback("site-1"), code: "tampered" }],
      ["invalid", { ...callback("site-1"), hmac: "0".repeat(64) }],
      ["invalid", signed({ code: "c", shop: "b.myshopify.com", state: makeState("secret", "site-1", "a.myshopify.com", NOW), timestamp: "1" })],
      ["invalid", signed({ code: "c", shop: "a.myshopify.com", state: makeState("other", "site-1", "a.myshopify.com", NOW), timestamp: "1" })],
      ["invalid", signed({ shop: "a.myshopify.com", state: makeState("secret", "site-1", "a.myshopify.com", NOW), timestamp: "1" })],
      ["denied", { error: "access_denied", shop: "a.myshopify.com" }],
    ]
    for (const [want, q] of cases) expect((await handleShopifyCallback(q, f, store, NOW)).location, want).toBe(`/#/shopify?status=${want}`)
    expect(await store.getShopify("site-1")).toBeNull()
  })

  it("says why when the code cannot be traded, the grant lacks the theme permission, or nothing can be stored", async () => {
    const store = memoryStore()
    expect((await handleShopifyCallback(callback("site-1"), config(answers({}, false, 400)), store, NOW)).location).toBe("/#/shopify?status=exchange")
    expect((await handleShopifyCallback(callback("site-1"), config(answers({ ...grant, scope: "read_products" })), store, NOW)).location).toBe("/#/shopify?status=scope")
    const broken = { ...store, setShopify: async () => { throw new Error("down") } }
    expect((await handleShopifyCallback(callback("site-1"), config(answers(grant)), broken, NOW)).location).toBe("/#/shopify?status=storage")
    expect(await store.getShopify("site-1")).toBeNull()
  })
})

describe("using the token", () => {
  const connected = async (fetch: FetchJson) => {
    const store = memoryStore()
    await handleShopifyCallback(callback("site-1"), config(answers(grant)), store, NOW)
    return { store, cfg: config(fetch) }
  }
  it("gives the token while it is good, without calling Shopify", async () => {
    let calls = 0
    const { store, cfg } = await connected(async () => (calls++, { ok: true, status: 200, json: async () => ({}) }))
    expect(await accessTokenFor(cfg, store, "site-1", NOW + 10 * 60_000)).toEqual({ shop: "a.myshopify.com", token: "shpat_one" })
    expect(calls).toBe(0)
  })
  it("refreshes it when it is about to expire, and keeps the new pair in place of the old", async () => {
    const { store, cfg } = await connected(answers({ access_token: "shpat_two", refresh_token: "shprt_two", expires_in: 3600, refresh_token_expires_in: 7776000, scope: "write_themes" }))
    const got = await accessTokenFor(cfg, store, "site-1", NOW + 59 * 60_000)
    expect(got).toEqual({ shop: "a.myshopify.com", token: "shpat_two" })
    expect(decryptToken(key, (await store.getShopify("site-1"))!.refresh_enc)).toBe("shprt_two")
  })
  it("gives nothing when there is no connection, the refresh fails, or the refresh token has run out", async () => {
    const { store, cfg } = await connected(answers({}, false, 400))
    expect(await accessTokenFor(cfg, memoryStore(), "nobody", NOW)).toBeNull()
    expect(await accessTokenFor(cfg, store, "site-1", NOW + 59 * 60_000)).toBeNull()
    expect(await accessTokenFor(cfg, store, "site-1", NOW + 91 * 86400_000)).toBeNull()
  })
})

describe("on the page", () => {
  const fetcher: Fetcher = async (url) => new Response(url, { status: 404, finalUrl: url })
  const TOKEN = "t".repeat(32)
  const setup = async (shopify: ShopifyConfig | null) => {
    const store = memoryStore()
    const deps: SiteDeps = { store, fetcher, createLimiter: new MemoryLimiter(100), rescanLimiter: new MemoryLimiter(100), token: () => TOKEN, shopify }
    const made = await handleSite({ client: "1.1.1.1", action: "create", url: "example-shop.com", platform: "shopify" } as never, deps)
    return { store, deps, made }
  }
  const call = (deps: SiteDeps, body: Record<string, unknown>) => handleSite({ client: "1.1.1.1", token: TOKEN, ...body } as never, deps)

  it("offers the connection only when it is switched on, and gives a link for a valid address", async () => {
    const off = await setup(null)
    expect((off.made.body as { shopify: unknown }).shopify).toEqual({ enabled: false, connected: null, suggested: "" })
    expect((await call(off.deps, { action: "shopify_connect", shop: "a" })).status).toBe(503)
    const on = await setup(config(answers(grant)))
    expect((on.made.body as { shopify: { enabled: boolean } }).shopify.enabled).toBe(true)
    const r = await call(on.deps, { action: "shopify_connect", shop: "a" })
    expect(r.status).toBe(200)
    expect(new URL(r.body["url"] as string).host).toBe("a.myshopify.com")
    expect((await call(on.deps, { action: "shopify_connect", shop: "nope.com" })).status).toBe(400)
  })

  it("needs no typing when the page's own store is known: the page that was asked for says which store it is", async () => {
    const onShopify: Fetcher = async (url) => {
      const home = new URL(url).pathname === "/"
      return home
        ? new Response(url, { status: 200, finalUrl: url, headers: { "content-type": "text/html" }, body: new TextEncoder().encode('<html><head><title>Shop</title><script>var Shopify = Shopify || {}; Shopify.shop = "my-test-shop.myshopify.com";</script></head><body><h1>Shop</h1></body></html>'), chain: [], error: "" })
        : new Response(url, { status: 404, finalUrl: url })
    }
    const store = memoryStore()
    const deps: SiteDeps = { store, fetcher: onShopify, createLimiter: new MemoryLimiter(100), rescanLimiter: new MemoryLimiter(100), token: () => TOKEN, shopify: config(answers(grant)) }
    const made = await handleSite({ client: "1.1.1.1", action: "create", url: "shop-on-own-domain.com", platform: "shopify" } as never, deps)
    expect((made.body as { shopify: { suggested: string } }).shopify.suggested).toBe("my-test-shop.myshopify.com")
    // no address typed: the link goes to that store
    const r = await call(deps, { action: "shopify_connect" })
    expect(r.status).toBe(200)
    expect(new URL(r.body["url"] as string).host).toBe("my-test-shop.myshopify.com")
    // an address typed still wins
    expect(new URL((await call(deps, { action: "shopify_connect", shop: "other-shop" })).body["url"] as string).host).toBe("other-shop.myshopify.com")
  })

  it("knows the store of an older page from the address it was made from, though its stored check does not say", async () => {
    const store = memoryStore()
    const deps: SiteDeps = { store, fetcher: async (url) => new Response(url, { status: 404, finalUrl: url }), createLimiter: new MemoryLimiter(100), rescanLimiter: new MemoryLimiter(100), token: () => TOKEN, shopify: config(answers(grant)) }
    // a check made before the store's address was kept in it
    const site = await store.createSite({ token_hash: hashToken(TOKEN), url: "https://old-staging.myshopify.com", host: "old-staging.myshopify.com", platform: "shopify", name: "old-staging.myshopify.com" })
    await store.addScan(site.id, { scanned_at: "2026-12-08T00:00:00Z", score: 30, label: "not_ready", result: { gaps: [], checks: [], fixes: [], history: [] } as never })
    const view = await call(deps, { action: "get" })
    expect((view.body as { shopify: { suggested: string } }).shopify.suggested).toBe("old-staging.myshopify.com")
    const r = await call(deps, { action: "shopify_connect" })
    expect(r.status).toBe(200)
    expect(new URL(r.body["url"] as string).host).toBe("old-staging.myshopify.com")
  })

  it("says an address is needed when the page does not tell which store it is", async () => {
    const { deps } = await setup(config(answers(grant)))
    const r = await call(deps, { action: "shopify_connect" })
    expect(r.status).toBe(400)
    expect(r.body["error"]).toBe("bad_shop")
  })

  it("shows the connected store and never its tokens, and forgets it on request", async () => {
    const { store, deps } = await setup(config(answers(grant)))
    const site = (await store.findSite(hashToken(TOKEN)))!
    await handleShopifyCallback(callback(site.id), config(answers(grant)), store, NOW)
    const view = await call(deps, { action: "get" })
    expect(view.body["shopify"]).toMatchObject({ enabled: true, connected: { shop: "a.myshopify.com", scopes: ["read_themes", "write_themes"] } })
    expect(JSON.stringify(view.body)).not.toMatch(/shpat|shprt|access_enc|refresh_enc/)
    const gone = await call(deps, { action: "shopify_disconnect" })
    expect(gone.body["shopify"]).toMatchObject({ connected: null })
    expect(await store.getShopify(site.id)).toBeNull()
  })

  it("still opens when the table for connections is not there", async () => {
    const { store, deps } = await setup(config(answers(grant)))
    const broken = { ...store, getShopify: async () => { throw new Error("relation does not exist") } }
    const view = await call({ ...deps, store: broken }, { action: "get" })
    expect(view.status).toBe(200)
    expect(view.body["shopify"]).toMatchObject({ enabled: true, connected: null })
  })

  it("needs the page's own link", async () => {
    const { deps } = await setup(config(answers(grant)))
    expect((await handleSite({ client: "1.1.1.1", token: "x".repeat(32), action: "shopify_connect", shop: "a" } as never, deps)).status).toBe(404)
  })
})
