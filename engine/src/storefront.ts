/**
 * Reading a Shopify store that is still behind its storefront password (a store being built, a dev store). The owner gives
 * the password; it is posted to the store's own /password form, and the cookie the store answers with is sent on every
 * later request to that same host. Nothing here logs, returns or stores the password.
 */
import type { Fetcher, FetchOptions, Response } from "./http"

/** True for Shopify's password page, the page a visitor gets instead of the store. */
export function isPasswordPage(html: string): boolean {
  return /<form[^>]+action=["']\/password["']/i.test(html) || /name=["']form_type["'][^>]*value=["']storefront_password["']/i.test(html)
}

const COOKIE = /(?:^|[,;\s])(storefront_digest=[^;,\s]+)/i

/** The cookie a store gives to a visitor who knows its password, or "" when the answer carries none. */
export function digestCookie(setCookie: string): string {
  return COOKIE.exec(setCookie)?.[1] ?? ""
}

/** A fetcher that sends the cookie to the store's own host, and to no other. */
export function withStorefrontCookie(fetch: Fetcher, host: string, value: string): Fetcher {
  return (url, options: FetchOptions = {}) => fetch(url, { ...options, cookie: { host, value } })
}

export type LoginResult =
  | { ok: true; cookie: string }
  | { ok: false; reason: "wrong" | "unreachable" | "not_protected" }

/**
 * Logs in with the password. "wrong" means the store did not accept it; "not_protected" means the store has no password
 * page at all (so nothing needs saving); "unreachable" means the store could not be asked.
 */
export async function storefrontLogin(fetch: Fetcher, base: string, password: string): Promise<LoginResult> {
  const host = new URL(base).host
  const first: Response = await fetch(`${base}/`)
  if (first.error || first.status === 0) return { ok: false, reason: "unreachable" }
  if (!isPasswordPage(first.text)) return { ok: false, reason: "not_protected" }
  const form = new URLSearchParams({ form_type: "storefront_password", utf8: "✓", password })
  const posted = await fetch(`${base}/password`, {
    method: "POST", body: form.toString(), noRedirect: true, headers: { "content-type": "application/x-www-form-urlencoded" },
  })
  if (posted.error || posted.status === 0) return { ok: false, reason: "unreachable" }
  const cookie = digestCookie(posted.header("set-cookie"))
  if (!cookie) return { ok: false, reason: "wrong" }
  // the cookie only counts if the store now shows itself instead of the password page
  const check = await withStorefrontCookie(fetch, host, cookie)(`${base}/`)
  if (check.error || isPasswordPage(check.text)) return { ok: false, reason: "wrong" }
  return { ok: true, cookie }
}
