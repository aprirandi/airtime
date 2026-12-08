import { describe, expect, it } from "vitest"
import type { FetchJson } from "../src/shopify-oauth"
import { PageError, bodyHtml, draftPages, plainLength, publishPages, readPages, textOf, undoPages } from "../src/shopify-pages"

const long = (w: string) => `${w} `.repeat(120).trim()

describe("page text", () => {
  it("turns the owner's words into safe paragraphs", () => {
    expect(bodyHtml("a <b>x</b>\n\nsecond & third")).toBe("<p>a &lt;b&gt;x&lt;/b&gt;</p>\n<p>second &amp; third</p>")
    expect(textOf(bodyHtml("one < two\n\nthree"))).toBe("one < two\n\nthree")
  })
  it("drafts only from found facts", () => {
    const d = draftPages({ name: "Shop", description: "We sell shirts.", contact: { phone: "123456", email: "a@b.co", street: "1 St", locality: "Town", region: "", postcode: "", country: "ID" } as never })
    expect(d.about).toContain("We sell shirts.")
    expect(d.contact).toContain("Phone: 123456")
    expect(draftPages({ name: "Shop" }).contact).toBe("")
  })
})

function shop(existing: { about?: { title: string; body: string; isPublished: boolean } } = {}) {
  const pages = new Map<string, { id: string; handle: string; title: string; body: string; isPublished: boolean }>()
  if (existing.about) pages.set("about", { id: "gid://p/1", handle: "about", ...existing.about })
  let memory: string | null = null
  let n = 10
  const fetch: FetchJson = async (_u, init) => {
    const b = JSON.parse(String(init?.body))
    const q: string = b.query
    let json: unknown
    if (/pageCreate/.test(q)) { const id = `gid://p/${n++}`; pages.set(b.variables.p.handle, { id, handle: b.variables.p.handle, title: b.variables.p.title, body: b.variables.p.body, isPublished: b.variables.p.isPublished }); json = { data: { pageCreate: { page: { id }, userErrors: [] } } } }
    else if (/pageUpdate/.test(q)) { const p = [...pages.values()].find((x) => x.id === b.variables.id)!; Object.assign(p, b.variables.p); json = { data: { pageUpdate: { page: { id: p.id }, userErrors: [] } } } }
    else if (/pageDelete/.test(q)) { for (const [k, v] of pages) if (v.id === b.variables.id) pages.delete(k); json = { data: { pageDelete: { userErrors: [] } } } }
    else if (/pages\(first/.test(q)) json = { data: { pages: { nodes: [...pages.values()] } } }
    else if (/metafieldsSet/.test(q)) { memory = b.variables.m[0].value; json = { data: { metafieldsSet: { userErrors: [] } } } }
    else if (/metafieldsDelete/.test(q)) { memory = null; json = { data: { metafieldsDelete: { userErrors: [] } } } }
    else json = { data: { currentAppInstallation: { id: "gid://app/1", metafield: memory ? { value: memory } : null } } }
    return { ok: true, status: 200, json: async () => json }
  }
  return { c: { shop: "a.myshopify.com", token: "t", fetch }, pages }
}

describe("publishing pages", () => {
  it("refuses a text under 500 characters and writes nothing", async () => {
    const s = shop()
    await expect(publishPages(s.c, { about: "too short" })).rejects.toBeInstanceOf(PageError)
    expect(s.pages.size).toBe(0)
  })
  it("creates the page, reads it back, and undo deletes it", async () => {
    const s = shop()
    const text = long("We make paper goods in Melbourne.")
    expect(plainLength(text)).toBeGreaterThanOrEqual(500)
    const r = await publishPages(s.c, { about: text, contact: "" })
    expect(r).toEqual({ done: ["about"], verified: true })
    expect(s.pages.get("about")?.isPublished).toBe(true)
    expect((await undoPages(s.c)).restored).toEqual(["about"])
    expect(s.pages.size).toBe(0)
  })
  it("replaces an existing page and undo puts the old one back, even after republishing", async () => {
    const s = shop({ about: { title: "Old", body: "<p>old text</p>", isPublished: false } })
    await publishPages(s.c, { about: long("First version of the story.") })
    await publishPages(s.c, { about: long("Second version of the story.") })
    expect(s.pages.get("about")?.isPublished).toBe(true)
    await undoPages(s.c)
    expect(s.pages.get("about")).toMatchObject({ title: "Old", body: "<p>old text</p>", isPublished: false })
    expect((await readPages(s.c)).about?.published).toBe(false)
  })
})
