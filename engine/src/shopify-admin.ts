/**
 * A small client for Shopify's Admin GraphQL API, for what the Fixer needs: read the themes of a connected store and the files
 * in them. It sends the access token only to the store's own myshopify.com address, never logs it, and turns every way the call
 * can fail into an error that says what to do, without the token or the store's answer in it.
 */
import { normalizeShop, type FetchJson } from "./shopify-oauth"

export const ADMIN_VERSION = "2026-10"

export type AdminErrorCode = "unauthorized" | "no_permission" | "throttled" | "unreachable" | "refused" | "bad_answer"

export class AdminError extends Error {
  constructor(readonly code: AdminErrorCode, message: string) {
    super(message)
  }
}

const withTimeout: FetchJson = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(15_000) }) as unknown as ReturnType<FetchJson>

/** One GraphQL call as the connected store. `data` is what the store answered; anything else is an AdminError. */
export async function adminQuery<T>(a: { shop: string; token: string; query: string; variables?: Record<string, unknown>; fetch?: FetchJson }): Promise<T> {
  const shop = normalizeShop(a.shop)
  if (!shop || shop !== a.shop) throw new AdminError("refused", "That is not a store address.")
  let res: Awaited<ReturnType<FetchJson>>
  try {
    res = await (a.fetch ?? withTimeout)(`https://${shop}/admin/api/${ADMIN_VERSION}/graphql.json`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", "x-shopify-access-token": a.token },
      body: JSON.stringify({ query: a.query, variables: a.variables ?? {} }),
    })
  } catch {
    throw new AdminError("unreachable", "Could not reach Shopify.")
  }
  if (res.status === 403) throw new AdminError("no_permission", "Shopify did not allow this app to do that (HTTP 403).")
  if (res.status === 401) throw new AdminError("unauthorized", "Shopify no longer accepts the connection. Connect the store again.")
  if (res.status === 429) throw new AdminError("throttled", "Shopify asked us to slow down. Try again in a moment.")
  if (!res.ok) throw new AdminError("unreachable", `Shopify answered HTTP ${res.status}.`)
  const body = (await res.json().catch(() => null)) as { data?: T; errors?: { message?: unknown; extensions?: { code?: unknown } }[] } | null
  if (!body || typeof body !== "object") throw new AdminError("bad_answer", "Shopify gave an answer we could not read.")
  if (body.errors?.length) {
    const codes = body.errors.map((e) => String(e.extensions?.code ?? ""))
    if (codes.includes("THROTTLED")) throw new AdminError("throttled", "Shopify asked us to slow down. Try again in a moment.")
    // the store answered and refused this one request: the connection itself works, the app lacks the right to do it (writing theme files needs an exemption from Shopify)
    if (codes.includes("ACCESS_DENIED")) throw new AdminError("no_permission", `Shopify did not allow this app to do that: ${String(body.errors[0]?.message ?? "no reason").slice(0, 240)}`)
    throw new AdminError("refused", `Shopify refused the request: ${String(body.errors[0]?.message ?? "no reason").slice(0, 160)}`)
  }
  if (!body.data) throw new AdminError("bad_answer", "Shopify gave an answer without data.")
  return body.data
}
