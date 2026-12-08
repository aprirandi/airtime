/**
 * Page tags and product prices without writing to the theme. Airtime saves a few on/off flags in this app's own metafield;
 * a second theme app extension block ("Page details") prints only the tags the store is missing. Nothing is chosen for the
 * owner except which standard tags are absent, and the flags can be removed again.
 */
import { adminQuery, AdminError } from "./shopify-admin"
import type { Admin } from "./shopify-themes"
import { NAMESPACE } from "./shopify-embed"

export const TAGS_KEY = "page_tags"
export const TAGS_HANDLE = "airtime-page-tags"

export interface Tags { canonical: boolean; og_image: boolean; og_type: boolean; product_data: boolean }
export const NO_TAGS: Tags = { canonical: false, og_image: false, og_type: false, product_data: false }
export const TAG_NAMES = Object.keys(NO_TAGS) as (keyof Tags)[]

interface Row { id: string; result?: string; evidence?: string }

/** Which tags the last scan found missing. The html lang attribute is not here: it lives in the theme file and Airtime does not write theme files. */
export function wantedTags(checks: Row[]): Tags {
  const t = { ...NO_TAGS }
  const meta = checks.find((c) => c.id === "metadata_complete")
  if (meta && meta.result !== "pass" && meta.result !== "na") {
    const e = meta.evidence ?? ""
    t.canonical = /canonical/i.test(e)
    t.og_image = /og:image/i.test(e)
    t.og_type = /og:type/i.test(e)
  }
  const price = checks.find((c) => c.id === "pricing_structured")
  if (price && (price.result === "fail" || price.result === "partial")) t.product_data = true
  return t
}

export const anyTag = (t: Tags) => TAG_NAMES.some((k) => t[k])

export async function readTags(c: Admin): Promise<Tags | null> {
  const back = await adminQuery<{ currentAppInstallation: { metafield: { value: string } | null } }>({
    ...c,
    query: `query($ns: String!, $k: String!) { currentAppInstallation { metafield(namespace: $ns, key: $k) { value } } }`,
    variables: { ns: NAMESPACE, k: TAGS_KEY },
  })
  const v = back.currentAppInstallation.metafield?.value
  if (!v) return null
  try {
    const o = JSON.parse(v) as Record<string, unknown>
    return { canonical: o["canonical"] === true, og_image: o["og_image"] === true, og_type: o["og_type"] === true, product_data: o["product_data"] === true }
  } catch {
    return null
  }
}

/** Switches on the tags that are wanted (keeping any already on) and reads the value back. */
export async function publishTags(c: Admin, want: Tags): Promise<{ tags: Tags; verified: boolean }> {
  const before = (await readTags(c)) ?? NO_TAGS
  const tags = Object.fromEntries(TAG_NAMES.map((k) => [k, before[k] || want[k]])) as unknown as Tags
  const value = JSON.stringify(tags)
  const app = await adminQuery<{ currentAppInstallation: { id: string } }>({ ...c, query: "query { currentAppInstallation { id } }" })
  const set = await adminQuery<{ metafieldsSet: { userErrors: { message: string }[] } }>({
    ...c,
    query: `mutation($m: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $m) { userErrors { message } } }`,
    variables: { m: [{ ownerId: app.currentAppInstallation.id, namespace: NAMESPACE, key: TAGS_KEY, type: "json", value }] },
  })
  const bad = set.metafieldsSet.userErrors[0]
  if (bad) throw new AdminError("refused", `Shopify did not accept the page tags: ${bad.message.slice(0, 160)}`)
  const back = await readTags(c)
  return { tags, verified: back !== null && TAG_NAMES.every((k) => back[k] === tags[k]) }
}

export async function removeTags(c: Admin): Promise<{ removed: boolean }> {
  const app = await adminQuery<{ currentAppInstallation: { id: string } }>({ ...c, query: "query { currentAppInstallation { id } }" })
  const r = await adminQuery<{ metafieldsDelete: { userErrors: { message: string }[] } }>({
    ...c,
    query: `mutation($m: [MetafieldIdentifierInput!]!) { metafieldsDelete(metafields: $m) { userErrors { message } } }`,
    variables: { m: [{ ownerId: app.currentAppInstallation.id, namespace: NAMESPACE, key: TAGS_KEY }] },
  })
  const bad = r.metafieldsDelete.userErrors[0]
  if (bad) throw new AdminError("refused", `Shopify did not remove the page tags: ${bad.message.slice(0, 160)}`)
  return { removed: (await readTags(c)) === null }
}
