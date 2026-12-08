import http from "node:http"
import type { AddressInfo } from "node:net"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { httpFetcher } from "../src/http"
import { cookiePairs, isPasswordPage, parsePasswordForm, storefrontLogin, withStorefrontCookie } from "../src/storefront"

// as Shopify's own password page is: a one-time token in a hidden field, tied to the session cookie of the same answer (no form_type here)
const TOKEN = "tok+/abc=="
const SESSION = "_shopify_essential=sess1"
const PASSWORD_PAGE = `<html><body><form method="post" action="/password" id="login_form" accept-charset="UTF-8"><input type="hidden" name="authenticity_token" value="tok&#43;/abc==" /><input type="password" name="password"></form></body></html>`
const OLD_STYLE_PAGE = `<form method="post" action="/password"><input type="hidden" name="form_type" value="storefront_password" /><input type="hidden" name="utf8" value="✓" /><input type="password" name="password"></form>`
const STORE_PAGE = `<html><head><title>The store</title></head><body><h1>The real store</h1></body></html>`

let store: http.Server
let other: http.Server
let base = ""
let otherBase = ""
const seen: { url: string; method: string; cookie: string; body: string }[] = []
const otherSeen: { cookie: string }[] = []

beforeAll(async () => {
  store = http.createServer((req, res) => {
    let body = ""
    req.on("data", (c) => (body += c))
    req.on("end", () => {
      const cookie = String(req.headers["cookie"] ?? "")
      seen.push({ url: req.url ?? "", method: req.method ?? "", cookie, body })
      const asksForPasswordPage = { "content-type": "text/html", "set-cookie": `${SESSION}; path=/; HttpOnly` }
      if (req.url === "/password" && req.method === "POST") {
        const form = new URLSearchParams(body)
        // the store accepts the password only from the session the form came with, with the form's own token
        const ok = form.get("password") === "open sesame" && form.get("authenticity_token") === TOKEN && cookie.includes(SESSION)
        if (ok) return void res.writeHead(302, { location: "/", "set-cookie": ["storefront_digest=abc123; path=/; expires=Wed, 09 Jun 2027 10:18:14 GMT; HttpOnly", "_shopify_y=zzz; path=/"] }).end()
        return void res.writeHead(200, asksForPasswordPage).end(PASSWORD_PAGE)
      }
      if (req.url === "/password") return void res.writeHead(200, asksForPasswordPage).end(PASSWORD_PAGE)
      if (req.url === "/away") return void res.writeHead(302, { location: `${otherBase}/echo` }).end()
      if (cookie.includes("storefront_digest=abc123")) return void res.writeHead(200, { "content-type": "text/html" }).end(STORE_PAGE)
      // a locked store sends the front door on to its password page, as Shopify does
      res.writeHead(302, { location: "/password" }).end()
    })
  })
  other = http.createServer((req, res) => {
    otherSeen.push({ cookie: String(req.headers["cookie"] ?? "") })
    res.writeHead(200, { "content-type": "text/plain" }).end("elsewhere")
  })
  await new Promise<void>((r) => store.listen(0, "127.0.0.1", r))
  await new Promise<void>((r) => other.listen(0, "127.0.0.1", r))
  base = `http://127.0.0.1:${(store.address() as AddressInfo).port}`
  otherBase = `http://127.0.0.1:${(other.address() as AddressInfo).port}`
})
afterAll(async () => {
  await new Promise<void>((r) => store.close(() => r()))
  await new Promise<void>((r) => other.close(() => r()))
})

const fetcher = () => httpFetcher({ allowPrivate: true })

describe("the password page", () => {
  it("is told apart from a store", () => {
    expect(isPasswordPage(PASSWORD_PAGE)).toBe(true)
    expect(isPasswordPage(OLD_STYLE_PAGE)).toBe(true)
    expect(isPasswordPage(`<form action='/password' method=post>`)).toBe(true)
    expect(isPasswordPage(STORE_PAGE)).toBe(false)
    expect(isPasswordPage(`<form action="/cart"><input name="password"></form>`)).toBe(false)
  })
  it("gives the form's hidden fields, decoded, and where it posts", () => {
    expect(parsePasswordForm(PASSWORD_PAGE, "https://s.myshopify.com/password")).toEqual({ action: "https://s.myshopify.com/password", fields: { authenticity_token: TOKEN } })
    expect(parsePasswordForm(OLD_STYLE_PAGE, "https://s.myshopify.com/")!.fields).toEqual({ form_type: "storefront_password", utf8: "✓" })
    expect(parsePasswordForm(STORE_PAGE, "https://s.myshopify.com/")).toBeNull()
  })
  it("never posts anywhere but the store's own host", () => {
    expect(parsePasswordForm(`<form action="https://evil.example/password"><input type="hidden" name="a" value="b"></form>`, "https://s.myshopify.com/password")).toBeNull()
  })
  it("gives the cookies out of a Set-Cookie that has commas in its dates", () => {
    expect(cookiePairs("storefront_digest=abc123; path=/; expires=Wed, 09 Jun 2027 10:18:14 GMT; HttpOnly, _shopify_y=zzz; path=/")).toEqual([["storefront_digest", "abc123"], ["_shopify_y", "zzz"]])
    expect(cookiePairs("")).toEqual([])
  })
})

