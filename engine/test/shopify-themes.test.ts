import { randomBytes } from "node:crypto"
import { describe, expect, it } from "vitest"
import { MemoryLimiter } from "../src/api"
import { Response, type Fetcher } from "../src/http"
import { AdminError, adminQuery } from "../src/shopify-admin"
import { accessTokenFor, type ShopifyConfig } from "../src/shopify-connect"
import { inspectFiles, listThemes, readFiles, type ThemeFile } from "../src/shopify-themes"
import { encryptToken, type FetchJson } from "../src/shopify-oauth"
import { handleSite, memoryStore, type SiteDeps } from "../src/sites"

const key = randomBytes(32).toString("base64")
const T1 = "gid://shopify/OnlineStoreTheme/111"
const T2 = "gid://shopify/OnlineStoreTheme/222"
const LAYOUT = "<!doctype html><html><head><title>x</title></head><body>{{ content_for_layout }}</body></html>"

/** A pretend Shopify: answers the two questions the reader asks, and remembers the token it was shown. */
function shopify(over: { themes?: unknown[]; files?: Record<string, { content?: string; size?: number; checksum?: string }>; status?: number; errors?: unknown[] } = {}) {
  const seen: { url: string; token: string; query: string }[] = []
  const fetch: FetchJson = async (url, init) => {
    const body = JSON.parse(String(init?.body))
    seen.push({ url, token: (init?.headers as Record<string, string>)["x-shopify-access-token"] ?? "", query: body.query })
    const status = over.status ?? 200
    let json: unknown = {}
    if (over.errors) json = { errors: over.errors }
    else if (/themes\(first/.test(body.query)) json = { data: { themes: { nodes: over.themes ?? [
      { id: T2, name: "Copy", role: "UNPUBLISHED", updatedAt: "2026-12-07T00:00:00Z" },
      { id: T1, name: "Dawn", role: "MAIN", updatedAt: "2026-01-01T00:00:00Z" },
      { id: "gid://shopify/OnlineStoreTheme/9", name: "App", role: "DEMO", updatedAt: "2026-01-01T00:00:00Z" },
    ] } } }
    else {
      const files = over.files ?? { "layout/theme.liquid": { content: LAYOUT, size: LAYOUT.length, checksum: "abc" } }
      const wanted: string[] = body.variables.names
      json = { data: { theme: { files: { nodes: wanted.filter((n) => files[n]).map((n) => ({ filename: n, checksumMd5: files[n]!.checksum ?? "sum", size: String(files[n]!.size ?? 5), body: { content: files[n]!.content } })) } } } }
    }
    return { ok: status < 400, status, json: async () => json }
  }
  return { fetch, seen }
}

describe("the Admin client", () => {
  const base = { shop: "a.myshopify.com", token: "shpat_secret", query: "query { shop { name } }" }
  it("sends the token only to the store's own address", async () => {
    const s = shopify()
    await adminQuery({ ...base, fetch: s.fetch, query: "query { themes(first: 1) { nodes { id } } }" })
    expect(s.seen[0]).toMatchObject({ url: "https://a.myshopify.com/admin/api/2026-10/graphql.json", token: "shpat_secret" })
    await expect(adminQuery({ ...base, shop: "evil.com", fetch: s.fetch })).rejects.toMatchObject({ code: "refused" })
    await expect(adminQuery({ ...base, shop: "a.myshopify.com.evil.com", fetch: s.fetch })).rejects.toMatchObject({ code: "refused" })
    expect(s.seen).toHaveLength(1)
  })
  it("turns each way of failing into an error that says what to do, without the token", async () => {
    const code = async (o: Parameters<typeof shopify>[0]) => adminQuery({ ...base, query: "query { themes(first: 1) { nodes { id } } }", fetch: shopify(o).fetch }).catch((e: AdminError) => e)
    expect(await code({ status: 401 })).toMatchObject({ code: "unauthorized" })
    expect(await code({ status: 403 })).toMatchObject({ code: "no_permission" })
    expect(await code({ status: 429 })).toMatchObject({ code: "throttled" })
    expect(await code({ status: 500 })).toMatchObject({ code: "unreachable" })
    expect(await code({ errors: [{ message: "x", extensions: { code: "THROTTLED" } }] })).toMatchObject({ code: "throttled" })
    expect(await code({ errors: [{ message: "x", extensions: { code: "ACCESS_DENIED" } }] })).toMatchObject({ code: "no_permission", message: expect.stringContaining("x") })
    const refused = await code({ errors: [{ message: "bad field" }] })
    expect(refused).toMatchObject({ code: "refused" })
    expect(String((refused as Error).message)).not.toContain("shpat")
    const down: FetchJson = async () => { throw new Error("boom shpat_secret") }
    const e = (await adminQuery({ ...base, query: "q", fetch: down }).catch((x: unknown) => x)) as AdminError
    expect(e).toMatchObject({ code: "unreachable" })
    expect(e.message).not.toContain("shpat")
  })
})

describe("reading themes and files", () => {
  it("lists the live theme first and leaves out roles a person does not work with", async () => {
    const t = await listThemes({ shop: "a.myshopify.com", token: "t", fetch: shopify().fetch })
    expect(t.map((x) => x.id)).toEqual([T1, T2])
    expect(t[0]).toMatchObject({ name: "Dawn", role: "MAIN" })
  })
  it("reads the files that exist and only those", async () => {
    const s = shopify()
    const f = await readFiles({ shop: "a.myshopify.com", token: "t", fetch: s.fetch }, T1, ["layout/theme.liquid", "templates/robots.txt.liquid"])
    expect(f).toEqual([{ filename: "layout/theme.liquid", content: LAYOUT, checksum: "abc", size: LAYOUT.length }])
    await expect(readFiles({ shop: "a.myshopify.com", token: "t", fetch: s.fetch }, "not-a-theme", [])).rejects.toThrow()
  })
  it("tells whether the head is there, whether the card is already rendered, and whose robots.txt it is", () => {
    const f = (filename: string, content: string | null): ThemeFile => ({ filename, content, checksum: "x", size: content?.length ?? 0 })
    expect(inspectFiles([])).toEqual({ layout: { exists: false, hasHead: false, rendersCard: false, size: 0 }, cardSnippet: false, robots: "default" })
    const done = inspectFiles([f("layout/theme.liquid", `<head>\n{% render 'airtime-business-card' %}\n</head>`), f("snippets/airtime-business-card.liquid", "x"), f("templates/robots.txt.liquid", "# Added by Airtime\nContent-Signal: ai-train=no")])
    expect(done).toMatchObject({ layout: { hasHead: true, rendersCard: true }, cardSnippet: true, robots: "airtime" })
    expect(inspectFiles([f("layout/theme.liquid", "<HEAD data-x>"), f("templates/robots.txt.liquid", "User-agent: *")])).toMatchObject({ layout: { hasHead: true, rendersCard: false }, robots: "custom" })
    expect(inspectFiles([f("layout/theme.liquid", "<header>no head</header>")]).layout.hasHead).toBe(false)
  })
})

describe("on the page", () => {
  const TOKEN = "t".repeat(32)
  const cfg: ShopifyConfig = { clientId: "id", clientSecret: "s", redirectUri: "https://x/api/shopify", encryptionKey: key }
  const fetcher: Fetcher = async (url) => new Response(url, { status: 404, finalUrl: url })
  const setup = async (s = shopify(), connect = true) => {
    const store = memoryStore()
    const deps: SiteDeps = { store, fetcher, createLimiter: new MemoryLimiter(100), rescanLimiter: new MemoryLimiter(100), token: () => TOKEN, shopify: cfg, shopifyFetch: s.fetch }
    await handleSite({ client: "1.1.1.1", action: "create", url: "example-shop.com", platform: "shopify" } as never, deps)
    if (connect) {
      const far = new Date(Date.now() + 3600_000).toISOString()
      await store.setShopify("site-1", { shop: "a.myshopify.com", scopes: ["read_themes", "write_themes"], access_enc: encryptToken(key, "shpat_live"), refresh_enc: encryptToken(key, "r"), expires_at: far, refresh_expires_at: far, connected_at: far })
    }
    return { store, deps, s }
  }
  const call = (deps: SiteDeps, body: Record<string, unknown>) => handleSite({ client: "1.1.1.1", token: TOKEN, ...body } as never, deps)

  it("needs a connected store", async () => {
    const { deps } = await setup(shopify(), false)
    expect(await call(deps, { action: "shopify_themes" })).toMatchObject({ status: 409, body: { error: "not_connected" } })
    expect(await call(deps, { action: "shopify_backup", theme_id: T2 })).toMatchObject({ status: 409 })
  })
  it("lists themes, then inspects one the store really has", async () => {
    const { deps, s } = await setup()
    const list = await call(deps, { action: "shopify_themes" })
    expect(list.status).toBe(200)
    expect((list.body["themes"] as { id: string }[]).map((t) => t.id)).toEqual([T1, T2])
    expect(s.seen[0]!.token).toBe("shpat_live")
    const one = await call(deps, { action: "shopify_themes", theme_id: T2 })
    expect(one.body["inspection"]).toMatchObject({ layout: { exists: true, hasHead: true }, robots: "default" })
    expect(await call(deps, { action: "shopify_themes", theme_id: "gid://shopify/OnlineStoreTheme/5" })).toMatchObject({ status: 404 })
  })
  it("takes a backup of the files, keeps the first copy, and never shows the content", async () => {
    const { deps, store } = await setup()
    const r = await call(deps, { action: "shopify_backup", theme_id: T2 })
    expect(r.status).toBe(200)
    const b = r.body["backup"] as { filename: string; existed: boolean }[]
    expect(b.map((x) => [x.filename, x.existed])).toEqual([["layout/theme.liquid", true], ["templates/robots.txt.liquid", false], ["snippets/airtime-business-card.liquid", false]])
    expect(JSON.stringify(r.body)).not.toContain("content_for_layout")
    expect((await store.getBackups("site-1", T2)).find((x) => x.filename === "layout/theme.liquid")?.content).toBe(LAYOUT)
    // the store changes, a second backup must not replace the original
    const changed = shopify({ files: { "layout/theme.liquid": { content: LAYOUT + "<!-- changed -->" } } })
    const again = await call({ ...deps, shopifyFetch: changed.fetch }, { action: "shopify_backup", theme_id: T2 })
    expect(again.status).toBe(200)
    expect((await store.getBackups("site-1", T2)).find((x) => x.filename === "layout/theme.liquid")?.content).toBe(LAYOUT)
    expect(await store.getBackups("site-1", T1)).toEqual([])
  })
  it("refuses to back up a file that is not text, and says to reconnect when Shopify no longer accepts the token", async () => {
    const binary = await setup(shopify({ files: { "layout/theme.liquid": {} } }))
    expect(await call(binary.deps, { action: "shopify_backup", theme_id: T2 })).toMatchObject({ status: 422, body: { error: "not_text" } })
    expect(await binary.store.getBackups("site-1", T2)).toEqual([])
    const out = await setup(shopify({ status: 401 }))
    expect(await call(out.deps, { action: "shopify_themes" })).toMatchObject({ status: 409, body: { error: "reconnect" } })
    expect(await accessTokenFor(cfg, out.store, "site-1")).not.toBeNull()
  })
})
