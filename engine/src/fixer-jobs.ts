/**
 * The life of one Fixer job, in one place: its states and the moves allowed between them, how the mode is chosen, how a
 * proposed change is built and checked, and how a job is moved along. Nothing here talks to Shopify, GitHub or a database;
 * those sit behind the ports in fixer-ports.ts, so the same flow runs against the mock and against production.
 *
 *   recommendation_selected -> job_created -> agent_started -> analyzing -> preparing_fix -> validating
 *     -> awaiting_approval -> applying -> verifying -> completed
 *   applying may end in ready_to_apply (the store refused the write; the owner applies the patch by hand), and any state
 *   before completed may end in failed. Nothing is applied without the owner approving the exact proposal.
 */
import { createHash } from "node:crypto"

export const FIXER_STATES = ["recommendation_selected", "job_created", "agent_started", "analyzing", "preparing_fix", "validating", "awaiting_approval", "ready_to_apply", "applying", "verifying", "completed", "failed"] as const
export type FixerState = (typeof FIXER_STATES)[number]

const TRANSITIONS: Record<FixerState, FixerState[]> = {
  recommendation_selected: ["job_created", "failed"],
  job_created: ["agent_started", "failed"],
  agent_started: ["analyzing", "failed"],
  analyzing: ["preparing_fix", "failed"],
  preparing_fix: ["validating", "failed"],
  validating: ["awaiting_approval", "failed"],
  awaiting_approval: ["applying", "failed"],
  ready_to_apply: ["applying", "failed"],
  applying: ["verifying", "ready_to_apply", "failed"],
  verifying: ["completed", "failed"],
  completed: [],
  failed: [],
}
export const canTransition = (from: FixerState, to: FixerState) => TRANSITIONS[from].includes(to)
/** A job that still counts as "the one for this scan": a failed job may be retried, everything else is reused. */
export const isFinished = (s: FixerState) => s === "completed" || s === "failed"

// ── which world the Fixer runs in ───────────────────────────────────────────────────────────────────────────────────
export type FixerMode = "mock" | "production" | "off"
export interface FixerChoice { mode: FixerMode; reason: string }

/**
 * FIXER_MODE=mock | production. Unset: production when its secrets are present, mock only on a developer machine, otherwise off.
 * A deployed server never ends up in mock mode by accident: mock there needs FIXER_ALLOW_MOCK=1 on top of FIXER_MODE=mock, and
 * production with missing secrets is "off", never "mock".
 */
export function fixerModeFromEnv(env: Record<string, string | undefined> = process.env): FixerChoice {
  const asked = (env["FIXER_MODE"] ?? "").trim().toLowerCase()
  const deployed = env["NODE_ENV"] === "production" || !!env["VERCEL"] || !!env["VERCEL_ENV"]
  const haveSecrets = !!env["AGENT_KEY"] && env["AGENT_KEY"]!.length >= 24 && !!env["GITHUB_DISPATCH_TOKEN"]
  if (asked && asked !== "mock" && asked !== "production") return { mode: "off", reason: `FIXER_MODE must be "mock" or "production", not "${asked.slice(0, 20)}".` }
  if (asked === "production") return haveSecrets ? { mode: "production", reason: "" } : { mode: "off", reason: "FIXER_MODE=production needs AGENT_KEY (24+ characters) and GITHUB_DISPATCH_TOKEN." }
  if (asked === "mock") return deployed && env["FIXER_ALLOW_MOCK"] !== "1" ? { mode: "off", reason: "Mock mode is refused on a deployed server unless FIXER_ALLOW_MOCK=1." } : { mode: "mock", reason: "" }
  if (haveSecrets) return { mode: "production", reason: "" }
  if (!deployed) return { mode: "mock", reason: "" }
  return { mode: "off", reason: "FIXER_MODE is not set and the production secrets are missing." }
}

// ── the proposed change ─────────────────────────────────────────────────────────────────────────────────────────────
export interface ThemeFile { filename: string; content: string }
export interface ChangedFile { filename: string; before: string; after: string }
export interface Proposal {
  summary: string
  patch: string
  hash: string
  files: ChangedFile[]
  stats: { files: number; added: number; removed: number }
}
export interface Check { id: string; ok: boolean; severity: "error" | "warn"; message: string }
export interface Validation { ok: boolean; checks: Check[] }
export interface LogLine { at: string; state: FixerState; level: "info" | "error"; msg: string }
export interface Outcome {
  outcome: "applied_to_theme_copy" | "manual_patch"
  theme: string
  files: string[]
  verified: boolean
  live_theme_touched: false
  mode: FixerMode
  note: string
}

