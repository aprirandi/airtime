import { describe, expect, it } from "vitest"
import type { FetchJson } from "../src/shopify-oauth"
import { embedState, activateUrl } from "../src/shopify-embed"
import { NO_TAGS, anyTag, publishTags, readTags, removeTags, wantedTags } from "../src/shopify-tags"

const row = (id: string, result: string, evidence = "") => ({ id, result, evidence })

describe("which tags are missing", () => {
  it("reads the metadata finding", () => {
    const t = wantedTags([row("metadata_complete", "partial", "Missing: canonical URL, og:image."), row("pricing_structured", "pass")])
    expect(t).toEqual({ canonical: true, og_image: true, og_type: false, product_data: false })
  })
  it("leaves lang alone: it lives in the theme file", () => {
    expect(anyTag(wantedTags([row("metadata_complete", "partial", "Missing: lang attribute.")]))).toBe(false)
  })
  it("wants product data when the price is missing, not when there is no product page", () => {
    expect(wantedTags([row("pricing_structured", "fail", "No Product JSON-LD")]).product_data).toBe(true)
    expect(wantedTags([row("pricing_structured", "partial", "no price")]).product_data).toBe(true)
    expect(wantedTags([row("pricing_structured", "na", "No product page")]).product_data).toBe(false)
    expect(wantedTags([row("metadata_complete", "pass")])).toEqual(NO_TAGS)
  })
})

function shop() {
  let value: string | null = null
  const fetch: FetchJson = async (_u, init) => {
    const b = JSON.parse(String(init?.body))
    let json: unknown
    if (/currentAppInstallation \{ id \}/.test(b.query)) json = { data: { currentAppInstallation: { id: "gid://shopify/AppInstallation/7" } } }
    else if (/metafieldsSet/.test(b.query)) { value = b.variables.m[0].value; expect(b.variables.m[0].key).toBe("page_tags"); json = { data: { metafieldsSet: { userErrors: [] } } } }
    else if (/metafieldsDelete/.test(b.query)) { value = null; json = { data: { metafieldsDelete: { userErrors: [] } } } }
    else json = { data: { currentAppInstallation: { metafield: value === null ? null : { value } } } }
    return { ok: true, status: 200, json: async () => json }
  }
  return { fetch, get: () => value }
}

describe("saving the flags", () => {
  const c = (s: ReturnType<typeof shop>) => ({ shop: "a.myshopify.com", token: "t", fetch: s.fetch })
  it("saves, reads back, adds to what is on, and removes", async () => {
    const s = shop()
    expect(await readTags(c(s))).toBeNull()
    const a = await publishTags(c(s), { ...NO_TAGS, canonical: true })
    expect(a.verified).toBe(true)
    const b = await publishTags(c(s), { ...NO_TAGS, og_type: true })
    expect(b.tags).toEqual({ canonical: true, og_image: false, og_type: true, product_data: false })
    expect(b.verified).toBe(true)
    expect((await removeTags(c(s))).removed).toBe(true)
    expect(s.get()).toBeNull()
  })
})

describe("the second embed", () => {
  it("is found by its own handle", () => {
    const type = "shopify://apps/airtime/blocks/airtime-page-tags/x"
    const text = JSON.stringify({ current: { blocks: { a: { type } } } })
    expect(embedState(text, "airtime-page-tags")).toBe("active")
    expect(embedState(text)).toBe("absent")
    expect(activateUrl("a.myshopify.com", "cid", "airtime-page-tags")).toContain("cid/airtime-page-tags")
  })
})
