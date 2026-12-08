import { createHmac, randomBytes } from "node:crypto"
import { describe, expect, it } from "vitest"
import { authorizeUrl, callbackHmacValid, decryptToken, encryptToken, exchangeCode, makeState, normalizeShop, readState, ShopifyAuthError, type FetchJson } from "../src/shopify-oauth"

describe("the store's address", () => {
  it("accepts a myshopify.com address, however it is typed", () => {
    for (const v of ["my-store", "My-Store.myshopify.com", " https://my-store.myshopify.com/admin?x=1 "]) expect(normalizeShop(v)).toBe("my-store.myshopify.com")
  })
  it("refuses anything that could send the token somewhere else", () => {
    for (const v of ["", "evil.com", "my-store.myshopify.com.evil.com", "my-store.example.com", "a b.myshopify.com", "-x.myshopify.com", "https://evil.com/my-store.myshopify.com", 5, null, "x".repeat(200)]) {
      expect(normalizeShop(v as never), String(v)).toBeNull()
    }
  })
})

describe("the state that goes to Shopify and comes back", () => {
  const secret = "client-secret"
  it("carries the page and the store, and nothing else is trusted", () => {
    const s = makeState(secret, "site-1", "a.myshopify.com", 1000)
    expect(readState(secret, s, 2000)).toEqual({ site: "site-1", shop: "a.myshopify.com" })
  })
  it("is refused when it is altered, signed with another secret, expired, or not a state", () => {
    const s = makeState(secret, "site-1", "a.myshopify.com", 1000)
    const [body, mac] = s.split(".")
    const forged = Buffer.from(JSON.stringify({ s: "site-2", h: "a.myshopify.com", e: 9e15, n: "x" })).toString("base64url")
    expect(readState(secret, `${forged}.${mac}`, 2000)).toBeNull()
    expect(readState("other", s, 2000)).toBeNull()
    expect(readState(secret, s, 1000 + 11 * 60_000)).toBeNull()
    for (const v of [undefined, null, "", "a", "a.b", `${body}.${mac}.x`, 5]) expect(readState(secret, v, 2000)).toBeNull()
  })
  it("differs every time", () => {
    expect(makeState(secret, "s", "a.myshopify.com", 1)).not.toBe(makeState(secret, "s", "a.myshopify.com", 1))
  })
})

describe("the address Shopify is sent to", () => {
  it("asks for the theme permissions and names where to come back", () => {
    const u = new URL(authorizeUrl({ shop: "a.myshopify.com", clientId: "id", redirectUri: "https://airtime.example/api/shopify", state: "S" }))
    expect(u.origin + u.pathname).toBe("https://a.myshopify.com/admin/oauth/authorize")
    expect(u.searchParams.get("scope")).toBe("read_themes,write_themes")
    expect(u.searchParams.get("redirect_uri")).toBe("https://airtime.example/api/shopify")
    expect(u.searchParams.get("state")).toBe("S")
    expect(u.searchParams.get("client_id")).toBe("id")
  })
})

describe("the callback's signature", () => {
  const secret = "shhh"
  const sign = (q: Record<string, string>) => createHmac("sha256", secret).update(Object.keys(q).sort().map((k) => `${k}=${q[k]}`).join("&")).digest("hex")
  const q = { code: "c", shop: "a.myshopify.com", state: "S", timestamp: "1700000000" }
  it("is valid when Shopify signed it, whatever order the parameters come in", () => {
    expect(callbackHmacValid({ ...q, hmac: sign(q) }, secret)).toBe(true)
    expect(callbackHmacValid({ timestamp: q.timestamp, state: q.state, shop: q.shop, code: q.code, hmac: sign(q) }, secret)).toBe(true)
  })
  it("is refused when anything changed, or the signature is missing or malformed", () => {
    const h = sign(q)
    expect(callbackHmacValid({ ...q, code: "other", hmac: h }, secret)).toBe(false)
    expect(callbackHmacValid({ ...q, shop: "b.myshopify.com", hmac: h }, secret)).toBe(false)
    expect(callbackHmacValid({ ...q, hmac: h }, "other")).toBe(false)
    expect(callbackHmacValid(q, secret)).toBe(false)
    expect(callbackHmacValid({ ...q, hmac: "zz" }, secret)).toBe(false)
  })
})

describe("trading the code for a token", () => {
  const reply = (body: unknown, ok = true, status = 200): FetchJson => async () => ({ ok, status, json: async () => body })
  const a = { shop: "a.myshopify.com", clientId: "id", clientSecret: "sec", code: "c" }
  it("sends the code and the app's credentials to the store's own address", async () => {
    let seen: { url: string; body: string } | undefined
    const f: FetchJson = async (url, init) => ((seen = { url, body: init.body }), { ok: true, status: 200, json: async () => ({ access_token: "tok", scope: "read_themes,write_themes" }) })
    expect(await exchangeCode({ ...a, fetch: f })).toEqual({ token: "tok", scopes: ["read_themes", "write_themes"] })
    expect(seen!.url).toBe("https://a.myshopify.com/admin/oauth/access_token")
    expect(JSON.parse(seen!.body)).toEqual({ client_id: "id", client_secret: "sec", code: "c" })
  })
  it("accepts write_themes alone, which includes reading", async () => {
    expect((await exchangeCode({ ...a, fetch: reply({ access_token: "t", scope: "write_themes" }) })).scopes).toEqual(["write_themes"])
  })
  it("refuses a token without the theme permission, with no token in the error", async () => {
    const err = await exchangeCode({ ...a, fetch: reply({ access_token: "SECRET-TOKEN", scope: "read_products" }) }).catch((e) => e)
    expect(err).toBeInstanceOf(ShopifyAuthError)
    expect(err.code).toBe("missing_scope")
    expect(err.message).not.toContain("SECRET-TOKEN")
  })
  it("says so when Shopify refuses, answers with nothing usable, or cannot be reached", async () => {
    expect((await exchangeCode({ ...a, fetch: reply({}, false, 400) }).catch((e) => e)).code).toBe("exchange_failed")
    expect((await exchangeCode({ ...a, fetch: reply({ scope: "write_themes" }) }).catch((e) => e)).code).toBe("exchange_failed")
    const down: FetchJson = async () => { throw new TypeError("fetch failed") }
    expect((await exchangeCode({ ...a, fetch: down }).catch((e) => e)).code).toBe("exchange_failed")
  })
})

describe("keeping the token", () => {
  const key = randomBytes(32).toString("base64")
  it("is stored encrypted and read back the same, with a fresh IV each time", () => {
    const sealed = encryptToken(key, "shpat_abc123")
    expect(sealed).not.toContain("shpat")
    expect(decryptToken(key, sealed)).toBe("shpat_abc123")
    expect(encryptToken(key, "shpat_abc123")).not.toBe(sealed)
  })
  it("cannot be read with another key or after being changed", () => {
    const sealed = encryptToken(key, "tok")
    expect(() => decryptToken(randomBytes(32).toString("base64"), sealed)).toThrow()
    const parts = sealed.split(".")
    parts[3] = Buffer.from("tampered").toString("base64url")
    expect(() => decryptToken(key, parts.join("."))).toThrow()
    expect(() => decryptToken(key, "nonsense")).toThrow()
  })
  it("needs a 32-byte key", () => {
    expect(() => encryptToken("short", "t")).toThrow()
    const hex = randomBytes(32).toString("hex")
    expect(decryptToken(hex, encryptToken(hex, "t"))).toBe("t")
  })
})