export const MAX_PATCH = 200_000
export const MAX_FILE = 200_000
export const MAX_CHANGED_FILES = 10
export const MAX_CHANGED_LINES = 400
/** Only Liquid in the theme's code folders; never settings, locales, assets or secrets. */
export const ALLOWED_FILE = /^(layout|sections|snippets|blocks|templates)\/[A-Za-z0-9_.-]+\.liquid$/

/** Lines of a text. A missing final newline is its own line, as in a real diff, so a change of only that still shows. */
const lines = (s: string) => {
  if (s === "") return []
  const l = s.split("\n")
  if (l[l.length - 1] === "") l.pop()
  else l.push("\\ No newline at end of file")
  return l
}

type Op = [" " | "-" | "+", string]
/** A line diff: shared start and end are trimmed first, the middle is solved exactly when small and replaced whole when not. */
function diffOps(a: string[], b: string[]): Op[] {
  let s = 0
  while (s < a.length && s < b.length && a[s] === b[s]) s++
  let ea = a.length
  let eb = b.length
  while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) { ea--; eb-- }
  const out: Op[] = a.slice(0, s).map((l): Op => [" ", l])
  const ma = a.slice(s, ea)
  const mb = b.slice(s, eb)
  if (ma.length * mb.length > 4_000_000) {
    for (const l of ma) out.push(["-", l])
    for (const l of mb) out.push(["+", l])
  } else {
    const w = mb.length + 1
    const t = new Uint32Array((ma.length + 1) * w)
    for (let i = ma.length - 1; i >= 0; i--) for (let j = mb.length - 1; j >= 0; j--) t[i * w + j] = ma[i] === mb[j] ? t[(i + 1) * w + j + 1]! + 1 : Math.max(t[(i + 1) * w + j]!, t[i * w + j + 1]!)
    let i = 0
    let j = 0
    while (i < ma.length && j < mb.length) {
      if (ma[i] === mb[j]) { out.push([" ", ma[i]!]); i++; j++ }
      else if (t[(i + 1) * w + j]! >= t[i * w + j + 1]!) out.push(["-", ma[i++]!])
      else out.push(["+", mb[j++]!])
    }
    while (i < ma.length) out.push(["-", ma[i++]!])
    while (j < mb.length) out.push(["+", mb[j++]!])
  }
  for (const l of a.slice(ea)) out.push([" ", l])
  return out
}

/** A unified diff of one file with three lines of context, and how many lines it adds and removes. */
export function unifiedDiff(filename: string, before: string, after: string): { text: string; added: number; removed: number } {
  const ops = diffOps(lines(before), lines(after))
  const changed = ops.flatMap(([k], i) => (k === " " ? [] : [i]))
  if (!changed.length) return { text: "", added: 0, removed: 0 }
  const ranges: [number, number][] = []
  for (const i of changed) {
    const lo = Math.max(0, i - 3)
    const hi = Math.min(ops.length, i + 4)
    const last = ranges[ranges.length - 1]
    if (last && lo <= last[1]) last[1] = hi
    else ranges.push([lo, hi])
  }
  // the line number each op starts at, in the old and the new file
  const at: [number, number][] = []
  let o = 1
  let n = 1
  for (const [k] of ops) { at.push([o, n]); if (k !== "+") o++; if (k !== "-") n++ }
  const out = [`--- a/${filename}`, `+++ b/${filename}`]
  for (const [lo, hi] of ranges) {
    const part = ops.slice(lo, hi)
    out.push(`@@ -${at[lo]![0]},${part.filter(([k]) => k !== "+").length} +${at[lo]![1]},${part.filter(([k]) => k !== "-").length} @@`)
    for (const [k, l] of part) out.push(k + l)
  }
  return { text: out.join("\n") + "\n", added: ops.filter(([k]) => k === "+").length, removed: ops.filter(([k]) => k === "-").length }
}

