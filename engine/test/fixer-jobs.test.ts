import { describe, expect, it } from "vitest"
import { FIXER_STATES, advance, buildProposal, canTransition, failJob, fixerModeFromEnv, logLine, unifiedDiff, validateProposal, TransitionError, type FixerJob } from "../src/fixer-jobs"
import { mockAgent } from "../src/fixer-ports"

const hero = "<section>\n  <h4>Shop</h4>\n  <h2>Featured</h2>\n  <h4>Shipping</h4>\n</section>\n"
const job = (over: Partial<FixerJob> = {}): FixerJob => ({ id: "j", site_id: "s", check_id: "c", status: "job_created", prompt: "", patch: "", summary: "", error: "", error_code: "", created_at: "t", updated_at: "t", finished_at: null, shop: "", mode: "mock", idem: "i", attempt: 1, proposal: null, validation: null, logs: [], result: null, approved_at: null, ...over })
const writer = () => { const seen: unknown[] = []; return { seen, updateJob: async (_id: string, f: unknown) => { seen.push(f) } } }

describe("the job's states", () => {
  it("walks the whole way forward, and nothing skips a step or goes back", () => {
    const path = ["recommendation_selected", "job_created", "agent_started", "analyzing", "preparing_fix", "validating", "awaiting_approval", "applying", "verifying", "completed"] as const
    for (let i = 0; i < path.length - 1; i++) expect(canTransition(path[i]!, path[i + 1]!)).toBe(true)
    expect(canTransition("job_created", "analyzing")).toBe(false)
    expect(canTransition("awaiting_approval", "completed")).toBe(false)
    expect(canTransition("analyzing", "awaiting_approval")).toBe(false)
    expect(canTransition("completed", "applying")).toBe(false)
    expect(canTransition("failed", "analyzing")).toBe(false)
  })
  it("lets every unfinished state fail, and a refused write wait for a manual apply", () => {
    for (const s of FIXER_STATES) if (s !== "completed" && s !== "failed") expect(canTransition(s, "failed")).toBe(true)
    expect(canTransition("applying", "ready_to_apply")).toBe(true)
    expect(canTransition("ready_to_apply", "applying")).toBe(true)
  })
  it("refuses an illegal move and writes nothing", async () => {
    const w = writer()
    await expect(advance(w, job(), "completed", "x")).rejects.toBeInstanceOf(TransitionError)
    expect(w.seen).toHaveLength(0)
  })
  it("logs each move and stamps the finish of a failed job", async () => {
    const w = writer()
    const j = await advance(w, job({ logs: [logLine("job_created", "made")] }), "agent_started", "go")
    expect(j.logs.map((l) => l.state)).toEqual(["job_created", "agent_started"])
    const f = await failJob(w, j, "boom", "It broke.")
    expect(f).toMatchObject({ status: "failed", error_code: "boom", error: "It broke." })
    expect(f.finished_at).not.toBeNull()
    expect(f.logs.at(-1)).toMatchObject({ level: "error" })
  })
})

describe("which mode the Fixer runs in", () => {
  const secrets = { AGENT_KEY: "k".repeat(30), GITHUB_DISPATCH_TOKEN: "t" }
  it("is mock on a developer machine with nothing set", () => expect(fixerModeFromEnv({}).mode).toBe("mock"))
  it("is off, never mock, on a deployed server that has no settings", () => {
    expect(fixerModeFromEnv({ VERCEL: "1" }).mode).toBe("off")
    expect(fixerModeFromEnv({ NODE_ENV: "production" })).toMatchObject({ mode: "off" })
  })
  it("is production when its secrets are there, and off when production is asked without them", () => {
    expect(fixerModeFromEnv({ VERCEL: "1", ...secrets }).mode).toBe("production")
    expect(fixerModeFromEnv({ FIXER_MODE: "production", ...secrets }).mode).toBe("production")
    const none = fixerModeFromEnv({ FIXER_MODE: "production" })
    expect(none.mode).toBe("off")
    expect(none.reason).toContain("AGENT_KEY")
    expect(fixerModeFromEnv({ FIXER_MODE: "production", AGENT_KEY: "short", GITHUB_DISPATCH_TOKEN: "t" }).mode).toBe("off")
  })
  it("refuses mock on a deployed server unless that is allowed in so many words", () => {
    expect(fixerModeFromEnv({ FIXER_MODE: "mock", VERCEL: "1" }).mode).toBe("off")
    expect(fixerModeFromEnv({ FIXER_MODE: "mock", VERCEL: "1", FIXER_ALLOW_MOCK: "1" }).mode).toBe("mock")
    expect(fixerModeFromEnv({ FIXER_MODE: "mock" }).mode).toBe("mock")
  })
  it("rejects a mode it does not know, and never echoes a secret", () => {
    const r = fixerModeFromEnv({ FIXER_MODE: "live", ...secrets })
    expect(r.mode).toBe("off")
    expect(JSON.stringify(r)).not.toContain("kkkk")
  })
})