describe("logging in to a password-protected store", () => {
  it("opens the store with the right password, and the cookie shows the real page", async () => {
    const r = await storefrontLogin(fetcher(), base, "open sesame")
    if (!r.ok) throw new Error(r.reason)
    expect(r.cookie).toContain("storefront_digest=abc123")
    const page = await withStorefrontCookie(fetcher(), new URL(base).host, r.cookie)(`${base}/`)
    expect(page.text).toContain("The real store")
  })
  it("says the password was wrong, and no cookie comes out of it", async () => {
    const r = await storefrontLogin(fetcher(), base, "nope")
    expect(r).toMatchObject({ ok: false, reason: "wrong" })
    // it says what the store answered, and never the password or a cookie value
    const detail = (r as { detail?: string }).detail ?? ""
    expect(detail).toContain("post 200")
    expect(detail).toContain("the password page")
    expect(detail).not.toMatch(/nope|sess1|abc123/)
  })
  it("does not depend on what the store calls its cookie: the front door opening is the proof", async () => {
    const renamed = http.createServer((req, res) => {
      let body = ""
      req.on("data", (c) => (body += c))
      req.on("end", () => {
        const cookie = String(req.headers["cookie"] ?? "")
        if (req.url === "/password" && req.method === "POST") {
          return void (new URLSearchParams(body).get("password") === "open sesame"
            ? res.writeHead(302, { location: "/", "set-cookie": "storefront_access=granted; path=/" }).end()
            : res.writeHead(200, { "content-type": "text/html" }).end(PASSWORD_PAGE))
        }
        if (req.url === "/password") return void res.writeHead(200, { "content-type": "text/html" }).end(PASSWORD_PAGE)
        if (cookie.includes("storefront_access=granted")) return void res.writeHead(200, { "content-type": "text/html" }).end(STORE_PAGE)
        res.writeHead(302, { location: "/password" }).end()
      })
    })
    await new Promise<void>((r) => renamed.listen(0, "127.0.0.1", r))
    const renamedBase = `http://127.0.0.1:${(renamed.address() as AddressInfo).port}`
    expect((await storefrontLogin(fetcher(), renamedBase, "open sesame")).ok).toBe(true)
    expect(await storefrontLogin(fetcher(), renamedBase, "nope")).toMatchObject({ ok: false, reason: "wrong" })
    await new Promise<void>((r) => renamed.close(() => r()))
  })
  it("says so when the store has no password page, or cannot be reached", async () => {
    const open = http.createServer((_q, s) => s.writeHead(200, { "content-type": "text/html" }).end(STORE_PAGE))
    await new Promise<void>((r) => open.listen(0, "127.0.0.1", r))
    const openBase = `http://127.0.0.1:${(open.address() as AddressInfo).port}`
    expect(await storefrontLogin(fetcher(), openBase, "x")).toEqual({ ok: false, reason: "not_protected" })
    await new Promise<void>((r) => open.close(() => r()))
    expect(await storefrontLogin(fetcher(), openBase, "x")).toEqual({ ok: false, reason: "unreachable" })
  })
  it("posts the form as the store gave it: its token, from the same session, and nothing it did not ask for", async () => {
    seen.length = 0
    await storefrontLogin(fetcher(), base, "open sesame")
    const post = seen.find((x) => x.method === "POST")!
    expect(Object.fromEntries(new URLSearchParams(post.body))).toEqual({ authenticity_token: TOKEN, password: "open sesame" })
    expect(post.cookie).toContain(SESSION)
  })
  it("sends the password only in the body of a post to the store, never in an address", async () => {
    seen.length = 0
    await storefrontLogin(fetcher(), base, "open sesame")
    expect(seen.some((s) => s.url.includes("open") || s.url.includes("sesame"))).toBe(false)
    const post = seen.find((s) => s.method === "POST")!
    expect(post.url).toBe("/password")
    expect(new URLSearchParams(post.body).get("password")).toBe("open sesame")
  })
})

describe("the cookie stays with the store", () => {
  it("is sent to the store, and not to another host the store redirects to", async () => {
    otherSeen.length = 0
    const f = withStorefrontCookie(fetcher(), new URL(base).host, "storefront_digest=abc123; _shopify_essential=sess1")
    const r = await f(`${base}/away`)
    expect(r.text).toBe("elsewhere")
    expect(otherSeen).toEqual([{ cookie: "" }])
    expect(seen.at(-1)!.cookie).toContain("storefront_digest=abc123")
  })
  it("is not sent at all when none was given", async () => {
    seen.length = 0
    await fetcher()(`${base}/`)
    expect(seen.at(-1)!.cookie).toBe("")
  })
})