/** The proposal built from what the agent changed. The patch is made here from the two texts, not taken from the agent. */
export function buildProposal(changes: ChangedFile[], summary: string): Proposal {
  const files = changes.filter((c) => c.before !== c.after).sort((x, y) => (x.filename < y.filename ? -1 : 1))
  let added = 0
  let removed = 0
  const parts = files.map((f) => {
    const d = unifiedDiff(f.filename, f.before, f.after)
    added += d.added
    removed += d.removed
    return d.text
  })
  const hash = createHash("sha256").update(JSON.stringify(files.map((f) => [f.filename, f.after]))).digest("hex")
  return { summary: summary.slice(0, 600), patch: parts.join(""), hash, files, stats: { files: files.length, added, removed } }
}

const addedText = (f: ChangedFile) => unifiedDiff(f.filename, f.before, f.after).text.split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++")).join("\n")
const liquidBalanced = (s: string) => (s.match(/\{%/g)?.length ?? 0) === (s.match(/%\}/g)?.length ?? 0) && (s.match(/\{\{/g)?.length ?? 0) === (s.match(/\}\}/g)?.length ?? 0)

/** Whether the proposal is safe to show for approval. An "error" check stops the job; a "warn" check is shown beside the diff. */
/** The heading task changes which level a heading is, nothing else: the file must read the same once every h1..h6 tag is treated alike. */
const sameHeadings = (f: ChangedFile) => {
  const flat = (t: string) => t.replace(/\r\n/g, "\n").replace(/<(\/?)h[1-6]\b/gi, "<$1hX")
  return flat(f.before) === flat(f.after)
}
const SHARED_FILE = /^(layout|snippets|blocks)\//

export function validateProposal(p: Proposal, checkId = ""): Validation {
  const checks: Check[] = []
  const add = (id: string, ok: boolean, severity: Check["severity"], message: string) => checks.push({ id, ok, severity, message })
  add("has_changes", p.files.length > 0, "error", p.files.length ? `${p.files.length} file(s) changed.` : "The agent made no change.")
  const outside = p.files.filter((f) => !ALLOWED_FILE.test(f.filename)).map((f) => f.filename)
  add("files_allowed", outside.length === 0, "error", outside.length ? `Not a theme code file: ${outside.slice(0, 3).join(", ")}.` : "Only theme Liquid files were touched.")
  add("change_size", p.files.length <= MAX_CHANGED_FILES && p.stats.added + p.stats.removed <= MAX_CHANGED_LINES, "error", `${p.stats.added} lines added, ${p.stats.removed} removed in ${p.stats.files} file(s); the limit is ${MAX_CHANGED_FILES} files and ${MAX_CHANGED_LINES} lines.`)
  add("file_size", p.files.every((f) => f.after.length <= MAX_FILE) && p.patch.length <= MAX_PATCH, "error", "Every changed file and the patch fit the size limit.")
  const added = p.files.map(addedText).join("\n")
  const risky = /<script\b|<iframe\b|javascript:|\son[a-z]+\s*=/i.test(added)
  add("no_active_content", !risky, "error", risky ? "The change adds a script, an iframe or an inline event handler." : "The change adds no script, iframe or inline handler.")
  const broken = p.files.filter((f) => liquidBalanced(f.before) && !liquidBalanced(f.after)).map((f) => f.filename)
  add("liquid_balanced", broken.length === 0, "error", broken.length ? `Liquid tags no longer match in ${broken.slice(0, 3).join(", ")}.` : "Liquid tags still match.")
  const urls = /https?:\/\//i.test(added)
  add("no_new_links", !urls, "warn", urls ? "The change adds a web address. Check it is intended." : "The change adds no web addresses.")
  if (checkId === "raw_html_content") {
    const more = p.files.filter((f) => !sameHeadings(f)).map((f) => f.filename)
    add("headings_only", more.length === 0, "error", more.length ? `The change does more than heading levels in ${more.slice(0, 3).join(", ")}. Only heading levels may change for this task.` : "Only heading levels changed, nothing else.")
    const shared = p.files.filter((f) => SHARED_FILE.test(f.filename)).map((f) => f.filename)
    add("shared_files", shared.length === 0, "warn", shared.length ? `${shared.length} of these are shared files (${shared.slice(0, 3).join(", ")}). A heading change there also changes other pages. Review each one.` : "No shared theme files were touched.")
  }
  return { ok: checks.every((c) => c.ok || c.severity === "warn"), checks }
}

