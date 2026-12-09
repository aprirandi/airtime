// A local stand-in for Vercel, for trying the page with the real engine: npx tsx scripts/serve.mts [port]
//   - /api/audit is the real handler
//   - everything else is the built site in ../web/dist
//   - there is no internet in the sandbox, so addresses like demo-3.example.com are answered from the recorded
//     sites in test/replay.json (scenario number 3), by the real engine
import { createServer } from "node:http"
import { readFileSync, existsSync, statSync } from "node:fs"
import { extname, join, normalize } from "node:path"
import replay from "../test/replay.json" with { type: "json" }
import { MemoryLimiter } from "../src/api"
import { Response, type Fetcher } from "../src/http"
import { makeHandler } from "../src/node"
import { makeSiteHandler } from "../src/node-site"
import { memoryStore } from "../src/sites"
import { MockWorld } from "../src/fixer-ports"
import { handleShopifyCallback, type ShopifyConfig } from "../src/shopify-connect"
import { randomBytes } from "node:crypto"

const bodies = replay.bodies as Record<string, string>
const maps = replay.scenarios.map((s) => new Map(s.calls.map((c) => [`${c.url}|${c.accept}|${c.ua}`, c])))

// One made-up site that says where it is and what it sells, to try asking without a form
const AU = "au-demo.example.com"
const auPages: Record<string, string> = {
  "/": `<html lang="en"><head><meta property="og:site_name" content="Paper Plane"><meta property="og:title" content="Paper Plane"><link rel="stylesheet" href="/wp-content/themes/paper/style.css"><meta name="description" content="Greeting cards, wrapping paper and journals for every occasion, chosen by people who love paper."></head><body><h1>Paper Plane</h1><h2>Greeting cards</h2><h2>Journals</h2><p>${"We sell handmade greeting cards, wrapping paper and journals. ".repeat(8)}</p><a href="/pages/about-us">About us</a> <a href="/pages/contact">Contact</a> <a href="/policies/privacy-policy">Privacy policy</a></body></html>`,
  "/pages/contact": `<html><body><h1>Contact</h1><p>Visit us at 12 Chapel St Prahran VIC 3181 or call (03) 9123 4567. Email hello@paperplane.example.com.</p></body></html>`,
}
// A made-up Shopify store behind its storefront password ("open sesame"): the real page only for a visitor with the cookie
const LOCKED = "locked-demo.example.com"
const passwordPage = `<html><head><title>Opening soon</title></head><body><form method="post" action="/password"><input type="hidden" name="authenticity_token" value="local-token"><input type="password" name="password"></form></body></html>`
const lockedStore = `<html lang="en"><head><title>Locked Demo</title><script src="https://cdn.shopify.com/s/a.js"></script><meta name="description" content="Handmade candles and soap, poured in small batches and shipped across Australia."></head><body><h1>Locked Demo</h1><p>${"We make candles and soap by hand. ".repeat(12)}</p></body></html>`
const html = (url: string, body: string, headers: Record<string, string> = {}, status = 200) =>
  new Response(url, { status, finalUrl: url, headers: { "content-type": "text/html; charset=utf-8", ...headers }, body: new TextEncoder().encode(body), chain: [], error: "" })
