/**
 * One harmless test of whether Shopify lets Airtime write theme files: a one-line comment file is written to a theme that is
 * not live, read back, and deleted. The point is to see Shopify's own words if it says no. Nothing else is touched.
 */
import { adminQuery, AdminError } from "./shopify-admin"
import { readFiles, type Admin } from "./shopify-themes"

export const PROBE_FILE = "snippets/airtime-probe.liquid"
const BODY = "{% comment %}Airtime write test. Safe to delete.{% endcomment %}\n"

export interface Probe { allowed: boolean; step: "write" | "read" | "delete" | "done"; code?: string; message?: string }

export async function probeWrite(c: Admin, themeId: string): Promise<Probe> {
  try {
    const w = await adminQuery<{ themeFilesUpsert: { userErrors: { message: string }[] } }>({
      ...c,
      query: `mutation($id: ID!, $files: [OnlineStoreThemeFilesUpsertFileInput!]!) { themeFilesUpsert(themeId: $id, files: $files) { userErrors { message } } }`,
      variables: { id: themeId, files: [{ filename: PROBE_FILE, body: { type: "TEXT", value: BODY } }] },
    })
    const bad = w.themeFilesUpsert.userErrors[0]
    if (bad) return { allowed: false, step: "write", code: "refused", message: bad.message.slice(0, 300) }
  } catch (err) {
    if (err instanceof AdminError) return { allowed: false, step: "write", code: err.code, message: err.message.slice(0, 300) }
    throw err
  }
  const back = await readFiles(c, themeId, [PROBE_FILE]).catch(() => [])
  if (back[0]?.content !== BODY) return { allowed: false, step: "read", message: "The file was accepted but did not read back." }
  try {
    const d = await adminQuery<{ themeFilesDelete: { userErrors: { message: string }[] } }>({
      ...c,
      query: `mutation($id: ID!, $f: [String!]!) { themeFilesDelete(themeId: $id, files: $f) { userErrors { message } } }`,
      variables: { id: themeId, f: [PROBE_FILE] },
    })
    const bad = d.themeFilesDelete.userErrors[0]
    if (bad) return { allowed: true, step: "delete", message: `Write works, but the test file could not be deleted: ${bad.message.slice(0, 200)}` }
  } catch (err) {
    if (err instanceof AdminError) return { allowed: true, step: "delete", code: err.code, message: err.message.slice(0, 300) }
    throw err
  }
  return { allowed: true, step: "done" }
}