// ── moving a job along ──────────────────────────────────────────────────────────────────────────────────────────────
/** What a job record holds. The store keeps these; the shape is the same in memory and in the database. */
export interface FixerJob {
  id: string
  site_id: string
  check_id: string
  status: FixerState
  prompt: string
  patch: string
  summary: string
  error: string
  error_code: string
  created_at: string
  updated_at: string
  finished_at: string | null
  shop: string
  mode: FixerMode
  idem: string
  attempt: number
  proposal: Proposal | null
  validation: Validation | null
  logs: LogLine[]
  result: Outcome | null
  approved_at: string | null
}
export type JobFields = Partial<Omit<FixerJob, "id" | "site_id" | "check_id" | "created_at">>
export interface JobWriter { updateJob(id: string, fields: JobFields): Promise<void> }

export class TransitionError extends Error {}

/** One move: checked against the allowed moves, written with a log line. Never put theme code or a secret in `msg`. */
export async function advance(store: JobWriter, job: FixerJob, to: FixerState, msg: string, fields: JobFields = {}, level: LogLine["level"] = "info"): Promise<FixerJob> {
  if (!canTransition(job.status, to)) throw new TransitionError(`A job cannot go from ${job.status} to ${to}.`)
  const now = new Date().toISOString()
  const next: FixerJob = { ...job, ...fields, status: to, updated_at: now, logs: [...job.logs, { at: now, state: to, level, msg }] }
  if (isFinished(to)) next.finished_at = now
  await store.updateJob(job.id, { ...fields, status: to, updated_at: now, logs: next.logs, ...(isFinished(to) ? { finished_at: now } : {}) })
  return next
}

export const logLine = (state: FixerState, msg: string, level: LogLine["level"] = "info"): LogLine => ({ at: new Date().toISOString(), state, level, msg })

export const failJob = (store: JobWriter, job: FixerJob, code: string, message: string, fields: JobFields = {}) => advance(store, job, "failed", message, { ...fields, error: message.slice(0, 300), error_code: code }, "error")

/** From the agent's changed files to a proposal that waits for approval, or a failed job that says why. */
export async function finishProposal(store: JobWriter, job: FixerJob, changes: ChangedFile[], summary: string): Promise<FixerJob> {
  let j = job
  if (j.status === "analyzing") j = await advance(store, j, "preparing_fix", `Preparing a change from ${changes.length} edited file(s).`)
  const proposal = buildProposal(changes, summary)
  j = await advance(store, j, "validating", "Checking the proposed change.", { proposal, patch: proposal.patch, summary: proposal.summary })
  const validation = validateProposal(proposal, j.check_id)
  const bad = validation.checks.find((c) => !c.ok && c.severity === "error")
  if (bad) return failJob(store, j, bad.id === "has_changes" ? "no_change" : "validation_failed", bad.message, { validation })
  return advance(store, j, "awaiting_approval", "The change passed every check. Waiting for your approval; nothing has been applied.", { validation })
}

/** What the page and the agent API may see of a job: never the prompt, never whole file contents. */
export function jobView(j: FixerJob | null) {
  if (!j) return null
  return {
    id: j.id,
    status: j.status,
    mode: j.mode,
    attempt: j.attempt,
    summary: j.summary,
    patch: j.patch,
    error: j.error,
    error_code: j.error_code,
    created_at: j.created_at,
    updated_at: j.updated_at,
    finished_at: j.finished_at,
    approved_at: j.approved_at,
    shop: j.shop,
    proposal: j.proposal ? { summary: j.proposal.summary, hash: j.proposal.hash, patch: j.proposal.patch, stats: j.proposal.stats, files: j.proposal.files.map((f) => f.filename) } : null,
    /** Only when the store refused the write: the owner pastes each file's new content by hand. */
    contents: j.status === "ready_to_apply" && j.proposal ? j.proposal.files.map((f) => ({ filename: f.filename, content: f.after })) : [],
    validation: j.validation,
    logs: j.logs.slice(-60),
    result: j.result,
  }
}
export type JobView = NonNullable<ReturnType<typeof jobView>>
