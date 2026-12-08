import { randomBytes } from "node:crypto"
import { describe, expect, it } from "vitest"
import { MemoryLimiter } from "../src/api"
import { Response, type Fetcher } from "../src/http"
import { handleSite, hashToken, memoryStore, type SiteDeps } from "../src/sites"

const PASSWORD_PAGE = `<html><head><title>Opening soon</title></head><body><form method="post" action="/password"><input type="hidden" name="authenticity_token" value="tok"><input type="password" name="password"></form></body></html>`
const STORE_PAGE = `<html lang="en"><head><title>The Shop</title><script src="https://cdn.shopify.com/s/a.js"></script></head><body><h1>The Shop</h1><p>${"We sell things. ".repeat(40)}</p></body></html>`

/** A store behind its password: the real page only for a visitor with the cookie that the right password gives. */
function shop(state: { password: string; posts: number }): Fetcher {
  const html = (url: string, body: string, headers: Record<string, string> = {}, status = 200) =>
    new Response(url, { status, finalUrl: url, headers: { "content-type": "text/html; charset=utf-8", ...headers }, body: new TextEncoder().encode(body), chain: [], error: "" })
  return async (url, o = {}) => {
    const path = new URL(url).pathname
    if (path === "/password" && o.method === "POST") {
      state.posts++
      const form = new URLSearchParams(o.body ?? "")
      const ok = form.get("password") === state.password && form.get("authenticity_token") === "tok" && Boolean(o.cookie?.value.includes("_shopify_essential=sess"))
      return ok ? html(url, "", { "set-cookie": "storefront_digest=good; path=/; expires=Wed, 09 Jun 2027 10:18:14 GMT" }, 302) : html(url, PASSWORD_PAGE)
    }
    if (path === "/password") return html(url, PASSWORD_PAGE, { "set-cookie": "_shopify_essential=sess; path=/" })
    if (path !== "/") return new Response(url, { status: 404, finalUrl: url })
    return html(url, o.cookie?.value.includes("storefront_digest=good") ? STORE_PAGE : PASSWORD_PAGE)
  }
}

const key = randomBytes(32).toString("base64")
const TOKEN = "t".repeat(32)
function setup(over: Partial<SiteDeps> = {}, state = { password: "open sesame", posts: 0 }) {
  const store = memoryStore()
  const deps: SiteDeps = { store, fetcher: shop(state), createLimiter: new MemoryLimiter(100), rescanLimiter: new MemoryLimiter(100), passwordLimiter: new MemoryLimiter(50, 10 * 60_000), token: () => TOKEN, secretKey: key, ...over }
  return { store, deps, state }
}
const call = (deps: SiteDeps, body: Record<string, unknown>) => handleSite({ client: "1.1.1.1", token: TOKEN, ...body } as never, deps)
const create = (deps: SiteDeps, extra: Record<string, unknown> = {}) => call(deps, { action: "create", url: "shop-test.com", platform: "shopify", token: undefined, ...extra })

