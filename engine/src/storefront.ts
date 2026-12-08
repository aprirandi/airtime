/**
 * Reading a Shopify store that is still behind its storefront password (a store being built, a dev store). The way a browser
 * does it: open the password page, take the hidden fields of its form (Shopify puts a one-time `authenticity_token` there, tied to
 * the session cookie of the same answer) and post them with the password, from the same session. The cookies the store answers
 * with are then sent on every later request to that same host and no other. Nothing here logs, returns or stores the password.
 */
import type { Fetcher, FetchOptions, Response } from "./http"

/** True for Shopify's password page, the page a visitor gets instead of the store. */
export function isPasswordPage(html: string): boolean {
  return /<form[^>]+action=["']\/password["']/i.test(html) || /name=["']form_type["'][^>]*value=["']storefront_password["']/i.test(html)
}

const decodeEntities = (s: string) =>
  s.replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#43;/g, "+").replace(/&#x2B;/gi, "+").replace(/&amp;/g, "&")

/**
 * The password form: where it posts, and the hidden fields it carries (the token and whatever else the theme put there).
 * Null when there is no such form, or when it would post anywhere but the store's own host.
 */
export function parsePasswordForm(html: string, pageUrl: string): { action: string; fields: Record<string, string> } | null {
  const forms = html.match(/<form\b[^>]*>[\s\S]*?<\/form>/gi) ?? []
  for (const form of forms) {
    const open = /<form\b[^>]*>/i.exec(form)![0]
    const action = decodeEntities(/action=["']([^"']*)["']/i.exec(open)?.[1] ?? "")
    let target: URL
    try {
      target = new URL(action, pageUrl)
    } catch {
      continue
    }
    if (!/^\/password\/?$/.test(target.pathname)) continue
    if (target.host !== new URL(pageUrl).host) return null
    const fields: Record<string, string> = {}
    for (const input of form.match(/<input\b[^>]*>/gi) ?? []) {
      if (!/type=["']hidden["']/i.test(input)) continue
      const name = /name=["']([^"']+)["']/i.exec(input)?.[1]
      if (!name) continue
      fields[decodeEntities(name)] = decodeEntities(/value=["']([^"']*)["']/i.exec(input)?.[1] ?? "")
    }
    return { action: target.href, fields }
  }
  return null
}

/** The cookies of a Set-Cookie header, as name and value (the dates inside them have commas, so it is split with care). */
export function cookiePairs(setCookie: string): [string, string][] {
  const out: [string, string][] = []
  for (const part of setCookie.split(/,\s*(?=[^=;,\s]+=)/)) {
    const first = part.split(";")[0] ?? ""
    const eq = first.indexOf("=")
    if (eq > 0) out.push([first.slice(0, eq).trim(), first.slice(eq + 1).trim()])
  }
  return out
}

const header = (jar: Map<string, string>) => [...jar].map(([k, v]) => `${k}=${v}`).join("; ")

/** A fetcher that sends the cookies to the store's own host, and to no other. */
export function withStorefrontCookie(fetch: Fetcher, host: string, value: string): Fetcher {
  return (url, options: FetchOptions = {}) => fetch(url, { ...options, cookie: { host, value } })
}

export type LoginResult =
  | { ok: true; cookie: string }
  /** `detail` says what the store answered, by status, address and cookie names only: no password, no cookie value */
  | { ok: false; reason: "wrong" | "unreachable" | "not_protected"; detail?: string }

const where = (url: string) => {
  try {
    return new URL(url).pathname || "/"
  } catch {
    return "?"
  }
}

/**
 * Logs in with the password. "wrong" means the store did not accept it; "not_protected" means the store has no password
 * page at all (so nothing needs saving); "unreachable" means the store could not be asked.
 */
export async function storefrontLogin(fetch: Fetcher, base: string, password: string): Promise<LoginResult> {
  const host = new URL(base).host
  const page: Response = await fetch(`${base}/password`)
  if (page.error || page.status === 0) return { ok: false, reason: "unreachable" }
  if (!isPasswordPage(page.text)) {
    // an open store sends /password on to its home page; a locked one may show the page at the root
    const root: Response = await fetch(`${base}/`)
    if (root.error || root.status === 0) return { ok: false, reason: "unreachable" }
    if (!isPasswordPage(root.text)) return { ok: false, reason: "not_protected" }
    return post(fetch, host, base, root, password)
  }
  return post(fetch, host, base, page, password)
}

async function post(fetch: Fetcher, host: string, base: string, page: Response, password: string): Promise<LoginResult> {
  const pageUrl = page.finalUrl || page.url
  const form = parsePasswordForm(page.text, pageUrl)
  if (!form) return { ok: false, reason: "unreachable" }
  // the session this form came with: its cookies go back with it
  const jar = new Map<string, string>(cookiePairs(page.header("set-cookie")))
  const body = new URLSearchParams({ ...form.fields, password })
  const posted = await withStorefrontCookie(fetch, host, header(jar))(form.action, {
    method: "POST", body: body.toString(), noRedirect: true,
    headers: { "content-type": "application/x-www-form-urlencoded", origin: new URL(base).origin, referer: pageUrl },
  })
  if (posted.error || posted.status === 0) return { ok: false, reason: "unreachable" }
  // Every cookie the store sends back counts, whatever its name: the proof is that the front door then opens, not what a cookie is called.
  const given = cookiePairs(posted.header("set-cookie"))
  for (const [k, v] of given) jar.set(k, v)
  const cookie = header(jar)
  const check = await withStorefrontCookie(fetch, host, cookie)(`${base}/`)
  const detail = `post ${posted.status}${posted.header("location") ? ` to ${where(posted.header("location"))}` : ""}; cookies set: ${given.map(([k]) => k).join(", ") || "none"}; front door after: ${check.error ? "no answer" : `${check.status} at ${where(check.finalUrl || check.url)}, ${isPasswordPage(check.text) ? "the password page" : "the store"}`}`
  if (check.error || isPasswordPage(check.text)) return { ok: false, reason: "wrong", detail }
  return { ok: true, cookie }
}