describe("the proposed change", () => {
  it("shows a unified diff with the line numbers of both files", () => {
    const d = unifiedDiff("sections/hero.liquid", hero, hero.replace("<h4>Shipping</h4>", "<h3>Shipping</h3>"))
    expect(d.added).toBe(1)
    expect(d.removed).toBe(1)
    expect(d.text).toContain("--- a/sections/hero.liquid")
    expect(d.text).toContain("@@ -1,5 +1,5 @@")
    expect(d.text).toContain("-  <h4>Shipping</h4>\n+  <h3>Shipping</h3>")
    expect(unifiedDiff("a.liquid", "x\n", "x\n")).toEqual({ text: "", added: 0, removed: 0 })
  })
  it("hashes the approved text, so any change to it changes the hash", () => {
    const a = buildProposal([{ filename: "sections/a.liquid", before: "a", after: "b" }], "s")
    expect(buildProposal([{ filename: "sections/a.liquid", before: "a", after: "b" }], "other words").hash).toBe(a.hash)
    expect(buildProposal([{ filename: "sections/a.liquid", before: "a", after: "c" }], "s").hash).not.toBe(a.hash)
    expect(buildProposal([{ filename: "sections/a.liquid", before: "a", after: "a" }], "s").files).toHaveLength(0)
  })
  it("passes a heading-level fix", () => {
    const p = buildProposal(mockAgent([{ filename: "sections/hero.liquid", content: hero }]), "fix")
    expect(p.files[0]!.after).toBe("<section>\n  <h3>Shop</h3>\n  <h2>Featured</h2>\n  <h3>Shipping</h3>\n</section>\n".replace("<h3>Shop</h3>", "<h4>Shop</h4>"))
    const v = validateProposal(p)
    expect(v.ok).toBe(true)
    expect(v.checks.every((c) => c.ok)).toBe(true)
  })
  it("stops a change that touches settings, adds a script, breaks Liquid, or is too big", () => {
    const bad = (before: string, after: string, filename = "sections/a.liquid") => validateProposal(buildProposal([{ filename, before, after }], "s")).checks.filter((c) => !c.ok).map((c) => c.id)
    expect(bad("{}", '{"a":1}', "config/settings_data.json")).toContain("files_allowed")
    expect(bad("<p></p>", '<p></p><script src="x"></script>')).toContain("no_active_content")
    expect(bad("<p></p>", '<p onclick="x()"></p>')).toContain("no_active_content")
    expect(bad("{{ a }}", "{{ a }")).toContain("liquid_balanced")
    expect(bad("", "line\n".repeat(500))).toContain("change_size")
    expect(bad("<p></p>", '<a href="https://x.test">x</a>')).toEqual(["no_new_links"])
    expect(validateProposal(buildProposal([{ filename: "sections/a.liquid", before: "<p></p>", after: '<a href="https://x.test">x</a>' }], "s")).ok).toBe(true)
    expect(validateProposal(buildProposal([], "s")).ok).toBe(false)
  })
})

describe("the heading task may only change heading levels", () => {
  const run = (before: string, after: string, filename = "sections/hero.liquid") => validateProposal(buildProposal([{ filename, before, after }], "s"), "raw_html_content")
  it("accepts a changed heading level and nothing else", () => {
    const v = run("<h4>Free shipping</h4>\n<p>x</p>", "<h3>Free shipping</h3>\n<p>x</p>")
    expect(v.ok).toBe(true)
    expect(v.checks.find((c) => c.id === "headings_only")).toMatchObject({ ok: true })
  })
  it("refuses a change that also edits other text or markup", () => {
    const v = run("<h4>Free shipping</h4>\n<p>x</p>", "<h3>Free shipping</h3>\n<p>x</p><div>new</div>")
    expect(v.ok).toBe(false)
    expect(v.checks.find((c) => c.id === "headings_only")).toMatchObject({ ok: false })
    expect(run("<h2>a</h2>", "<h2>b</h2>").ok).toBe(false)
  })
  it("warns, without refusing, when shared files change; other tasks are not held to this", () => {
    const v = run("<h4>a</h4>", "<h3>a</h3>", "layout/theme.liquid")
    expect(v.ok).toBe(true)
    expect(v.checks.find((c) => c.id === "shared_files")).toMatchObject({ ok: false, severity: "warn" })
    expect(validateProposal(buildProposal([{ filename: "sections/a.liquid", before: "<p>a</p>", after: "<p>b</p>" }], "s"), "metadata_complete").checks.map((c) => c.id)).not.toContain("headings_only")
  })
})
