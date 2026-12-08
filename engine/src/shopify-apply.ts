/**
 * Putting the Fixer's files into a Shopify theme. Only a theme that is not live is ever written to: the owner looks at the
 * copy and publishes it when it looks right. What is written is worked out here from the page's own package, never taken
 * from the browser; the files are changed in the order that cannot break the theme (the snippet before the line that renders
 * it); and each is read back afterwards, so "applied" means the store now holds exactly what we sent.
 */
import { adminQuery, AdminError } from "./shopify-admin"
import { RENDER_LINE, SNIPPET_NAME, type BusinessCardPackage } from "./package"
import { readFiles, type Admin, type ThemeFile } from "./shopify-themes"

export const SNIPPET_FILE = `snippets/${SNIPPET_NAME}.liquid`
export const LAYOUT_FILE = "layout/theme.liquid"
export const ROBOTS_FILE = "templates/robots.txt.liquid"

export interface Op {
  filename: string
  content: string
}

export type PlanError = "no_head" | "robots_custom" | "bad_answers" | "no_file"
export type Plan = { ok: true; steps: Op[][] } | { ok: false; error: PlanError; message: string }

const HEAD_OPEN = /<head(?:\s[^>]*)?>/i
const RENDER_CARD = /\{%-?\s*render\s+['"]airtime-business-card['"]\s*-?%\}/

/** The groups of files to write, in order: a later group is written only if the one before it went through. */
export function planApply(pkg: BusinessCardPackage, files: ThemeFile[], answers: unknown): Plan {
  const by = new Map(files.map((f) => [f.filename, f]))
  const file = pkg.files[0]
  if (!file) return { ok: false, error: "no_file", message: "There is nothing to write." }
  if (pkg.id === "business_card") {
    const snippet: Op = { filename: SNIPPET_FILE, content: file.content }
    const layout = by.get(LAYOUT_FILE)
    if (layout?.content == null) return { ok: false, error: "no_head", message: "The theme's main layout file could not be read." }
    if (RENDER_CARD.test(layout.content)) return { ok: true, steps: [[snippet]] }
    const m = HEAD_OPEN.exec(layout.content)
    if (!m) return { ok: false, error: "no_head", message: "The theme's main layout has no head section to add the line to." }
    const at = m.index + m[0].length
    return { ok: true, steps: [[snippet], [{ filename: LAYOUT_FILE, content: `${layout.content.slice(0, at)}\n  ${RENDER_LINE}${layout.content.slice(at)}` }]] }
  }
  if (pkg.id === "content_signals") {
    const have = by.get(ROBOTS_FILE)
    if (have && !(have.content && /Added by Airtime/.test(have.content))) return { ok: false, error: "robots_custom", message: "This theme already has a robots file made by someone else. It is not overwritten." }
    const a = answers as Record<string, unknown> | null
    const keys = (pkg.choices ?? []).map((c) => c.key)
    if (!a || typeof a !== "object" || !pkg.placeholder || keys.some((k) => a[k] !== "yes" && a[k] !== "no")) return { ok: false, error: "bad_answers", message: "Answer all three questions first." }
    return { ok: true, steps: [[{ filename: ROBOTS_FILE, content: file.content.split(pkg.placeholder).join(keys.map((k) => `${k}=${String(a[k])}`).join(", ")) }]] }
  }
  return { ok: false, error: "no_file", message: "There is nothing to write for this item." }
}

interface UpsertAnswer {
  themeFilesUpsert: { userErrors: { filename?: string | null; message: string }[] }
}

/** Writes the groups in order and reads every file back. `verified` is true only when each file reads back exactly as sent. */
export async function applyPlan(c: Admin, themeId: string, steps: Op[][]): Promise<{ files: { filename: string; verified: boolean }[]; verified: boolean }> {
  for (const group of steps) {
    const data = await adminQuery<UpsertAnswer>({
      ...c,
      query: `mutation($id: ID!, $files: [OnlineStoreThemeFilesUpsertFileInput!]!) { themeFilesUpsert(themeId: $id, files: $files) { userErrors { filename message } } }`,
      variables: { id: themeId, files: group.map((o) => ({ filename: o.filename, body: { type: "TEXT", value: o.content } })) },
    })
    const bad = data.themeFilesUpsert.userErrors[0]
    if (bad) throw new AdminError("refused", `Shopify did not accept ${bad.filename ?? "the file"}: ${bad.message.slice(0, 160)}`)
  }
  const ops = steps.flat()
  const back = await readFiles(c, themeId, ops.map((o) => o.filename))
  const files = ops.map((o) => ({ filename: o.filename, verified: back.find((f) => f.filename === o.filename)?.content === o.content }))
  return { files, verified: files.every((f) => f.verified) }
}
