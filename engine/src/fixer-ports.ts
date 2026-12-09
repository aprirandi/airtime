/**
 * The edges of the Fixer: reading a store's theme, writing to a theme that is not live, starting the agent. The job logic
 * (fixer-jobs.ts, sites.ts) only talks to these ports, so the same flow runs on the mock below and on the real Shopify
 * Admin API. The mock is plainly named, labels every log line "mock", and can never reach the network.
 */
import { AdminError, adminQuery } from "./shopify-admin"
import { listThemes, readFiles, type Admin } from "./shopify-themes"
import { themeSources } from "./agent"
import { ALLOWED_FILE, type ChangedFile, type ThemeFile } from "./fixer-jobs"

export interface ThemeRef { id: string; name: string; role: string }
export type WriteResult = { ok: true } | { ok: false; code: "no_permission" | "refused" | "unreachable" | "write_failed"; message: string }

export interface ThemePort {
  /** The live theme and its Liquid code files. Read only. */
  readLive(only?: RegExp): Promise<{ theme: ThemeRef; files: ThemeFile[] }>
  /** Current text of the named files on a theme (null when a file is not there). */
  read(theme: ThemeRef, names: string[]): Promise<ThemeFile[]>
  /** A theme that is not live, where a change may be written. Never the live theme. */
  spare(): Promise<ThemeRef | null>
  write(theme: ThemeRef, files: ThemeFile[]): Promise<WriteResult>
}

/** The agent step of a mock run: turns the theme's files into changed files. Production runs this in GitHub Actions instead. */
export type MockScenario = "success" | "no_change" | "bad_output" | "agent_crash" | "read_fail" | "dispatch_fail" | "write_denied" | "write_corrupt" | "verify_fail"
export const MOCK_SCENARIOS: MockScenario[] = ["success", "no_change", "bad_output", "agent_crash", "read_fail", "dispatch_fail", "write_denied", "write_corrupt", "verify_fail"]
export const isScenario = (v: unknown): v is MockScenario => typeof v === "string" && (MOCK_SCENARIOS as string[]).includes(v)

// ── production: the real Shopify Admin API ──────────────────────────────────────────────────────────────────────────
export function shopifyThemePort(admin: Admin): ThemePort {
  return {
    async readLive(only) {
      const live = (await listThemes(admin)).find((t) => t.role === "MAIN")
      if (!live) throw new Error("There is no live theme to read.")
      return { theme: { id: live.id, name: live.name, role: live.role }, files: await themeSources(admin, live.id, only) }
    },
    read: (theme, names) => readFiles(admin, theme.id, names).then((r) => r.filter((f) => f.content !== null).map((f) => ({ filename: f.filename, content: f.content as string }))),
    async spare() {
      const t = (await listThemes(admin)).find((x) => x.role !== "MAIN")
      return t ? { id: t.id, name: t.name, role: t.role } : null
    },
    async write(theme, files) {
      if (theme.role === "MAIN") return { ok: false, code: "refused", message: "Airtime does not write to the live theme." }
      try {
        const r = await adminQuery<{ themeFilesUpsert: { userErrors: { message: string }[] } }>({
          ...admin,
          query: `mutation($id: ID!, $files: [OnlineStoreThemeFilesUpsertFileInput!]!) { themeFilesUpsert(themeId: $id, files: $files) { userErrors { message } } }`,
          variables: { id: theme.id, files: files.map((f) => ({ filename: f.filename, body: { type: "TEXT", value: f.content } })) },
        })
        const bad = r.themeFilesUpsert.userErrors[0]
        return bad ? { ok: false, code: "refused", message: bad.message.slice(0, 300) } : { ok: true }
      } catch (err) {
        if (err instanceof AdminError) return { ok: false, code: err.code === "no_permission" ? "no_permission" : err.code === "unreachable" ? "unreachable" : "write_failed", message: err.message.slice(0, 300) }
        throw err
      }
    },
  }
}

// ── mock: an in-memory store, a recording dispatcher and a deterministic agent ──────────────────────────────────────
const SAMPLE_HERO = `<section class="hero">\n  <h4>Kemeja Boss</h4>\n  <h2>Featured shirts</h2>\n  <h4>Free shipping over 500k</h4>\n  <p>Hand-picked kemeja for the office and the weekend.</p>\n</section>\n`
const SAMPLE_LAYOUT = `<!doctype html>\n<html lang="{{ request.locale.iso_code }}">\n<head>\n  <title>{{ page_title }}</title>\n  {{ content_for_header }}\n</head>\n<body>\n  {% section 'hero' %}\n  {{ content_for_layout }}\n</body>\n</html>\n`

