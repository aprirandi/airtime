/**
 * Reading a connected store's themes, and looking at the files the Fixer would touch: is there a place to put a line in the
 * head, is the business card already there, does the store have its own robots.txt template. Nothing here writes to the store.
 */
import { adminQuery } from "./shopify-admin"
import type { FetchJson } from "./shopify-oauth"

export interface Admin {
  shop: string
  token: string
  fetch?: FetchJson
}

export interface ThemeInfo {
  id: string
  name: string
  role: "MAIN" | "UNPUBLISHED" | "DEVELOPMENT"
  updatedAt: string
}

export const THEME_ID = /^gid:\/\/shopify\/OnlineStoreTheme\/\d{1,20}$/

/** The files the Fixer's packages put something into or add. */
export const WATCHED = ["layout/theme.liquid", "templates/robots.txt.liquid", "snippets/airtime-business-card.liquid"] as const

const ROLES = new Set(["MAIN", "UNPUBLISHED", "DEVELOPMENT"])

/** The store's themes, the live one first, then the most recently changed. Themes made for apps' own files are not listed apart: only roles a person works with. */
export async function listThemes(c: Admin): Promise<ThemeInfo[]> {
  const data = await adminQuery<{ themes: { nodes: { id: string; name: string; role: string; updatedAt: string }[] } }>({
    ...c, query: "query { themes(first: 50) { nodes { id name role updatedAt } } }",
  })
  return data.themes.nodes
    .filter((t) => ROLES.has(t.role) && THEME_ID.test(t.id))
    .map((t) => ({ id: t.id, name: String(t.name).slice(0, 120), role: t.role as ThemeInfo["role"], updatedAt: t.updatedAt }))
    .sort((a, b) => (a.role === "MAIN" ? -1 : b.role === "MAIN" ? 1 : b.updatedAt.localeCompare(a.updatedAt)))
}

export interface ThemeFile {
  filename: string
  /** the text of the file; null for a file that is not text */
  content: string | null
  checksum: string
  size: number
}

/** The named files of a theme that exist (a file that does not exist is simply not in the answer). */
export async function readFiles(c: Admin, themeId: string, filenames: readonly string[]): Promise<ThemeFile[]> {
  if (!THEME_ID.test(themeId)) throw new Error("not a theme id")
  const data = await adminQuery<{
    theme: { files: { nodes: { filename: string; checksumMd5: string | null; size: string | number; body: { content?: string } }[] } } | null
  }>({
    ...c,
    query: `query($id: ID!, $names: [String!]) { theme(id: $id) { files(filenames: $names, first: 50) { nodes { filename checksumMd5 size body { ... on OnlineStoreThemeFileBodyText { content } } } } } }`,
    variables: { id: themeId, names: [...filenames] },
  })
  if (!data.theme) return []
  return data.theme.files.nodes.map((f) => ({
    filename: f.filename,
    content: typeof f.body?.content === "string" ? f.body.content : null,
    checksum: f.checksumMd5 ?? "",
    size: Number(f.size) || 0,
  }))
}

export interface Inspection {
  /** layout/theme.liquid: where the line that renders the business card goes */
  layout: { exists: boolean; hasHead: boolean; rendersCard: boolean; size: number }
  /** the snippet the line renders */
  cardSnippet: boolean
  /** robots.txt: Shopify's own (no template), a template Airtime added, or one somebody else made */
  robots: "default" | "airtime" | "custom"
}

const RENDER_CARD = /\{%-?\s*render\s+['"]airtime-business-card['"]\s*-?%\}/
const HEAD_OPEN = /<head(?:\s[^>]*)?>/i

/** What the files say about whether, and where, the Fixer can add its files. Pure: it only reads the text it is given. */
export function inspectFiles(files: ThemeFile[]): Inspection {
  const by = new Map(files.map((f) => [f.filename, f]))
  const layout = by.get("layout/theme.liquid")
  const robots = by.get("templates/robots.txt.liquid")
  return {
    layout: { exists: Boolean(layout), hasHead: Boolean(layout?.content && HEAD_OPEN.test(layout.content)), rendersCard: Boolean(layout?.content && RENDER_CARD.test(layout.content)), size: layout?.size ?? 0 },
    cardSnippet: by.has("snippets/airtime-business-card.liquid"),
    robots: !robots ? "default" : robots.content && /Added by Airtime/.test(robots.content) && /Content-Signal/.test(robots.content) ? "airtime" : "custom",
  }
}