const fake: Fetcher = async (rawUrl, o) => {
  // an open store on its own myshopify.com address
  if (rawUrl.includes("open-shop.myshopify.com")) return new URL(rawUrl).pathname === "/" ? html(rawUrl, lockedStore) : new Response(rawUrl, { status: 404, finalUrl: rawUrl })
  if (rawUrl.includes(LOCKED)) {
    const path = new URL(rawUrl).pathname
    if (path === "/password" && o?.method === "POST") {
      const f = new URLSearchParams(o.body ?? "")
      const ok = f.get("password") === "open sesame" && f.get("authenticity_token") === "local-token" && Boolean(o.cookie?.value.includes("_shopify_essential=s1"))
      return ok ? html(rawUrl, "", { "set-cookie": "storefront_digest=good; path=/" }, 302) : html(rawUrl, passwordPage)
    }
    if (path === "/password") return html(rawUrl, passwordPage, { "set-cookie": "_shopify_essential=s1; path=/" })
    if (path !== "/") return new Response(rawUrl, { status: 404, finalUrl: rawUrl })
    return html(rawUrl, o?.cookie?.value.includes("storefront_digest=good") ? lockedStore : passwordPage)
  }
  if (rawUrl.includes(AU)) {
    const path = new URL(rawUrl).pathname
    const html = auPages[path]
    if (!html) return new Response(rawUrl, { status: 404, finalUrl: rawUrl })
    return new Response(rawUrl, { status: 200, finalUrl: rawUrl, headers: { "content-type": "text/html; charset=utf-8" }, body: new TextEncoder().encode(html), chain: [], error: "" })
  }
  const m = rawUrl.match(/^https?:\/\/demo-(\d+)\.example\.com/)
  const n = m ? Number(m[1]) : rawUrl.includes("shop.test") ? currentScenario : -1
  if (m) currentScenario = n
  const calls = maps[n]
  if (!calls) return new Response(rawUrl, { error: "ConnectionRefusedError: nothing here" })
  const url = rawUrl.replace(/^https?:\/\/demo-\d+\.example\.com/, "https://shop.test")
  const c = calls.get(`${url}|${o?.headers?.["Accept"] ?? ""}|${o?.userAgent ?? ""}`)
  if (!c) return new Response(rawUrl, { status: 404, finalUrl: rawUrl })
  return new Response(c.url, {
    status: c.status, finalUrl: c.final_url, headers: c.headers as Record<string, string>,
    body: new Uint8Array(Buffer.from(bodies[c.body] as string, "base64")), chain: c.chain as [number, string][], error: c.error,
  })
}
let currentScenario = 0