/** One pretend store: a live theme and an unpublished copy. Everything it "writes" stays in this object. */
export class MockShopify {
  readonly label = "mock"
  themes: Record<string, { ref: ThemeRef; files: Record<string, string> }> = {
    "mock/live": { ref: { id: "mock/live", name: "Mock Dawn (live)", role: "MAIN" }, files: { "sections/hero.liquid": SAMPLE_HERO, "layout/theme.liquid": SAMPLE_LAYOUT } },
    "mock/copy": { ref: { id: "mock/copy", name: "Mock Dawn (copy)", role: "UNPUBLISHED" }, files: { "sections/hero.liquid": SAMPLE_HERO, "layout/theme.liquid": SAMPLE_LAYOUT } },
  }
  /** every write attempted, so a test can prove the live theme was never touched */
  writes: { theme: string; files: string[] }[] = []

  port(scenario: MockScenario = "success"): ThemePort {
    return {
      readLive: async (only) => {
        if (scenario === "read_fail") throw new Error("Mock Shopify: the store could not be read.")
        const live = this.themes["mock/live"]!
        return { theme: live.ref, files: Object.entries(live.files).filter(([n, c]) => ALLOWED_FILE.test(n) && (!only || only.test(c))).map(([filename, content]) => ({ filename, content })) }
      },
      read: async (theme, names) => {
        const t = this.themes[theme.id]
        const real = names.filter((n) => t && n in t.files).map((n) => ({ filename: n, content: t!.files[n]! }))
        // verify_fail: the store answers, but not with what was written
        return scenario === "verify_fail" && theme.role !== "MAIN" ? real.map((f) => ({ ...f, content: f.content + "<!-- stale -->" })) : real
      },
      spare: async () => this.themes["mock/copy"]!.ref,
      write: async (theme, files) => {
        this.writes.push({ theme: theme.id, files: files.map((f) => f.filename) })
        if (theme.role === "MAIN") return { ok: false, code: "refused", message: "Mock Shopify: the live theme is read only." }
        if (scenario === "write_denied") return { ok: false, code: "no_permission", message: "Mock Shopify: Access denied for themeFilesUpsert field. The user needs write_themes and an exemption from Shopify to modify theme files." }
        const t = this.themes[theme.id]
        if (!t) return { ok: false, code: "write_failed", message: "Mock Shopify: no such theme." }
        for (const f of files) t.files[f.filename] = scenario === "write_corrupt" ? f.content.slice(0, Math.floor(f.content.length / 2)) : f.content
        return { ok: true }
      },
    }
  }
}

/** Stands in for the GitHub Actions dispatch. It records the job id and never makes a request. */
export class MockDispatcher {
  readonly label = "mock"
  sent: { job_id: string; at: string }[] = []
  async dispatch(jobId: string, scenario: MockScenario = "success"): Promise<{ ok: boolean; status: number }> {
    if (scenario === "dispatch_fail") return { ok: false, status: 404 }
    this.sent.push({ job_id: jobId, at: new Date().toISOString() })
    return { ok: true, status: 204 }
  }
}

const HEADING = /<(\/?)h([1-6])(\b[^>]*)>/gi

/**
 * A deterministic stand-in for the AI model: it closes heading-level gaps (an h4 straight after an h2 becomes an h3). It is
 * a mock of the agent, not a claim about what a real model will do. The other scenarios simulate the ways an agent can fail.
 */
export function mockAgent(files: ThemeFile[], scenario: MockScenario = "success"): ChangedFile[] {
  if (scenario === "agent_crash") throw new Error("Mock agent: the model process exited before finishing.")
  if (scenario === "no_change") return []
  const out: ChangedFile[] = []
  for (const f of files) {
    if (!ALLOWED_FILE.test(f.filename)) continue
    let prev = 0
    let open = 0
    const after = f.content.replace(HEADING, (all, slash: string, level: string, rest: string) => {
      const n = Number(level)
      if (slash) { const l = open || n; return `</h${l}>` }
      const fixed = prev && n > prev + 1 ? prev + 1 : n
      prev = fixed
      open = fixed
      return fixed === n ? all : `<h${fixed}${rest}>`
    })
    if (after !== f.content) out.push({ filename: f.filename, before: f.content, after: scenario === "bad_output" ? after.replace("</section>", `<script src="https://example.invalid/x.js"></script></section>`) : after })
  }
  return out
}

/** All the mock adapters one running server shares. Held in memory; restarting forgets it, like the mock job store. */
export class MockWorld {
  readonly shopify = new MockShopify()
  readonly dispatcher = new MockDispatcher()
}
