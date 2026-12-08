/**
 * A client's Shopify store connected to their Airtime page: the connection is kept per page, with the tokens encrypted,
 * and a token that is about to expire is replaced by a refreshed one when it is asked for. Only types are taken from
 * sites.ts, so that file can use this one.
 */
import { authorizeUrl, callbackHmacValid, decryptToken, encryptToken, exchangeCode, makeState, normalizeShop, readState, refreshTokens, ShopifyAuthError, type FetchJson, type TokenSet } from "./shopify-oauth"

export interface ShopifyConfig {
  clientId: string
  clientSecret: string
  /** where Shopify sends the owner back, as registered in the Dev Dashboard */
  redirectUri: string
  /** 32 random bytes, base64 or hex */
  encryptionKey: string
  fetch?: FetchJson
}

export interface ShopifyConnection {
  shop: string
  access_enc: string
  refresh_enc: string
  scopes: string[]
  expires_at: string
  refresh_expires_at: string
  connected_at: string
}

/** The part of the store this file needs. */
export interface ShopifyStore {
  getShopify(siteId: string): Promise<ShopifyConnection | null>
  setShopify(siteId: string, c: ShopifyConnection): Promise<void>
  deleteShopify(siteId: string): Promise<void>
}

export function shopifyFromEnv(env: Record<string, string | undefined> = process.env): ShopifyConfig | null {
  const clientId = env["SHOPIFY_CLIENT_ID"]
  const clientSecret = env["SHOPIFY_CLIENT_SECRET"]
  const encryptionKey = env["TOKEN_ENCRYPTION_KEY"]
  if (!clientId || !clientSecret || !encryptionKey) return null
  return { clientId, clientSecret, encryptionKey, redirectUri: env["SHOPIFY_REDIRECT_URI"] || "https://airtime-ai.vercel.app/api/shopify" }
}

/** What a page may see of its connection: never a token. */
export function publicConnection(c: ShopifyConnection | null): { shop: string; scopes: string[]; connected_at: string } | null {
  return c ? { shop: c.shop, scopes: c.scopes, connected_at: c.connected_at } : null
}

export type StartResult = { ok: true; url: string } | { ok: false; error: "bad_shop"; message: string }

/** The address to send the owner to. The state names this page and this store and is signed with the app's secret. */
export function connectStart(config: ShopifyConfig, siteId: string, shopInput: unknown, now = Date.now()): StartResult {
  const shop = normalizeShop(shopInput)
  if (!shop) return { ok: false, error: "bad_shop", message: "Enter your store's address, like my-store.myshopify.com." }
  return { ok: true, url: authorizeUrl({ shop, clientId: config.clientId, redirectUri: config.redirectUri, state: makeState(config.clientSecret, siteId, shop, now) }) }
}

const sealed = (config: ShopifyConfig, set: TokenSet, shop: string, connectedAt: string): ShopifyConnection => ({
  shop, scopes: set.scopes, expires_at: set.expiresAt, refresh_expires_at: set.refreshExpiresAt, connected_at: connectedAt,
  access_enc: encryptToken(config.encryptionKey, set.token), refresh_enc: encryptToken(config.encryptionKey, set.refreshToken),
})

export type CallbackReason = "denied" | "invalid" | "scope" | "exchange" | "storage"

/**
 * What the owner's browser is sent to after Shopify answers: Airtime's own page, saying whether it worked. Everything in
 * the query is checked before the code is used: the signature, the state, and that the store is the one that was asked for.
 */
export async function handleShopifyCallback(query: Record<string, string>, config: ShopifyConfig, store: ShopifyStore, now = Date.now()): Promise<{ location: string }> {
  const back = (status: "ok" | CallbackReason) => ({ location: `/#/shopify?status=${status}` })
  if (query["error"]) return back("denied")
  if (!callbackHmacValid(query, config.clientSecret)) return back("invalid")
  const state = readState(config.clientSecret, query["state"], now)
  const shop = normalizeShop(query["shop"])
  if (!state || !shop || shop !== state.shop || !query["code"]) return back("invalid")
  let set: TokenSet
  try {
    set = await exchangeCode({ shop, clientId: config.clientId, clientSecret: config.clientSecret, code: query["code"], fetch: config.fetch, now })
  } catch (err) {
    return back(err instanceof ShopifyAuthError && err.code === "missing_scope" ? "scope" : "exchange")
  }
  try {
    await store.setShopify(state.site, sealed(config, set, shop, new Date(now).toISOString()))
  } catch {
    return back("storage")
  }
  return back("ok")
}

/** A usable access token for the page's store, refreshed first when it has two minutes or less left. Null when not connected or the refresh failed. */
export async function accessTokenFor(config: ShopifyConfig, store: ShopifyStore, siteId: string, now = Date.now()): Promise<{ shop: string; token: string } | null> {
  const c = await store.getShopify(siteId)
  if (!c) return null
  if (new Date(c.expires_at).getTime() - now > 2 * 60_000) return { shop: c.shop, token: decryptToken(config.encryptionKey, c.access_enc) }
  if (new Date(c.refresh_expires_at).getTime() <= now) return null
  try {
    const set = await refreshTokens({ shop: c.shop, clientId: config.clientId, clientSecret: config.clientSecret, refreshToken: decryptToken(config.encryptionKey, c.refresh_enc), fetch: config.fetch, now })
    // the old refresh token is spent: the new pair must be saved before it is used
    await store.setShopify(siteId, sealed(config, set, c.shop, c.connected_at))
    return { shop: c.shop, token: set.token }
  } catch {
    return null
  }
}
