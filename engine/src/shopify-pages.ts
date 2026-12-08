/**
 * About and Contact pages made in the store through the Admin API (needs the write_content scope; the owner approves it once).
 * Airtime only drafts from facts found on the site and the owner's own contact details. The owner reads and edits the words,
 * and nothing is published that has fewer than the 500 characters the check wants: no padding is added for them.
 * What was there before is remembered so Undo can put it back.
 */
import { adminQuery, AdminError } from "./shopify-admin"
import type { Admin } from "./shopify-themes"
import { NAMESPACE } from "./shopify-embed"
import type { Contact } from "./contact"

export const PAGE_KINDS = ["about", "contact"] as const
export type PageKind = (typeof PAGE_KINDS)[number]
export const MIN_CHARS = 500
export const PAGES_KEY = "pages"
const TITLES: Record<PageKind, string> = { about: "About us", contact: "Contact us" }

export interface PageNow { id: string; handle: string; title: string; body: string; published: boolean }
interface Before { title: string; body: string; published: boolean }
export type Memory = Partial<Record<PageKind, { id: string; before: Before | null }>>

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;")
export const plainLength = (text: string) => text.replace(/\s+/g, " ").trim().length

/** The owner's text as safe HTML: paragraphs only, nothing typed is ever read as markup. */
export function bodyHtml(text: string): string {
  return text.replace(/\r/g, "").split(/\n{2,}/).map((p) => p.trim()).filter(Boolean).map((p) => `<p>${esc(p).replace(/\n/g, "<br>")}</p>`).join("\n")
}

export const textOf = (html: string) => html.replace(/<br\s*\/?>/gi, "\n").replace(/<\/p>\s*/gi, "\n\n").replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&").trim()

/** Starting text for the owner to edit. Only found facts and the owner's own details go in; nothing is invented. */
export function draftPages(a: { name: string; description?: string; contact?: Contact | null }): Record<PageKind, string> {
  const about = [`About ${a.name}`, a.description ?? ""].filter(Boolean).join("\n\n")
  const c = a.contact
  const lines: string[] = []
  if (c?.phone) lines.push(`Phone: ${c.phone}`)
  if (c?.email) lines.push(`Email: ${c.email}`)
  const addr = c ? [c.street, c.locality, c.region, c.postcode, c.country].filter(Boolean).join(", ") : ""
  if (addr) lines.push(`Address: ${addr}`)
  const contact = lines.length ? [`Contact ${a.name}`, lines.join("\n")].join("\n\n") : ""
  return { about, contact }
}

interface Meta { currentAppInstallation: { id: string; metafield?: { value: string } | null } }
const memoryQuery = `query($ns: String!, $k: String!) { currentAppInstallation { id metafield(namespace: $ns, key: $k) { value } } }`

export async function readMemory(c: Admin): Promise<{ appId: string; memory: Memory }> {
  const r = await adminQuery<Meta>({ ...c, query: memoryQuery, variables: { ns: NAMESPACE, k: PAGES_KEY } })
  let memory: Memory = {}
  try {
    memory = r.currentAppInstallation.metafield?.value ? (JSON.parse(r.currentAppInstallation.metafield.value) as Memory) : {}
  } catch {
    memory = {}
  }
  return { appId: r.currentAppInstallation.id, memory }
}

async function writeMemory(c: Admin, appId: string, memory: Memory) {
  if (!Object.keys(memory).length) {
    await adminQuery({ ...c, query: `mutation($m: [MetafieldIdentifierInput!]!) { metafieldsDelete(metafields: $m) { userErrors { message } } }`, variables: { m: [{ ownerId: appId, namespace: NAMESPACE, key: PAGES_KEY }] } })
    return
  }
  const r = await adminQuery<{ metafieldsSet: { userErrors: { message: string }[] } }>({
    ...c,
    query: `mutation($m: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $m) { userErrors { message } } }`,
    variables: { m: [{ ownerId: appId, namespace: NAMESPACE, key: PAGES_KEY, type: "json", value: JSON.stringify(memory) }] },
  })
  if (r.metafieldsSet.userErrors[0]) throw new AdminError("refused", `Shopify did not save the undo note: ${r.metafieldsSet.userErrors[0].message.slice(0, 160)}`)
}

