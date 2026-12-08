import { describe, expect, it } from "vitest"
import type { FetchJson } from "../src/shopify-oauth"
import { probeWrite } from "../src/shopify-probe"

function shop(mode: "ok" | "denied" | "errors") {
  let file: string | null = null
  const fetch: FetchJson = async (_u, init) => {
    const b = JSON.parse(String(init?.body))
    const q: string = b.query
    if (/themeFilesUpsert/.test(q)) {
      if (mode === "denied") return { ok: true, status: 200, json: async () => ({ errors: [{ message: "Access denied for themeFilesUpsert field.", extensions: { code: "ACCESS_DENIED" } }] }) }
      if (mode === "errors") return { ok: true, status: 200, json: async () => ({ data: { themeFilesUpsert: { userErrors: [{ message: "nope" }] } } }) }
      file = b.variables.files[0].body.value
      return { ok: true, status: 200, json: async () => ({ data: { themeFilesUpsert: { userErrors: [] } } }) }
    }
    if (/themeFilesDelete/.test(q)) { file = null; return { ok: true, status: 200, json: async () => ({ data: { themeFilesDelete: { userErrors: [] } } }) } }
    return { ok: true, status: 200, json: async () => ({ data: { theme: { files: { nodes: file === null ? [] : [{ filename: "snippets/airtime-probe.liquid", checksumMd5: "m", size: "1", body: { content: file } }] } } } }) }
  }
  return { c: { shop: "a.myshopify.com", token: "t", fetch }, get: () => file }
}

describe("the theme write test", () => {
  it("writes, reads back and deletes", async () => {
    const s = shop("ok")
    expect(await probeWrite(s.c, "gid://shopify/OnlineStoreTheme/2")).toEqual({ allowed: true, step: "done" })
    expect(s.get()).toBeNull()
  })
  it("passes on Shopify's own words when access is denied", async () => {
    const r = await probeWrite(shop("denied").c, "gid://shopify/OnlineStoreTheme/2")
    expect(r).toMatchObject({ allowed: false, step: "write", code: "no_permission" })
    expect(r.message).toContain("Access denied")
  })
  it("reports a refused file", async () => {
    expect(await probeWrite(shop("errors").c, "gid://shopify/OnlineStoreTheme/2")).toMatchObject({ allowed: false, step: "write", message: "nope" })
  })
})
