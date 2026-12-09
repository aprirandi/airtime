import type { Contact } from "./contact"
/**
 * The business card without writing to the theme: the card is saved in this app's own metafield, and a theme app extension
 * (shopify-app/) prints it in the head once the owner turns the "Business card" app embed on. No write_themes needed.
 */
import { adminQuery, AdminError } from "./shopify-admin"
import { safeJson } from "./package"
import { readFiles, type Admin } from "./shopify-themes"

export const NAMESPACE = "airtime"
export const KEY = "business_card"
export const EMBED_HANDLE = "airtime-business-card"
export const SETTINGS_FILE = "config/settings_data.json"

export type EmbedState = "active" | "off" | "absent" | "unknown"

interface Set {
  currentAppInstallation: { id: string }
  metafieldsSet?: { userErrors: { message: string }[] }
}

/** Saves the card (escaped so it cannot close the script tag) and reads it back from the store. */
export async function publishCard(c: Admin, jsonld: Record<string, unknown>): Promise<{ verified: boolean; bytes: number }> {
  const value = safeJson(jsonld)
  const app = await adminQuery<Set>({ ...c, query: "query { currentAppInstallation { id } }" })
  const set = await adminQuery<Required<Pick<Set, "metafieldsSet">>>({
    ...c,
    query: `mutation($m: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $m) { userErrors { message } } }`,
    variables: { m: [{ ownerId: app.currentAppInstallation.id, namespace: NAMESPACE, key: KEY, type: "multi_line_text_field", value }] },
  })
  const bad = set.metafieldsSet.userErrors[0]
  if (bad) throw new AdminError("refused", `Shopify did not accept the card: ${bad.message.slice(0, 160)}`)
  const back = await adminQuery<{ currentAppInstallation: { metafield: { value: string } | null } }>({
    ...c,
    query: `query($ns: String!, $k: String!) { currentAppInstallation { metafield(namespace: $ns, key: $k) { value } } }`,
    variables: { ns: NAMESPACE, k: KEY },
  })
  return { verified: back.currentAppInstallation.metafield?.value === value, bytes: value.length }
}

/** Whether the "Business card" app embed is switched on in this theme, read from its settings file. */
export function embedState(settingsText: string | null, handle: string = EMBED_HANDLE): EmbedState {
  if (settingsText == null) return "unknown"
  try {
    // Shopify puts a comment block before the JSON
    const json = JSON.parse(settingsText.replace(/^\s*\/\*[\s\S]*?\*\/\s*/, "")) as { current?: { blocks?: Record<string, { type?: string; disabled?: boolean }> } }
    const blocks = Object.values(json.current?.blocks ?? {}).filter((b) => typeof b?.type === "string" && b.type.includes(`/blocks/${handle}/`))
    if (!blocks.length) return "absent"
    return blocks.some((b) => b.disabled !== true) ? "active" : "off"
  } catch {
    return "unknown"
  }
}

export async function embedStateOf(c: Admin, themeId: string, handle: string = EMBED_HANDLE): Promise<EmbedState> {
  const f = await readFiles(c, themeId, [SETTINGS_FILE])
  return embedState(f[0]?.content ?? null, handle)
}

/** The link that opens the theme editor with the embed switched on, for the owner to confirm and save. */
export function activateUrl(shop: string, clientId: string, handle: string = EMBED_HANDLE): string {
  return `https://${shop}/admin/themes/current/editor?context=apps&activateAppId=${encodeURIComponent(clientId)}/${handle}`
}

/** The card now saved in the store, if any (so a republish keeps what is already there). */
export async function readCard(c: Admin): Promise<Record<string, unknown> | null> {
  const back = await adminQuery<{ currentAppInstallation: { metafield: { value: string } | null } }>({
    ...c,
    query: `query($ns: String!, $k: String!) { currentAppInstallation { metafield(namespace: $ns, key: $k) { value } } }`,
    variables: { ns: NAMESPACE, k: KEY },
  })
  const v = back.currentAppInstallation.metafield?.value
  if (!v) return null
  try {
    const parsed = JSON.parse(v) as unknown
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}

/** Takes the card out of the store. The block then prints nothing; the theme is untouched. */
export async function removeCard(c: Admin): Promise<{ removed: boolean }> {
  const app = await adminQuery<{ currentAppInstallation: { id: string } }>({ ...c, query: "query { currentAppInstallation { id } }" })
  const r = await adminQuery<{ metafieldsDelete: { userErrors: { message: string }[] } }>({
    ...c,
    query: `mutation($m: [MetafieldIdentifierInput!]!) { metafieldsDelete(metafields: $m) { userErrors { message } } }`,
    variables: { m: [{ ownerId: app.currentAppInstallation.id, namespace: NAMESPACE, key: KEY }] },
  })
  const bad = r.metafieldsDelete.userErrors[0]
  if (bad) throw new AdminError("refused", `Shopify did not remove the card: ${bad.message.slice(0, 160)}`)
  return { removed: (await readCard(c)) === null }
}

/** What the store already knows about itself (settings → Store details), so the owner corrects instead of typing. Read only. */
export async function readShopContact(c: Admin): Promise<Partial<Contact>> {
  const d = await adminQuery<{ shop: { contactEmail?: string | null; email?: string | null; billingAddress?: { phone?: string | null; address1?: string | null; city?: string | null; province?: string | null; zip?: string | null; country?: string | null } | null } }>({
    ...c,
    query: `query { shop { contactEmail email billingAddress { phone address1 city province zip country } } }`,
  })
  const a = d.shop.billingAddress ?? {}
  const out: Partial<Contact> = {}
  const set = (k: keyof Contact, v: string | null | undefined) => { if (v && v.trim()) out[k] = v.trim() }
  set("phone", a.phone); set("email", d.shop.contactEmail || d.shop.email); set("street", a.address1); set("locality", a.city); set("region", a.province); set("postcode", a.zip); set("country", a.country)
  return out
}