export async function readPages(c: Admin): Promise<Record<PageKind, PageNow | null>> {
  const r = await adminQuery<{ pages: { nodes: { id: string; handle: string; title: string; body: string; isPublished: boolean }[] } }>({
    ...c, query: "query { pages(first: 100) { nodes { id handle title body isPublished } } }",
  })
  const by = (h: string) => r.pages.nodes.find((p) => p.handle === h)
  const pick = (h: PageKind): PageNow | null => {
    const p = by(h)
    return p ? { id: p.id, handle: p.handle, title: p.title, body: p.body, published: p.isPublished } : null
  }
  return { about: pick("about"), contact: pick("contact") }
}

async function mutate(c: Admin, query: string, variables: Record<string, unknown>, key: string) {
  const r = await adminQuery<Record<string, { page?: { id: string }; userErrors: { message: string }[] }>>({ ...c, query, variables })
  const bad = r[key]?.userErrors[0]
  if (bad) throw new AdminError("refused", `Shopify did not accept the page: ${bad.message.slice(0, 160)}`)
  return r[key]?.page?.id
}

export class PageError extends Error {
  constructor(readonly code: "too_short", message: string) {
    super(message)
  }
}

/** Publishes each page whose text has at least 500 characters; refuses a text that is shorter rather than padding it. */
export async function publishPages(c: Admin, texts: Partial<Record<PageKind, string>>): Promise<{ done: PageKind[]; verified: boolean }> {
  const wanted = PAGE_KINDS.filter((k) => (texts[k] ?? "").trim() !== "")
  for (const k of wanted) {
    const n = plainLength(texts[k] as string)
    if (n < MIN_CHARS) throw new PageError("too_short", `The ${k} page has ${n} characters; it needs at least ${MIN_CHARS}.`)
  }
  const now = await readPages(c)
  const { appId, memory } = await readMemory(c)
  for (const k of wanted) {
    const existing = now[k]
    const body = bodyHtml(texts[k] as string)
    if (existing) {
      // keep the very first original, even if the owner republishes several times
      const before = memory[k]?.before ?? { title: existing.title, body: existing.body, published: existing.published }
      await mutate(c, `mutation($id: ID!, $p: PageUpdateInput!) { pageUpdate(id: $id, page: $p) { page { id } userErrors { message } } }`, { id: existing.id, p: { title: existing.title, body, isPublished: true } }, "pageUpdate")
      memory[k] = { id: existing.id, before: memory[k] ? memory[k]!.before : before }
    } else {
      const id = await mutate(c, `mutation($p: PageCreateInput!) { pageCreate(page: $p) { page { id } userErrors { message } } }`, { p: { title: TITLES[k], handle: k, body, isPublished: true } }, "pageCreate")
      memory[k] = { id: id ?? "", before: null }
    }
  }
  await writeMemory(c, appId, memory)
  const back = await readPages(c)
  return { done: [...wanted], verified: wanted.every((k) => back[k]?.published === true && plainLength(textOf(back[k]!.body)) >= MIN_CHARS) }
}

/** Deletes the pages Airtime created and puts back the ones it changed. */
export async function undoPages(c: Admin): Promise<{ restored: PageKind[] }> {
  const { appId, memory } = await readMemory(c)
  const restored: PageKind[] = []
  for (const k of PAGE_KINDS) {
    const m = memory[k]
    if (!m) continue
    if (m.before === null) await mutate(c, `mutation($id: ID!) { pageDelete(id: $id) { deletedPageId userErrors { message } } }`, { id: m.id }, "pageDelete")
    else await mutate(c, `mutation($id: ID!, $p: PageUpdateInput!) { pageUpdate(id: $id, page: $p) { page { id } userErrors { message } } }`, { id: m.id, p: { title: m.before.title, body: m.before.body, isPublished: m.before.published } }, "pageUpdate")
    delete memory[k]
    restored.push(k)
  }
  await writeMemory(c, appId, memory)
  return { restored }
}