describe("a store behind its password", () => {
  it("is shown as protected when no password was given, since the score read the password page", async () => {
    const { deps } = setup()
    const r = await create(deps)
    expect(r.status).toBe(200)
    expect(r.body["storefront"]).toEqual({ enabled: true, protected: true, saved: false })
  })

  it("is read with the right password, which is kept encrypted and never shown", async () => {
    const { store, deps } = setup()
    const r = await create(deps, { password: "open sesame" })
    expect(r.status).toBe(200)
    expect(r.body["storefront"]).toEqual({ enabled: true, protected: false, saved: true })
    expect(JSON.stringify(r.body)).not.toMatch(/open sesame|password_enc/)
    const site = (await store.findSite(hashToken(TOKEN)))!
    const sealed = (await store.getPassword(site.id))!
    expect(sealed).not.toContain("open sesame")
    expect(sealed.startsWith("v1.")).toBe(true)
    const got = await call(deps, { action: "get" })
    expect(JSON.stringify(got.body)).not.toMatch(/open sesame|password_enc/)
  })

  it("does not count the jump from the password page to the store as progress", async () => {
    const { deps } = setup()
    const first = await create(deps)
    const before = (first.body as { latest: { score: number } }).latest.score
    const after = await call(deps, { action: "password_set", password: "open sesame" })
    const v = after.body as { latest: { score: number }; baseline: { score: number } | null; history: { score: number }[]; done: string[] }
    expect(v.latest.score).toBeGreaterThan(before)
    // the "before" is the first look at the store itself, so nothing has changed since it, and nothing is claimed as done
    expect(v.baseline?.score).toBe(v.latest.score)
    expect(v.history).toHaveLength(1)
    expect(v.done).toEqual([])
    // a re-check after that compares with the first look at the store
    const again = (await call(deps, { action: "rescan" })).body as { history: unknown[]; baseline: { score: number } | null }
    expect(again.history).toHaveLength(2)
    expect(again.baseline?.score).toBe(v.latest.score)
  })

  it("keeps the password page as the only look when that is all there is", async () => {
    const { deps } = setup()
    const v = (await create(deps)).body as { baseline: unknown; history: unknown[] }
    expect(v.baseline).not.toBeNull()
    expect(v.history).toHaveLength(1)
  })

  it("makes no page when the password is wrong", async () => {
    const { store, deps } = setup()
    const r = await create(deps, { password: "nope" })
    expect(r.status).toBe(400)
    expect(r.body["error"]).toBe("password_wrong")
    expect(String(r.body["detail"])).toContain("the password page")
    expect(JSON.stringify(r.body)).not.toContain("nope")
    expect(await store.findSite(hashToken(TOKEN))).toBeNull()
  })

  it("can be added to a page afterwards, and is then used by every re-check", async () => {
    const { deps } = setup()
    await create(deps)
    const set = await call(deps, { action: "password_set", password: "open sesame" })
    expect(set.body["storefront"]).toEqual({ enabled: true, protected: false, saved: true })
    const again = await call(deps, { action: "rescan" })
    expect(again.status).toBe(200)
    expect(again.body["storefront"]).toMatchObject({ protected: false, saved: true })
  })

  it("asks for the new password when the saved one stops working", async () => {
    const { deps, state } = setup()
    await create(deps, { password: "open sesame" })
    state.password = "changed"
    const r = await call(deps, { action: "rescan" })
    expect(r.status).toBe(409)
    expect(r.body["error"]).toBe("password_changed")
    expect((await call(deps, { action: "get" })).body["storefront"]).toMatchObject({ saved: false })
  })

  it("forgets the password on request", async () => {
    const { store, deps } = setup()
    await create(deps, { password: "open sesame" })
    const site = (await store.findSite(hashToken(TOKEN)))!
    const r = await call(deps, { action: "password_clear" })
    expect(r.body["storefront"]).toMatchObject({ saved: false })
    expect(await store.getPassword(site.id)).toBeNull()
  })

  it("is for Shopify stores only, and only when the service can keep a secret", async () => {
    const off = setup({ secretKey: undefined })
    expect((await create(off.deps, { password: "x" })).body["error"]).toBe("password_off")
    const wp = setup()
    expect((await create(wp.deps, { platform: "wordpress", password: "x" })).body["error"]).toBe("not_supported")
    const page = setup()
    await create(page.deps, { platform: "wix" })
    expect((await call(page.deps, { action: "password_set", password: "x" })).body["error"]).toBe("not_supported")
    for (const bad of ["", "a\nb", "x".repeat(300), 5]) expect((await call(page.deps, { action: "password_set", password: bad })).status, String(bad)).toBe(400)
  })

  it("cannot be used to guess a store's password: tries are limited, and a refused try posts nothing more", async () => {
    const { deps, state } = setup({ passwordLimiter: new MemoryLimiter(3, 10 * 60_000) })
    await create(deps)
    const statuses: number[] = []
    for (let i = 0; i < 5; i++) statuses.push((await call(deps, { action: "password_set", password: `guess ${i}` })).status)
    expect(statuses).toEqual([400, 400, 400, 429, 429])
    expect(state.posts).toBe(3)
  })

  it("is left alone when the store has no password page at all: nothing is saved", async () => {
    const open: Fetcher = async (url) => (new URL(url).pathname === "/" ? new Response(url, { status: 200, finalUrl: url, headers: { "content-type": "text/html" }, body: new TextEncoder().encode(STORE_PAGE), chain: [], error: "" }) : new Response(url, { status: 404, finalUrl: url }))
    const { deps } = setup({ fetcher: open })
    const r = await create(deps, { password: "whatever" })
    expect(r.status).toBe(200)
    expect(r.body["storefront"]).toEqual({ enabled: true, protected: false, saved: false })
  })
})