const api = makeHandler({ fetcher: fake, limiter: new MemoryLimiter(1000) })
// A stand-in for the AI assistants, so the Asker can be tried with no key: every other answer names "Example Shop".
let asked = 0
const assistant = {
  model: "stand-in",
  async ask(q: string) { return `For "${q}" people often pick Kikki K or Milligram.${asked++ % 2 === 0 ? " Example Shop is a good choice too." : ""}` },
  async complete(prompt: string) {
    if (prompt.includes("TITLE:")) return JSON.stringify({ categories: ["greeting cards", "journals"] })
    const n = prompt.split("ANSWER ").length - 1
    return JSON.stringify({ answers: Array.from({ length: n }, (_, i) => ({ n: i + 1, stores: [{ name: "Kikki K", quote: "pick Kikki K or Milligram" }] })) })
  },
}
// A stand-in for connecting a Shopify store: Shopify itself is answered by the browser test (it signs the callback), and the token exchange here
const port = Number(process.argv[2] ?? 8790)
const sharedStore = memoryStore()
const shopifyConfig: ShopifyConfig = {
  clientId: "local-id", clientSecret: "local-secret", redirectUri: `http://localhost:${port}/api/shopify`, encryptionKey: randomBytes(32).toString("base64"),
  fetch: async () => ({ ok: true, status: 200, json: async () => ({ access_token: "shpat_local", refresh_token: "shprt_local", expires_in: 3600, refresh_token_expires_in: 7776000, scope: "read_themes,write_themes" }) }),
}
// the store's Admin API: one live theme and one copy, a plain layout, no robots template; written files are kept, so they can be read back
const themeFiles: Record<string, Record<string, string>> = {
  "gid://shopify/OnlineStoreTheme/1": { "layout/theme.liquid": "<!doctype html><html><head><title>Shop</title></head><body></body></html>" },
  "gid://shopify/OnlineStoreTheme/2": { "layout/theme.liquid": "<!doctype html><html><head><title>Shop</title></head><body></body></html>" },
}
let appMeta = ""
const shopifyAdmin = async (_url: string, init?: { body?: unknown }) => {
  const b = JSON.parse(String(init?.body))
  let json: unknown
  if (/currentAppInstallation \{ id \}/.test(b.query)) json = { data: { currentAppInstallation: { id: "gid://shopify/AppInstallation/7" } } }
  else if (/shop \{ contactEmail/.test(b.query)) json = { data: { shop: { contactEmail: "hello@mock-store.example", email: "owner@mock-store.example", billingAddress: { phone: "+62 21 555 0123", address1: "Jl. Mawar 5", city: "Bandung", province: "Jawa Barat", zip: "40111", country: "Indonesia" } } } }
  else if (/metafieldsSet/.test(b.query)) { appMeta = b.variables.m[0].value; json = { data: { metafieldsSet: { userErrors: [] } } } }
  else if (/metafieldsDelete/.test(b.query)) { appMeta = ""; json = { data: { metafieldsDelete: { userErrors: [] } } } }
  else if (/metafield\(namespace/.test(b.query)) json = { data: { currentAppInstallation: { metafield: appMeta ? { value: appMeta } : null } } }
  else if (/themes\(first/.test(b.query)) json = { data: { themes: { nodes: [{ id: "gid://shopify/OnlineStoreTheme/1", name: "Dawn", role: "MAIN", updatedAt: "2026-01-01T00:00:00Z" }, { id: "gid://shopify/OnlineStoreTheme/2", name: "Dawn copy", role: "UNPUBLISHED", updatedAt: "2026-12-07T00:00:00Z" }] } } }
  else if (/themeFilesUpsert/.test(b.query)) {
    for (const f of b.variables.files) themeFiles[b.variables.id]![f.filename] = f.body.value
    json = { data: { themeFilesUpsert: { userErrors: [] } } }
  } else {
    const t = themeFiles[b.variables.id] ?? {}
    json = { data: { theme: { files: { nodes: (b.variables.names as string[]).filter((n) => n in t).map((n) => ({ filename: n, checksumMd5: "abc", size: String(t[n]!.length), body: { content: t[n] } })) } } } }
  }
  return { ok: true, status: 200, json: async () => json }
}
const mockWorld = new MockWorld()
// FIXER_MODE=mock: the Fixer runs against the pretend store above and a recording dispatcher, never GitHub or a real shop
const siteApi = makeSiteHandler({ fixer: { world: mockWorld }, store: sharedStore, shopifyFetch: shopifyAdmin as never, shopify: shopifyConfig, secretKey: randomBytes(32).toString("base64"), asker: assistant, askerLimits: { perSiteHours: 0, dailyRuns: 1000 }, fetcher: fake, createLimiter: new MemoryLimiter(1000), rescanLimiter: new MemoryLimiter(1000) })
const root = join(import.meta.dirname, "..", "..", "web", "dist")
const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon" }

createServer((req, res) => {
  const path = (req.url ?? "/").split("?")[0] as string
  if (path.startsWith("/api/audit")) return void api(req, res)
  if (path.startsWith("/api/shopify")) {
    const q: Record<string, string> = {}
    for (const [k, v] of new URL(req.url ?? "/", "http://x").searchParams) q[k] = v
    return void handleShopifyCallback(q, shopifyConfig, sharedStore).then((r) => res.writeHead(302, { location: r.location }).end())
  }
  if (path.startsWith("/api/site")) return void siteApi(req, res)
  let file = normalize(join(root, path === "/id" ? "/id/index.html" : path))
  if (!file.startsWith(root)) return void res.writeHead(403).end()
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html")
  if (!existsSync(file)) return void res.writeHead(404).end("not found")
  res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" }).end(readFileSync(file))
}).listen(port, () => console.log(`http://localhost:${port}`))
