/**
 * Connecting a Shopify store to Airtime with Shopify's authorization code grant: the owner types the store's address,
 * is sent to Shopify to approve, and Shopify sends them back with a code that is traded for an access token.
 * Everything here is a plain function so it can be tested without Shopify. Nothing here logs a secret or a token.
 */
import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from "node:crypto"

/** What the Fixer needs on a store: to read themes and to write theme files. */
export const SCOPES = ["read_themes", "write_themes"] as const
/** Asked for too, but a store that does not grant them still connects: they are only for creating About and Contact pages. */
export const OPTIONAL_SCOPES = ["read_content", "write_content"] as const

const SHOP = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/

/** "my-store", "My-Store.myshopify.com" or "https://my-store.myshopify.com/admin" become "my-store.myshopify.com"; anything else is null. */
export function normalizeShop(input: unknown): string | null {
  if (typeof input !== "string") return null
  let s = input.trim().toLowerCase()
  if (!s || s.length > 100) return null
  s = s.replace(/^https?:\/\//, "").replace(/[/?#].*$/, "")
  if (!s.includes(".")) s = `${s}.myshopify.com`
  return SHOP.test(s) ? s : null
}

const b64url = (b: Buffer) => b.toString("base64url")
const sign = (secret: string, text: string) => createHmac("sha256", secret).update(text).digest()
const same = (a: Buffer, b: Buffer) => a.length === b.length && timingSafeEqual(a, b)

/**
 * The `state` that goes to Shopify and comes back: it names the Airtime page and the store, expires, and is signed, so the
 * callback can be trusted without keeping anything on the server. A callback that does not carry a valid one is refused.
 */
export function makeState(secret: string, site: string, shop: string, now = Date.now(), ttlMs = 10 * 60_000): string {
  const body = b64url(Buffer.from(JSON.stringify({ s: site, h: shop, e: now + ttlMs, n: randomBytes(8).toString("hex") })))
  return `${body}.${b64url(sign(secret, body))}`
}

export function readState(secret: string, state: unknown, now = Date.now()): { site: string; shop: string } | null {
  if (typeof state !== "string") return null
  const [body, mac, extra] = state.split(".")
  if (!body || !mac || extra !== undefined) return null
  if (!same(sign(secret, body), Buffer.from(mac, "base64url"))) return null
  try {
    const v = JSON.parse(Buffer.from(body, "base64url").toString()) as { s?: unknown; h?: unknown; e?: unknown }
    if (typeof v.s !== "string" || typeof v.h !== "string" || typeof v.e !== "number" || v.e < now) return null
    return { site: v.s, shop: v.h }
  } catch {
    return null
  }
}

export function authorizeUrl(a: { shop: string; clientId: string; redirectUri: string; state: string; scopes?: readonly string[] }): string {
  const q = new URLSearchParams({ client_id: a.clientId, scope: (a.scopes ?? [...SCOPES, ...OPTIONAL_SCOPES]).join(","), redirect_uri: a.redirectUri, state: a.state })
  return `https://${a.shop}/admin/oauth/authorize?${q}`
}

/** Shopify signs the callback's query string with the app's client secret: every parameter but `hmac`, sorted, joined with &. */
export function callbackHmacValid(query: Record<string, string>, clientSecret: string): boolean {
  const given = query["hmac"]
  if (!given || !/^[0-9a-f]{64}$/i.test(given)) return false
  const message = Object.keys(query)
    .filter((k) => k !== "hmac")
    .sort()
    .map((k) => `${k}=${query[k]}`)
    .join("&")
  return same(createHmac("sha256", clientSecret).update(message).digest(), Buffer.from(given, "hex"))
}

export type FetchJson = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>

export class ShopifyAuthError extends Error {
  constructor(readonly code: "bad_callback" | "exchange_failed" | "missing_scope", message: string) {
    super(message)
  }
}

export interface TokenSet {
  token: string
  /** present for an expiring token, which every app made after 1 December 2026 must use */
  refreshToken: string
  /** when each stops working, as ISO times */
  expiresAt: string
  refreshExpiresAt: string
  scopes: string[]
}

type TokenAnswer = { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown; refresh_token_expires_in?: unknown; scope?: unknown }

async function tokenRequest(shop: string, fields: Record<string, string>, doFetch: FetchJson, now: number): Promise<TokenSet> {
  let res: Awaited<ReturnType<FetchJson>>
  try {
    res = await doFetch(`https://${shop}/admin/oauth/access_token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams(fields).toString(),
    })
  } catch {
    throw new ShopifyAuthError("exchange_failed", "Could not reach Shopify.")
  }
  if (!res.ok) throw new ShopifyAuthError("exchange_failed", `Shopify answered HTTP ${res.status}.`)
  const b = (await res.json().catch(() => null)) as TokenAnswer | null
  const text = (v: unknown) => (typeof v === "string" && v ? v : "")
  const secs = (v: unknown) => (typeof v === "number" && v > 0 ? v : 0)
  if (!b || !text(b.access_token)) throw new ShopifyAuthError("exchange_failed", "Shopify gave no access token.")
  if (!text(b.refresh_token) || !secs(b.expires_in)) throw new ShopifyAuthError("exchange_failed", "Shopify gave a token that does not expire, or no refresh token.")
  const scopes = typeof b.scope === "string" ? b.scope.split(",").map((x) => x.trim()).filter(Boolean) : []
  return {
    token: text(b.access_token), refreshToken: text(b.refresh_token), scopes,
    expiresAt: new Date(now + secs(b.expires_in) * 1000).toISOString(),
    refreshExpiresAt: new Date(now + (secs(b.refresh_token_expires_in) || 90 * 86400) * 1000).toISOString(),
  }
}

function checkScopes(scopes: string[]) {
  // write_themes includes reading themes
  const granted = (need: string) => scopes.includes(need) || (need === "read_themes" && scopes.includes("write_themes"))
  const missing = SCOPES.filter((s) => !granted(s))
  if (missing.length) throw new ShopifyAuthError("missing_scope", `Shopify did not grant: ${missing.join(", ")}.`)
}

/** Trades the code for an expiring offline token and its refresh token, and refuses a grant without what the Fixer needs. */
export async function exchangeCode(a: { shop: string; clientId: string; clientSecret: string; code: string; fetch?: FetchJson; now?: number }): Promise<TokenSet> {
  const set = await tokenRequest(a.shop, { client_id: a.clientId, client_secret: a.clientSecret, code: a.code, expiring: "1" }, a.fetch ?? (fetch as unknown as FetchJson), a.now ?? Date.now())
  checkScopes(set.scopes)
  return set
}

/** A refresh token works once: Shopify answers with a new pair, and the new one must be stored in place of the old. */
export async function refreshTokens(a: { shop: string; clientId: string; clientSecret: string; refreshToken: string; fetch?: FetchJson; now?: number }): Promise<TokenSet> {
  const set = await tokenRequest(a.shop, { client_id: a.clientId, client_secret: a.clientSecret, grant_type: "refresh_token", refresh_token: a.refreshToken }, a.fetch ?? (fetch as unknown as FetchJson), a.now ?? Date.now())
  checkScopes(set.scopes)
  return set
}

/** The token is kept encrypted (AES-256-GCM, a fresh random IV each time); `key` is 32 random bytes, base64 or hex. */
function keyOf(key: string): Buffer {
  const k = /^[0-9a-f]{64}$/i.test(key) ? Buffer.from(key, "hex") : Buffer.from(key, "base64")
  if (k.length !== 32) throw new Error("The encryption key must be 32 bytes.")
  return k
}

export function encryptToken(key: string, token: string): string {
  const iv = randomBytes(12)
  const c = createCipheriv("aes-256-gcm", keyOf(key), iv)
  const data = Buffer.concat([c.update(token, "utf8"), c.final()])
  return ["v1", b64url(iv), b64url(c.getAuthTag()), b64url(data)].join(".")
}

export function decryptToken(key: string, sealed: string): string {
  const [v, iv, tag, data, extra] = sealed.split(".")
  if (v !== "v1" || !iv || !tag || !data || extra !== undefined) throw new Error("Not an encrypted token.")
  const d = createDecipheriv("aes-256-gcm", keyOf(key), Buffer.from(iv, "base64url"))
  d.setAuthTag(Buffer.from(tag, "base64url"))
  return Buffer.concat([d.update(Buffer.from(data, "base64url")), d.final()]).toString("utf8")
}
