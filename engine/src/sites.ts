/**
 * A page per website: the client enters an address, we keep the scans, the state of every fix and a private link.
 *
 * What is stored lives behind `SiteStore`. In production it is Supabase (a Postgres database) reached over its REST
 * interface with a key only the server has; in tests it is memory. The link is the only key to the page, so only a
 * hash of it is stored: someone who reads the database cannot open anyone's page.
 */
import { packagesFor, type BusinessCardPackage } from "./package"
import { shopifyDomainOf } from "./platform"
import { decryptToken, encryptToken, type FetchJson } from "./shopify-oauth"
import { AdminError } from "./shopify-admin"
import { inspectFiles, listThemes, readFiles, WATCHED, type ThemeFile } from "./shopify-themes"
import { ContactError, validateContact, withContact, type Contact } from "./contact"
import { applyPlan, planApply } from "./shopify-apply"
import { activateUrl, embedStateOf, publishCard, readCard, readShopContact, removeCard } from "./shopify-embed"
import { fixPrompt } from "./prompts"
import { JOBS_PER_DAY, MAX_ATTEMPTS, ONLY_FOR, dispatchJob, keyOk, type AgentConfig, type AgentJob, type JobStatus } from "./agent"
import { advance, failJob, finishProposal, jobView, logLine, type ChangedFile, type FixerMode, type JobFields, type Outcome } from "./fixer-jobs"
import { fixHeadingLevels } from "./headings"
import { isScenario, shopifyThemePort, mockAgent, type MockScenario, type MockWorld, type ThemePort } from "./fixer-ports"
import { probeWrite } from "./shopify-probe"
import { PAGE_KINDS, PageError, draftPages, plainLength, publishPages, readMemory, readPages, textOf, undoPages, type PageKind } from "./shopify-pages"
import { TAGS_HANDLE, anyTag, publishTags, readTags, removeTags, wantedTags } from "./shopify-tags"
import { accessTokenFor, connectStart, publicConnection, shopifyFromEnv, type ShopifyConfig, type ShopifyConnection } from "./shopify-connect"
import { createHash, randomBytes } from "node:crypto"
import { fail, MemoryLimiter, parseAddress, PLATFORMS, scanAddress, type ApiResponse, type Deps, type Limiter } from "./api"
import type { AuditResult } from "./audit"
import { askQuestion, buildQuestions, finishRun, inferCategories, ProfileError, validateProfile, type Answered, type AskProvider, type AskerResult, type Profile } from "./asker"
import { buildGuide, type Guide } from "./guide"
import { BY_ID } from "./registry"

export const FIX_STATES = ["open", "self", "asked_fixer"] as const
export type FixState = (typeof FIX_STATES)[number]

export interface SiteRow {
  id: string
  token_hash: string
  url: string
  host: string
  platform: string
  name: string
  created_at: string
}

export interface ScanSummary {
  scanned_at: string
  score: number | null
  label: string
  /** the check only saw a store's password page: its score says little about the store */
  protected?: boolean
}

export interface AskerSummary {
  ran_at: string
  asked: number
  answered: number
  named: number
}

export interface AskerRunState {
  id: string
  status: "running" | "done" | "failed"
  ran_at: string
  questions: string[]
  answers: Record<number, Answered>
}

/** What a browser may see of a backup: names, sizes, checksums, never the content. */
export function summarize(rows: ThemeBackup[]) {
  return rows.map((r) => ({ filename: r.filename, existed: r.existed, size: r.size, checksum: r.checksum, taken_at: r.taken_at }))
}

/** One file as it was before any change; `existed` false means the theme had no such file (undo removes it). */
export interface ThemeBackup {
  filename: string
  existed: boolean
  content: string | null
  checksum: string
  size: number
  taken_at: string
}

export interface SiteStore {
  /** the page's storefront password for a store not yet public, encrypted; never returned to a browser */
  getPassword(siteId: string): Promise<string | null>
  setPassword(siteId: string, encrypted: string): Promise<void>
  deletePassword(siteId: string): Promise<void>
  /** the page's Shopify store, with its tokens encrypted */
  getShopify(siteId: string): Promise<ShopifyConnection | null>
  setShopify(siteId: string, c: ShopifyConnection): Promise<void>
  deleteShopify(siteId: string): Promise<void>
  /** copies of a theme's files taken before the Fixer changes anything; the first copy of a file is kept, never overwritten */
  getBackups(siteId: string, themeId: string): Promise<ThemeBackup[]>
  saveBackups(siteId: string, themeId: string, rows: ThemeBackup[]): Promise<void>
  createSite(site: Omit<SiteRow, "id" | "created_at">): Promise<SiteRow>
  findSite(tokenHash: string): Promise<SiteRow | null>
  addScan(siteId: string, scan: { scanned_at: string; score: number | null; label: string; result: unknown }): Promise<void>
  /** the newest scan with everything in it */
  latestScan(siteId: string): Promise<{ scanned_at: string; result: AuditResult } | null>
  /** the first scan, as the "before" */
  firstScan(siteId: string): Promise<(ScanSummary & { gaps: string[] }) | null>
  history(siteId: string): Promise<ScanSummary[]>
  setFixState(siteId: string, checkId: string, state: FixState): Promise<void>
  fixStates(siteId: string): Promise<Record<string, FixState>>
  createJob(siteId: string, checkId: string, prompt: string, extra?: Partial<Pick<AgentJob, "mode" | "idem" | "attempt" | "shop" | "logs">>): Promise<AgentJob>
  getJob(id: string): Promise<AgentJob | null>
  updateJob(id: string, fields: JobFields): Promise<void>
  /** Moves a job to a new state only if it is in one of `from` right now; null when another request got there first. */
  claimJob(id: string, from: JobStatus[], to: JobStatus, fields?: JobFields): Promise<AgentJob | null>
  latestJob(siteId: string, checkId: string): Promise<AgentJob | null>
  jobsSince(siteId: string, sinceIso: string): Promise<number>
  getContact(siteId: string): Promise<Contact | null>
  setContact(siteId: string, c: Contact): Promise<void>
  getProfile(siteId: string): Promise<Profile | null>
  setProfile(siteId: string, profile: Profile): Promise<void>
  /** A run is asked a question at a time, each in its own request: it starts, collects answers, then finishes. */
  startAskerRun(siteId: string, run: { ran_at: string; questions: string[] }): Promise<string>
  saveAskerAnswer(runId: string, idx: number, answer: Answered): Promise<void>
  askerRunState(siteId: string, runId: string): Promise<AskerRunState | null>
  finishAskerRun(runId: string, status: "done" | "failed", result: AskerResult | null): Promise<void>
  /** is a run of this site still going that started at or after this time */
  askerRunningSince(siteId: string, isoTime: string): Promise<boolean>
  /** the newest finished run */
  latestAskerRun(siteId: string): Promise<{ ran_at: string; result: AskerResult } | null>
  /** every finished run, oldest first, without the answers */
  askerHistory(siteId: string): Promise<AskerSummary[]>
  /** how many runs, finished or still going, for all sites, started at or after this time */
  askerRunsSince(isoTime: string): Promise<number>
}

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex")
export const newToken = () => randomBytes(24).toString("base64url")

// ---- memory (tests, and local trials) ------------------------------------------------------------

export function memoryStore(): SiteStore {
  const sites: SiteRow[] = []
  const jobs = new Map<string, AgentJob>()
  const scans = new Map<string, { scanned_at: string; score: number | null; label: string; result: AuditResult }[]>()
  const states = new Map<string, Record<string, FixState>>()
  const profiles = new Map<string, Profile>()
  const contacts = new Map<string, Contact>()
  const runs: { id: string; site: string; ran_at: string; status: "running" | "done" | "failed"; questions: string[]; result: AskerResult | null }[] = []
  const answers = new Map<string, Record<number, Answered>>()
  const shopify = new Map<string, ShopifyConnection>()
  const backups = new Map<string, ThemeBackup[]>()
  const passwords = new Map<string, string>()
  return {
    async getPassword(siteId) {
      return passwords.get(siteId) ?? null
    },
    async setPassword(siteId, enc) {
      passwords.set(siteId, enc)
    },
    async deletePassword(siteId) {
      passwords.delete(siteId)
    },
    async getShopify(siteId) {
      return shopify.get(siteId) ?? null
    },
    async setShopify(siteId, c) {
      shopify.set(siteId, c)
    },
    async deleteShopify(siteId) {
      shopify.delete(siteId)
    },
    async getBackups(siteId, themeId) {
      return backups.get(`${siteId}|${themeId}`) ?? []
    },
    async saveBackups(siteId, themeId, rows) {
      const key = `${siteId}|${themeId}`
      const have = backups.get(key) ?? []
      backups.set(key, [...have, ...rows.filter((r) => !have.some((h) => h.filename === r.filename))])
    },
    async createSite(site) {
      const row = { ...site, id: `site-${sites.length + 1}`, created_at: new Date().toISOString() }
      sites.push(row)
      return row
    },
    async findSite(hash) {
      return sites.find((s) => s.token_hash === hash) ?? null
    },
    async addScan(siteId, scan) {
      const list = scans.get(siteId) ?? []
      list.push({ ...scan, result: scan.result as AuditResult })
      scans.set(siteId, list)
    },
    async latestScan(siteId) {
      const last = scans.get(siteId)?.at(-1)
      return last ? { scanned_at: last.scanned_at, result: last.result } : null
    },
    async firstScan(siteId) {
      // the first look at the store itself: a check that only saw its password page is not a "before"
      const list = scans.get(siteId) ?? []
      const first = list.find((x) => !(x.result as { password_protected?: boolean }).password_protected) ?? list[0]
      return first ? { scanned_at: first.scanned_at, score: first.score, label: first.label, gaps: first.result.gaps } : null
    },
    async history(siteId) {
      return (scans.get(siteId) ?? []).map(({ scanned_at, score, label, result }) => ({ scanned_at, score, label, protected: Boolean((result as { password_protected?: boolean }).password_protected) }))
    },
    async setFixState(siteId, checkId, state) {
      states.set(siteId, { ...(states.get(siteId) ?? {}), [checkId]: state })
    },
    async fixStates(siteId) {
      return { ...(states.get(siteId) ?? {}) }
    },
    async createJob(siteId, checkId, prompt, extra = {}) {
      // the database has a unique index on (site, idem) for jobs that did not fail; keep the same rule here
      if (extra.idem && [...jobs.values()].some((j) => j.site_id === siteId && j.idem === extra.idem && j.status !== "failed")) throw new Error("duplicate job")
      const now = new Date().toISOString()
      const job: AgentJob = { id: `00000000-0000-4000-8000-${String(jobs.size + 1).padStart(12, "0")}`, site_id: siteId, check_id: checkId, status: "job_created", prompt, patch: "", summary: "", error: "", error_code: "", created_at: now, updated_at: now, finished_at: null, shop: "", mode: "mock", idem: "", attempt: 1, proposal: null, validation: null, logs: [], result: null, approved_at: null, ...extra }
      jobs.set(job.id, job)
      return job
    },
    async claimJob(id, from, to, fields = {}) {
      const j = jobs.get(id)
      if (!j || !from.includes(j.status)) return null
      Object.assign(j, fields, { status: to, updated_at: new Date().toISOString() })
      return { ...j }
    },
    async getJob(id) {
      return jobs.get(id) ?? null
    },
    async updateJob(id, fields) {
      const j = jobs.get(id)
      if (j) Object.assign(j, fields)
    },
    async latestJob(siteId, checkId) {
      return [...jobs.values()].reverse().filter((j) => j.site_id === siteId && j.check_id === checkId).sort((a, b) => b.created_at.localeCompare(a.created_at))[0] ?? null
    },
    async jobsSince(siteId, sinceIso) {
      return [...jobs.values()].filter((j) => j.site_id === siteId && j.created_at >= sinceIso).length
    },
    async getContact(siteId) {
      return contacts.get(siteId) ?? null
    },
    async setContact(siteId, c) {
      contacts.set(siteId, c)
    },
    async getProfile(siteId) {
      return profiles.get(siteId) ?? null
    },
    async setProfile(siteId, profile) {
      profiles.set(siteId, profile)
    },
    async startAskerRun(siteId, run) {
      const id = `run-${runs.length + 1}`
      runs.push({ id, site: siteId, ran_at: run.ran_at, status: "running", questions: run.questions, result: null })
      return id
    },
    async saveAskerAnswer(runId, idx, answer) {
      answers.set(runId, { ...(answers.get(runId) ?? {}), [idx]: answer })
    },
    async askerRunState(siteId, runId) {
      const r = runs.find((x) => x.id === runId && x.site === siteId)
      return r ? { id: r.id, status: r.status, ran_at: r.ran_at, questions: r.questions, answers: { ...(answers.get(runId) ?? {}) } } : null
    },
    async finishAskerRun(runId, status, result) {
      const r = runs.find((x) => x.id === runId)
      if (r) Object.assign(r, { status, result })
    },
    async askerRunningSince(siteId, isoTime) {
      return runs.some((r) => r.site === siteId && r.status === "running" && r.ran_at >= isoTime)
    },
    async latestAskerRun(siteId) {
      const last = runs.filter((r) => r.site === siteId && r.status === "done").at(-1)
      return last?.result ? { ran_at: last.ran_at, result: last.result } : null
    },
    async askerHistory(siteId) {
      return runs.filter((r) => r.site === siteId && r.status === "done" && r.result).map((r) => ({ ran_at: r.ran_at, asked: r.result!.asked, answered: r.result!.answered, named: r.result!.named }))
    },
    async askerRunsSince(isoTime) {
      return runs.filter((r) => r.status !== "failed" && r.ran_at >= isoTime).length
    },
  }
}

// ---- Supabase over its REST interface -------------------------------------------------------------

/** The storage said no. `detail` is safe to show: the status and PostgREST's error code, never the key. */
export class StoreError extends Error {
  constructor(message: string, readonly detail: string = "") {
    super(message)
  }
}

type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>

/** The tables are in supabase/schema.sql. `key` is the service role key: it stays on the server. */
export function supabaseStore(baseUrl: string, key: string, doFetch: FetchLike = fetch as unknown as FetchLike): SiteStore {
  const root = `${baseUrl.replace(/\/+$/, "")}/rest/v1`
  // The older service_role key is a JWT and is also sent as the bearer. The newer sb_secret_ keys are not JWTs: they
  // go in the apikey header alone, and the gateway turns them into the service role itself.
  const headers: Record<string, string> = { apikey: key, "content-type": "application/json" }
  if (!key.startsWith("sb_")) headers["authorization"] = `Bearer ${key}`
  const call = async (path: string, init: { method?: string; body?: unknown; prefer?: string } = {}) => {
    let res: Awaited<ReturnType<FetchLike>>
    let text: string
    try {
      res = await doFetch(`${root}/${path}`, {
        method: init.method ?? "GET",
        headers: { ...headers, ...(init.prefer ? { prefer: init.prefer } : {}) },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      })
      text = await res.text()
    } catch (err) {
      // the storage could not be reached at all (the name does not resolve, the connection is refused or times out):
      // say so with the system's error code only, never the address or the key
      const cause = (err as { cause?: { code?: unknown } } | null)?.cause?.code ?? (err as { name?: unknown } | null)?.name
      throw new StoreError("storage unreachable", `supabase unreachable ${String(cause ?? "error").replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 30)}`)
    }
    if (!res.ok) {
      let code = ""
      try {
        code = String((JSON.parse(text) as { code?: unknown }).code ?? "")
      } catch {
        /* not JSON */
      }
      throw new StoreError(`storage answered ${res.status}`, `supabase ${res.status}${code ? ` ${code.replace(/[^A-Za-z0-9_.-]/g, "").slice(0, 20)}` : ""}`)
    }
    if (!text) return null
    try {
      return JSON.parse(text)
    } catch {
      throw new StoreError("storage answered with something that is not data", `supabase ${res.status} not json`)
    }
  }
  const eq = (v: string) => encodeURIComponent(v)
  return {
    async createSite(site) {
      const rows = await call("sites", { method: "POST", body: site, prefer: "return=representation" })
      return (rows as SiteRow[])[0] as SiteRow
    },
    async findSite(hash) {
      const rows = (await call(`sites?token_hash=eq.${eq(hash)}&select=*&limit=1`)) as SiteRow[]
      return rows[0] ?? null
    },
    async addScan(siteId, scan) {
      await call("scans", { method: "POST", body: { site_id: siteId, ...scan }, prefer: "return=minimal" })
    },
    async latestScan(siteId) {
      const rows = (await call(`scans?site_id=eq.${eq(siteId)}&select=scanned_at,result&order=scanned_at.desc&limit=1`)) as { scanned_at: string; result: AuditResult }[]
      return rows[0] ?? null
    },
    async firstScan(siteId) {
      // the first look at the store itself: a check that only saw its password page is not a "before"
      const pick = "select=scanned_at,score,label,gaps:result->gaps&order=scanned_at.asc&limit=1"
      const real = (await call(`scans?site_id=eq.${eq(siteId)}&or=(result->>password_protected.is.null,result->>password_protected.neq.true)&${pick}`)) as (ScanSummary & { gaps: string[] })[]
      if (real[0]) return real[0]
      const any = (await call(`scans?site_id=eq.${eq(siteId)}&${pick}`)) as (ScanSummary & { gaps: string[] })[]
      return any[0] ?? null
    },
    async history(siteId) {
      const rows = (await call(`scans?site_id=eq.${eq(siteId)}&select=scanned_at,score,label,protected:result->password_protected&order=scanned_at.asc&limit=60`)) as (Omit<ScanSummary, "protected"> & { protected: unknown })[]
      return rows.map((r) => ({ ...r, protected: r.protected === true }))
    },
    async setFixState(siteId, checkId, state) {
      await call("fix_states?on_conflict=site_id,check_id", {
        method: "POST", body: { site_id: siteId, check_id: checkId, state, updated_at: new Date().toISOString() },
        prefer: "resolution=merge-duplicates,return=minimal",
      })
    },
    async fixStates(siteId) {
      const rows = (await call(`fix_states?site_id=eq.${eq(siteId)}&select=check_id,state`)) as { check_id: string; state: FixState }[]
      return Object.fromEntries(rows.map((r) => [r.check_id, r.state]))
    },
    async getPassword(siteId) {
      const rows = (await call(`storefront_passwords?site_id=eq.${eq(siteId)}&select=password_enc&limit=1`)) as { password_enc: string }[]
      return rows[0]?.password_enc ?? null
    },
    async setPassword(siteId, enc) {
      await call("storefront_passwords?on_conflict=site_id", {
        method: "POST", body: { site_id: siteId, password_enc: enc, saved_at: new Date().toISOString() }, prefer: "resolution=merge-duplicates,return=minimal",
      })
    },
    async deletePassword(siteId) {
      await call(`storefront_passwords?site_id=eq.${eq(siteId)}`, { method: "DELETE", prefer: "return=minimal" })
    },
    async getShopify(siteId) {
      const rows = (await call(`shopify_connections?site_id=eq.${eq(siteId)}&select=shop,access_enc,refresh_enc,scopes,expires_at,refresh_expires_at,connected_at&limit=1`)) as (Omit<ShopifyConnection, "scopes"> & { scopes: string })[]
      const r = rows[0]
      return r ? { ...r, scopes: r.scopes ? r.scopes.split(",") : [] } : null
    },
    async setShopify(siteId, c) {
      await call("shopify_connections?on_conflict=site_id", {
        method: "POST", body: { site_id: siteId, ...c, scopes: c.scopes.join(",") }, prefer: "resolution=merge-duplicates,return=minimal",
      })
    },
    async deleteShopify(siteId) {
      await call(`shopify_connections?site_id=eq.${eq(siteId)}`, { method: "DELETE", prefer: "return=minimal" })
    },
    async getBackups(siteId, themeId) {
      return (await call(`shopify_backups?site_id=eq.${eq(siteId)}&theme_id=eq.${eq(themeId)}&select=filename,existed,content,checksum,size,taken_at&order=filename`)) as ThemeBackup[]
    },
    async saveBackups(siteId, themeId, rows) {
      if (!rows.length) return
      // a file already saved keeps its first copy: ignore-duplicates, so a later backup never replaces the original
      await call("shopify_backups?on_conflict=site_id,theme_id,filename", {
        method: "POST", body: rows.map((r) => ({ site_id: siteId, theme_id: themeId, ...r })), prefer: "resolution=ignore-duplicates,return=minimal",
      })
    },
    async createJob(siteId, checkId, prompt, extra = {}) {
      const rows = (await call("agent_jobs", { method: "POST", body: { site_id: siteId, check_id: checkId, prompt, status: "job_created", ...extra }, prefer: "return=representation" })) as AgentJob[]
      return rows[0] as AgentJob
    },
    async claimJob(id, from, to, fields = {}) {
      const rows = (await call(`agent_jobs?id=eq.${eq(id)}&status=in.(${from.map((x) => eq(x)).join(",")})`, { method: "PATCH", body: { ...fields, status: to, updated_at: new Date().toISOString() }, prefer: "return=representation" })) as AgentJob[]
      return rows[0] ?? null
    },
    async getJob(id) {
      const rows = (await call(`agent_jobs?id=eq.${eq(id)}&select=*&limit=1`)) as AgentJob[]
      return rows[0] ?? null
    },
    async updateJob(id, fields) {
      await call(`agent_jobs?id=eq.${eq(id)}`, { method: "PATCH", body: fields, prefer: "return=minimal" })
    },
    async latestJob(siteId, checkId) {
      const rows = (await call(`agent_jobs?site_id=eq.${eq(siteId)}&check_id=eq.${eq(checkId)}&select=*&order=created_at.desc&limit=1`)) as AgentJob[]
      return rows[0] ?? null
    },
    async jobsSince(siteId, sinceIso) {
      const rows = (await call(`agent_jobs?site_id=eq.${eq(siteId)}&created_at=gte.${eq(sinceIso)}&select=id`)) as unknown[]
      return rows.length
    },
    async getContact(siteId) {
      const rows = (await call(`business_contacts?site_id=eq.${eq(siteId)}&select=phone,email,street,locality,region,postcode,country&limit=1`)) as Contact[]
      return rows[0] ?? null
    },
    async setContact(siteId, c) {
      await call("business_contacts?on_conflict=site_id", { method: "POST", body: { site_id: siteId, ...c, saved_at: new Date().toISOString() }, prefer: "resolution=merge-duplicates,return=minimal" })
    },
    async getProfile(siteId) {
      const rows = (await call(`profiles?site_id=eq.${eq(siteId)}&select=name,aliases,city,country,areas,categories&limit=1`)) as Profile[]
      return rows[0] ?? null
    },
    async setProfile(siteId, profile) {
      await call("profiles?on_conflict=site_id", {
        method: "POST", body: { site_id: siteId, ...profile, updated_at: new Date().toISOString() },
        prefer: "resolution=merge-duplicates,return=minimal",
      })
    },
    async startAskerRun(siteId, run) {
      const rows = (await call("asker_runs", {
        method: "POST", prefer: "return=representation",
        body: { site_id: siteId, ran_at: run.ran_at, status: "running", asked: run.questions.length, answered: 0, named: 0, result: { questions: run.questions } },
      })) as { id: string }[]
      return (rows[0] as { id: string }).id
    },
    async saveAskerAnswer(runId, idx, a) {
      await call("asker_answers?on_conflict=run_id,idx", { method: "POST", body: { run_id: runId, idx, answer: a.answer, named: a.named, failed: a.failed, error: a.error }, prefer: "resolution=merge-duplicates,return=minimal" })
    },
    async askerRunState(siteId, runId) {
      const runs = (await call(`asker_runs?id=eq.${eq(runId)}&site_id=eq.${eq(siteId)}&select=id,status,ran_at,result&limit=1`)) as { id: string; status: AskerRunState["status"]; ran_at: string; result: { questions?: string[] } }[]
      const r = runs[0]
      if (!r) return null
      const rows = (await call(`asker_answers?run_id=eq.${eq(runId)}&select=idx,answer,named,failed,error`)) as (Answered & { idx: number })[]
      return { id: r.id, status: r.status, ran_at: r.ran_at, questions: r.result?.questions ?? [], answers: Object.fromEntries(rows.map(({ idx, ...a }) => [idx, a])) }
    },
    async finishAskerRun(runId, status, result) {
      await call(`asker_runs?id=eq.${eq(runId)}`, {
        method: "PATCH", prefer: "return=minimal",
        body: result ? { status, asked: result.asked, answered: result.answered, named: result.named, model: result.model, result } : { status },
      })
    },
    async askerRunningSince(siteId, isoTime) {
      const rows = (await call(`asker_runs?site_id=eq.${eq(siteId)}&status=eq.running&ran_at=gte.${eq(isoTime)}&select=id&limit=1`)) as unknown[]
      return rows.length > 0
    },
    async latestAskerRun(siteId) {
      const rows = (await call(`asker_runs?site_id=eq.${eq(siteId)}&status=eq.done&select=ran_at,result&order=ran_at.desc&limit=1`)) as { ran_at: string; result: AskerResult }[]
      return rows[0] ?? null
    },
    async askerHistory(siteId) {
      return (await call(`asker_runs?site_id=eq.${eq(siteId)}&status=eq.done&select=ran_at,asked,answered,named&order=ran_at.asc&limit=60`)) as AskerSummary[]
    },
    async askerRunsSince(isoTime) {
      const rows = (await call(`asker_runs?status=in.(running,done)&ran_at=gte.${eq(isoTime)}&select=id&limit=100`)) as unknown[]
      return rows.length
    },
  }
}

/** Supabase when both settings are present, otherwise nothing (the page then falls back to a plain check). */
export function storeFromEnv(env: Record<string, string | undefined> = process.env): SiteStore | null {
  const url = env["SUPABASE_URL"]
  const key = env["SUPABASE_SERVICE_ROLE_KEY"]
  return url && key ? supabaseStore(url, key) : null
}

export { shopifyFromEnv }

// ---- the service -----------------------------------------------------------------------------------

export interface SiteRequest {
  action: unknown
  url?: unknown
  platform?: unknown
  token?: unknown
  check_id?: unknown
  state?: unknown
  profile?: unknown
  run?: unknown
  i?: unknown
  shop?: unknown
  theme_id?: unknown
  contact?: unknown
  what?: unknown
  answers?: unknown
  pages?: unknown
  job_id?: unknown
  consent?: unknown
  agent_key?: unknown
  files?: unknown
  approve?: unknown
  proposal_hash?: unknown
  scenario?: unknown
  patch?: unknown
  summary?: unknown
  error?: unknown
  password?: unknown
  client: string
}

export interface SiteDeps extends Deps {
  store?: SiteStore | null
  createLimiter?: Limiter
  rescanLimiter?: Limiter
  token?: () => string
  /** the AI that answers shoppers' questions; without it the Asker is off */
  asker?: AskProvider | null
  /** hours a page must wait between two runs, and how many runs all pages together may start in 24 hours */
  askerLimits?: { perSiteHours: number; dailyRuns: number }
  /** how long one question, or the reading of the answers, may take before it counts as failed */
  askerStepMs?: number
  /** the GitHub Actions agent that writes theme fixes as patches; without it the page offers nothing of the kind */
  agent?: AgentConfig | null
  /** the mock Fixer (FIXER_MODE=mock): an in-memory store, a recording dispatcher and a fake agent. Never set in production. */
  fixer?: { world: MockWorld } | null
  /** how many Fixer jobs one page may start in 24 hours, and how many attempts one scan may have; defaults 3 and 3 */
  fixerLimits?: { perDay: number; attempts: number }
  /** why the Fixer is off, shown to the owner of the server and never a secret */
  fixerReason?: string
  /** how GitHub is called; tests give their own */
  agentFetch?: (url: string, init: RequestInit) => Promise<{ status: number }>
  /** connecting a Shopify store; without it the page offers nothing of the kind */
  shopify?: ShopifyConfig | null
  /** how the store's Admin API is called; tests give their own */
  shopifyFetch?: FetchJson
  /** 32 random bytes that encrypt what must be kept secret (a storefront password); without it passwords are not accepted */
  secretKey?: string
  /** how often a password may be tried, so the service cannot be used to guess a store's password */
  passwordLimiter?: Limiter
}

/**
 * The page's own Shopify store, when it is known: the address the page was made from if that is a myshopify.com address
 * (true for every page, old or new), else the one the latest check found in the page.
 */
function knownShop(host: string, result: unknown): string {
  return shopifyDomainOf(host, "") || (result as { shopify_domain?: string } | undefined)?.shopify_domain || ""
}

const defaultCreate = new MemoryLimiter(5, 60 * 60_000)
const defaultRescan = new MemoryLimiter(6, 10 * 60_000)
const defaultPassword = new MemoryLimiter(5, 10 * 60_000)

/** A password the owner typed: text, not empty, one line. */
function cleanPassword(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 && v.length <= 200 && !/[\u0000-\u001f\u007f]/.test(v) ? v : null
}

type Scan = { scanned_at: string; result: AuditResult }

/** The score of the newest scan made at or before this time (the first scan when there is none that early). */
function scoreAt(scans: ScanSummary[], time: string): number | null {
  const at = new Date(time).getTime()
  const before = scans.filter((s) => new Date(s.scanned_at).getTime() <= at)
  return (before.at(-1) ?? scans[0])?.score ?? null
}

/** Copies the files before anything is changed; a file already copied keeps its first copy. Returns a failure when a file cannot be copied safely. */
async function backUp(store: SiteStore, siteId: string, themeId: string, files: ThemeFile[]): Promise<ApiResponse | null> {
  const taken = new Date().toISOString()
  const have = new Set((await store.getBackups(siteId, themeId)).map((b) => b.filename))
  const rows: ThemeBackup[] = WATCHED.filter((n) => !have.has(n)).map((n) => {
    const f = files.find((x) => x.filename === n)
    return { filename: n, existed: Boolean(f), content: f?.content ?? null, checksum: f?.checksum ?? "", size: f?.size ?? 0, taken_at: taken }
  })
  // a file that is not text cannot be copied back exactly: say so instead of keeping half a copy
  if (rows.some((r) => r.existed && r.content === null)) return fail(422, "not_text", "A file in this theme is not plain text, so it cannot be backed up safely.")
  await store.saveBackups(siteId, themeId, rows)
  return null
}

/** What the page needs. The raw requests made during the scan and the prepared code are left out of `latest`. */
async function viewOf(store: SiteStore, site: SiteRow, scan: Scan, asking: { on: boolean; hours: number; shopify?: boolean; passwords?: boolean } = { on: false, hours: 12 }) {
  const [first, history, states, profile, askerRun, askerHistory, connection, savedPassword, contact] = await Promise.all([
    store.firstScan(site.id), store.history(site.id), store.fixStates(site.id),
    store.getProfile(site.id), store.latestAskerRun(site.id), store.askerHistory(site.id),
    // a page must open even if the table for connections is not there yet
    store.getShopify(site.id).catch(() => null),
    store.getPassword(site.id).catch(() => null),
    store.getContact(site.id).catch(() => null),
  ])
  const { fetches: _fetches, fix_drafts: drafts, profile_hint: hint, site_summary: _summary, llms_draft: llms, platform_guess: guess, ...latest } = scan.result as AuditResult & {
    fix_drafts?: Record<string, Record<string, unknown>>
    profile_hint?: { name: string; city: string; country: string; areas: string[] }
    site_summary?: unknown
    llms_draft?: string
    platform_guess?: string
  }
  const passing = new Set(latest.checks.filter((c) => c.result === "pass").map((c) => c.id))
  // what the client said, else what the pages show; the score does not depend on it, the tutorials and packages do
  const platform = site.platform || (scan.result as { platform?: string }).platform || guess || ""
  const guides: Record<string, Guide> = {}
  for (const fix of latest.fixes) {
    if (fix.status === "platform_held") continue
    const g = buildGuide(fix.check_id, platform, drafts?.[fix.check_id])
    if (g) guides[fix.check_id] = g
  }
  return {
    site: { host: site.host, url: site.url, platform: site.platform, platform_used: platform, name: site.name, created_at: site.created_at },
    latest,
    baseline: first,
    // the checks that read the store itself; those that only saw a password page are left out of the comparison
    history: history.some((h) => !h.protected) ? history.filter((h) => !h.protected) : history,
    states,
    // gaps in the first scan that now pass: found by the check itself, whoever did the work
    done: (first?.gaps ?? []).filter((id) => passing.has(id)),
    guides,
    // the Shopify store connected to this page, if any: never its tokens
    // `suggested` is the store's own address, known from the page that was asked for: connecting needs no typing when it is there
    contact,
    shopify: { enabled: Boolean(asking.shopify), connected: publicConnection(connection), suggested: knownShop(site.host, scan.result) },
    // a store behind its password: whether the latest check only saw the password page, and whether a password is saved (never the password)
    storefront: { enabled: Boolean(asking.passwords), protected: Boolean((scan.result as { password_protected?: boolean }).password_protected), saved: Boolean(savedPassword) },
    // what the Fixer can hand over per item when no access is given: a package to install by hand, or why there is none
    packages: packagesFor(platform, drafts, latest.fixes, llms, latest.checks),
    hint: hint ?? null,
    asker: {
      enabled: asking.on, perSiteHours: asking.hours, profile,
      latest: askerRun ? { ran_at: askerRun.ran_at, ...askerRun.result } : null,
      // each time we asked, with the score the website had then, so the two can be read side by side
      history: askerHistory.map((h) => ({ ...h, audit_score: scoreAt(history, h.ran_at) })),
    },
  }
}

export async function handleSite(req: SiteRequest, deps: SiteDeps = {}): Promise<ApiResponse> {
  const store = deps.store
  if (!store) return fail(503, "storage_off", "Saving a page for your website is not switched on yet.")
  const now = deps.now ?? Date.now
  const asking = { on: Boolean(deps.asker), hours: deps.askerLimits?.perSiteHours ?? 12, shopify: Boolean(deps.shopify), passwords: Boolean(deps.secretKey) }
  try {
    if (req.action === "create") {
      const parsed = parseAddress(req.url)
      if (!parsed.ok) return fail(400, "bad_address", parsed.message)
      const platformRaw = typeof req.platform === "string" ? req.platform.toLowerCase() : ""
      if (platformRaw && !(PLATFORMS as readonly string[]).includes(platformRaw)) return fail(400, "bad_platform", "Choose a platform from the list.")
      const platform = platformRaw === "other" ? "" : platformRaw
      const taken = (deps.createLimiter ?? defaultCreate).take(req.client, now())
      if (!taken.ok) return fail(429, "too_many", "Too many pages from your address. Try again later.", { "retry-after": String(taken.retryAfterSeconds) })
      let password: string | undefined
      if (req.password !== undefined && req.password !== "") {
        if (!deps.secretKey) return fail(503, "password_off", "Reading a store behind a password is not switched on yet.")
        if (platformRaw && platformRaw !== "shopify") return fail(400, "not_supported", "A store password is only for Shopify stores.")
        password = cleanPassword(req.password) ?? undefined
        if (!password) return fail(400, "bad_password", "Enter the store's password.")
        const tried = (deps.passwordLimiter ?? defaultPassword).take(`pw:${req.client}`, now())
        if (!tried.ok) return fail(429, "too_many", "Too many password tries. Wait a few minutes.", { "retry-after": String(tried.retryAfterSeconds) })
      }
      const scanned = await scanAddress(parsed, platform, deps, { password })
      if (!scanned.ok) return scanned.response
      const token = (deps.token ?? newToken)()
      const site = await store.createSite({ token_hash: hashToken(token), url: parsed.baseUrl, host: parsed.host, platform, name: parsed.host })
      if (password && scanned.password === "used" && deps.secretKey) await store.setPassword(site.id, encryptToken(deps.secretKey, password))
      await store.addScan(site.id, { scanned_at: scanned.result.scanned_at, score: scanned.result.score, label: scanned.result.label, result: scanned.result })
      return { status: 200, body: { token, ...(await viewOf(store, site, { scanned_at: scanned.result.scanned_at, result: scanned.result }, asking)) } }
    }

    // The GitHub job proves itself with the agent key, not an owner's page token. It may only fetch the files of one job and
    // write that job's patch back; it can reach nothing else.
    if (req.action === "agent_pull" || req.action === "agent_push") {
      if (!deps.agent || !keyOk(req.agent_key, deps.agent.key)) return fail(403, "forbidden", "Not allowed.")
      const job = typeof req.job_id === "string" && /^[0-9a-f-]{36}$/.test(req.job_id) ? await store.getJob(req.job_id) : null
      if (!job || job.mode !== "production") return fail(404, "not_found", "No such job.")
      const access = deps.shopify ? await accessTokenFor(deps.shopify, store, job.site_id).catch(() => null) : null
      if (req.action === "agent_pull") {
        // only one pull can win: the job moves agent_started -> analyzing exactly once
        const j = await store.claimJob(job.id, ["agent_started"], "analyzing", { logs: [...job.logs, logLine("analyzing", "The agent picked up the job and is reading the theme.")] })
        if (!j) return fail(409, "not_queued", "This job already started.")
        if (!access) {
          await failJob(store, j, "not_connected", "The Shopify store is not connected.")
          return fail(409, "not_connected", "Connect the Shopify store first.")
        }
        try {
          const read = await shopifyThemePort({ ...access, fetch: deps.shopifyFetch }).readLive(ONLY_FOR[job.check_id])
          return { status: 200, body: { prompt: job.prompt, files: read.files } }
        } catch {
          await failJob(store, j, "read_failed", "The theme could not be read.")
          return fail(409, "no_theme", "The live theme could not be read.")
        }
      }
      if (job.status !== "analyzing") return fail(409, "not_running", "This job is not running.")
      const failedText = typeof req.error === "string" ? req.error.slice(0, 300) : ""
      if (failedText) {
        await failJob(store, job, "agent_failed", failedText)
        return { status: 200, body: { ok: true } }
      }
      const sent = Array.isArray(req.files) ? (req.files as { filename?: unknown; content?: unknown }[]).filter((f) => typeof f?.filename === "string" && typeof f?.content === "string").slice(0, 50) : []
      let changes: ChangedFile[] = []
      if (sent.length) {
        if (!access) {
          await failJob(store, job, "not_connected", "The Shopify store is not connected.")
          return { status: 200, body: { ok: true } }
        }
        try {
          const before = await shopifyThemePort({ ...access, fetch: deps.shopifyFetch }).readLive()
          const had = new Map(before.files.map((f) => [f.filename, f.content]))
          changes = sent.map((f) => ({ filename: f.filename as string, before: had.get(f.filename as string) ?? "", after: f.content as string }))
        } catch {
          await failJob(store, job, "read_failed", "The theme could not be read to compare the change.")
          return { status: 200, body: { ok: true } }
        }
      }
      await finishProposal(store, job, changes, typeof req.summary === "string" ? req.summary : "")
      return { status: 200, body: { ok: true } }
    }

    if (typeof req.token !== "string" || req.token.length < 20 || req.token.length > 200) return fail(404, "not_found", "This page does not exist.")
    const hash = hashToken(req.token)
    const site = await store.findSite(hash)
    if (!site) return fail(404, "not_found", "This page does not exist.")

    if (req.action === "get") {
      const scan = await store.latestScan(site.id)
      if (!scan) return fail(404, "not_found", "This page does not exist.")
      return { status: 200, body: await viewOf(store, site, scan, asking) }
    }
    if (req.action === "rescan") {
      const taken = (deps.rescanLimiter ?? defaultRescan).take(hash, now())
      if (!taken.ok) return fail(429, "too_many", "You checked a moment ago. Try again in a few minutes.", { "retry-after": String(taken.retryAfterSeconds) })
      // a store behind its password is read with the password the owner saved
      let saved: string | undefined
      const sealedPassword = deps.secretKey ? await store.getPassword(site.id).catch(() => null) : null
      if (sealedPassword && deps.secretKey) {
        try {
          saved = decryptToken(deps.secretKey, sealedPassword)
        } catch {
          saved = undefined
        }
      }
      const scanned = await scanAddress({ baseUrl: site.url, host: site.host }, site.platform, deps, { password: saved })
      if (!scanned.ok) {
        if (scanned.response.body["error"] === "password_wrong") {
          await store.deletePassword(site.id)
          return fail(409, "password_changed", "The saved password no longer works. Enter the new one.")
        }
        return scanned.response
      }
      await store.addScan(site.id, { scanned_at: scanned.result.scanned_at, score: scanned.result.score, label: scanned.result.label, result: scanned.result })
      return { status: 200, body: await viewOf(store, site, { scanned_at: scanned.result.scanned_at, result: scanned.result }, asking) }
    }
    if (req.action === "password_set") {
      if (!deps.secretKey) return fail(503, "password_off", "Reading a store behind a password is not switched on yet.")
      const password = cleanPassword(req.password)
      if (!password) return fail(400, "bad_password", "Enter the store's password.")
      const last = await store.latestScan(site.id)
      if ((site.platform || (last?.result as { platform?: string } | undefined)?.platform || "") !== "shopify") return fail(400, "not_supported", "A store password is only for Shopify stores.")
      const limiter = deps.passwordLimiter ?? defaultPassword
      const tried = limiter.take(`pw:${hash}`, now())
      if (!tried.ok) return fail(429, "too_many", "Too many password tries. Wait a few minutes.", { "retry-after": String(tried.retryAfterSeconds) })
      const byClient = limiter.take(`pw:${req.client}`, now())
      if (!byClient.ok) return fail(429, "too_many", "Too many password tries. Wait a few minutes.", { "retry-after": String(byClient.retryAfterSeconds) })
      const scanned = await scanAddress({ baseUrl: site.url, host: site.host }, site.platform, deps, { password })
      if (!scanned.ok) return scanned.response
      if (scanned.password === "used") await store.setPassword(site.id, encryptToken(deps.secretKey, password))
      await store.addScan(site.id, { scanned_at: scanned.result.scanned_at, score: scanned.result.score, label: scanned.result.label, result: scanned.result })
      return { status: 200, body: await viewOf(store, site, { scanned_at: scanned.result.scanned_at, result: scanned.result }, asking) }
    }
    if (req.action === "password_clear") {
      await store.deletePassword(site.id)
      const scan = await store.latestScan(site.id)
      if (!scan) return fail(404, "not_found", "This page does not exist.")
      return { status: 200, body: await viewOf(store, site, scan, asking) }
    }
    if (req.action === "fix") {
      if (typeof req.check_id !== "string" || !BY_ID[req.check_id]) return fail(400, "bad_check", "Unknown item.")
      if (typeof req.state !== "string" || !(FIX_STATES as readonly string[]).includes(req.state)) return fail(400, "bad_state", "Unknown choice.")
      await store.setFixState(site.id, req.check_id, req.state as FixState)
      const scan = await store.latestScan(site.id)
      if (!scan) return fail(404, "not_found", "This page does not exist.")
      return { status: 200, body: await viewOf(store, site, scan, asking) }
    }
    if (req.action === "shopify_connect") {
      if (!deps.shopify) return fail(503, "shopify_off", "Connecting a Shopify store is not switched on yet.")
      // without an address typed, the page's own store is used
      const last = await store.latestScan(site.id)
      const suggested = knownShop(site.host, last?.result)
      const started = connectStart(deps.shopify, site.id, req.shop === undefined || req.shop === "" ? suggested : req.shop)
      if (!started.ok) return fail(400, started.error, started.message)
      return { status: 200, body: { url: started.url } }
    }
    if (req.action === "shopify_themes" || req.action === "shopify_backup") {
      if (!deps.shopify) return fail(503, "shopify_off", "Connecting a Shopify store is not switched on yet.")
      const access = await accessTokenFor(deps.shopify, store, site.id).catch(() => null)
      if (!access) return fail(409, "not_connected", "Connect the Shopify store first.")
      const admin = { ...access, fetch: deps.shopifyFetch }
      const wanted = typeof req.theme_id === "string" ? req.theme_id : ""
      try {
        const themes = await listThemes(admin)
        if (req.action === "shopify_themes" && !wanted) return { status: 200, body: { themes } }
        const theme = themes.find((t) => t.id === wanted)
        if (!theme) return fail(404, "no_theme", "That theme is not in the store.")
        const files = await readFiles(admin, theme.id, WATCHED)
        const inspection = inspectFiles(files)
        if (req.action === "shopify_themes") return { status: 200, body: { themes, theme, inspection, backup: summarize(await store.getBackups(site.id, theme.id)), embed: await embedStateOf(admin, theme.id).catch(() => "unknown" as const) } }
        const nope = await backUp(store, site.id, theme.id, files)
        if (nope) return nope
        return { status: 200, body: { themes, theme, inspection, backup: summarize(await store.getBackups(site.id, theme.id)) } }
      } catch (err) {
        if (err instanceof AdminError) return fail(err.code === "unauthorized" ? 409 : err.code === "no_permission" ? 403 : 502, err.code === "unauthorized" ? "reconnect" : err.code === "no_permission" ? "no_permission" : "shopify_error", err.message)
        throw err
      }
    }
    if (req.action === "shopify_apply") {
      if (!deps.shopify) return fail(503, "shopify_off", "Connecting a Shopify store is not switched on yet.")
      const access = await accessTokenFor(deps.shopify, store, site.id).catch(() => null)
      if (!access) return fail(409, "not_connected", "Connect the Shopify store first.")
      const admin = { ...access, fetch: deps.shopifyFetch }
      const what = req.what
      if (what !== "business_card" && what !== "content_signals") return fail(400, "bad_item", "Unknown item.")
      const scan = await store.latestScan(site.id)
      if (!scan) return fail(404, "not_found", "This page does not exist.")
      const r = scan.result as AuditResult & { fix_drafts?: Record<string, Record<string, unknown>>; llms_draft?: string; platform_guess?: string; platform?: string }
      const platform = site.platform || r.platform || r.platform_guess || ""
      const all = packagesFor(platform, r.fix_drafts, r.fixes, r.llms_draft)
      const made = what === "business_card" ? (all["organization_completeness"] ?? all["jsonld_organization"]) : all["content_signals"]
      if (!made || !made.ready) return fail(409, "nothing_to_apply", "There is nothing to put into the theme for this item.")
      try {
        const themes = await listThemes(admin)
        const theme = themes.find((t) => t.id === req.theme_id)
        if (!theme) return fail(404, "no_theme", "That theme is not in the store.")
        // the live theme is never written to: the owner looks at the copy and publishes it when it looks right
        if (theme.role === "MAIN") return fail(403, "live_theme", "This is the live theme. Choose a copy that is not live.")
        const before = await readFiles(admin, theme.id, WATCHED)
        const plan = planApply(made.package as BusinessCardPackage, before, req.answers)
        if (!plan.ok) return fail(409, plan.error, plan.message)
        const nope = await backUp(store, site.id, theme.id, before)
        if (nope) return nope
        const applied = await applyPlan(admin, theme.id, plan.steps)
        const after = await readFiles(admin, theme.id, WATCHED)
        return { status: 200, body: { themes, theme, inspection: inspectFiles(after), backup: summarize(await store.getBackups(site.id, theme.id)), applied: { what, ...applied } } }
      } catch (err) {
        if (err instanceof AdminError) return fail(err.code === "unauthorized" ? 409 : err.code === "no_permission" ? 403 : 502, err.code === "unauthorized" ? "reconnect" : err.code === "no_permission" ? "no_permission" : "shopify_error", err.message)
        throw err
      }
    }
    if (req.action === "contact_set") {
      let contact: Contact
      try {
        contact = validateContact(req.contact)
      } catch (err) {
        if (err instanceof ContactError) return fail(400, "bad_contact", err.message)
        throw err
      }
      await store.setContact(site.id, contact)
      const scan = await store.latestScan(site.id)
      if (!scan) return fail(404, "not_found", "This page does not exist.")
      return { status: 200, body: await viewOf(store, site, scan, asking) }
    }
    if (req.action === "shopify_shop_contact") {
      if (!deps.shopify) return fail(503, "shopify_off", "Connecting a Shopify store is not switched on yet.")
      const access = await accessTokenFor(deps.shopify, store, site.id).catch(() => null)
      if (!access) return fail(409, "not_connected", "Connect the Shopify store first.")
      // a store that will not tell is not an error: the owner types it instead
      const contact = await readShopContact({ ...access, fetch: deps.shopifyFetch }).catch((): Record<string, string> => ({}))
      return { status: 200, body: { contact } }
    }
    if (req.action === "shopify_card" || req.action === "shopify_publish_card" || req.action === "shopify_unpublish_card") {
      if (!deps.shopify) return fail(503, "shopify_off", "Connecting a Shopify store is not switched on yet.")
      const access = await accessTokenFor(deps.shopify, store, site.id).catch(() => null)
      if (!access) return fail(409, "not_connected", "Connect the Shopify store first.")
      const admin = { ...access, fetch: deps.shopifyFetch }
      const scan = await store.latestScan(site.id)
      if (!scan) return fail(404, "not_found", "This page does not exist.")
      try {
        let jsonld: Record<string, unknown> | null = null
        let published: { verified: boolean; bytes: number } | null = null
        let removed: { removed: boolean } | null = null
        if (req.action === "shopify_publish_card") {
          const r = scan.result as AuditResult & { fix_drafts?: Record<string, Record<string, unknown>>; llms_draft?: string; platform_guess?: string; platform?: string }
          const platform = site.platform || r.platform || r.platform_guess || ""
          const all = packagesFor(platform, r.fix_drafts, r.fixes, r.llms_draft)
          const made = all["organization_completeness"] ?? all["jsonld_organization"]
          const found = made && made.ready ? made.package.jsonld : undefined
          // keep what is already in the store, add what the Fixer found now, then what the owner typed: the owner's words win
          const before = await readCard(admin)
          const base = { ...(before ?? {}), ...(found ?? {}) }
          const contact = await store.getContact(site.id)
          if (!found && !before && !contact) return fail(409, "nothing_to_apply", "There is nothing to publish yet. Add your contact details first.")
          jsonld = withContact(Object.keys(base).length ? base : { "@context": "https://schema.org", "@type": "Organization", name: site.name || site.host, url: site.url }, contact)
          published = await publishCard(admin, jsonld)
        } else if (req.action === "shopify_unpublish_card") {
          removed = await removeCard(admin)
        }
        const card = await readCard(admin)
        const themes = await listThemes(admin)
        const live = themes.find((t) => t.role === "MAIN")
        const embed = live ? await embedStateOf(admin, live.id).catch(() => "unknown" as const) : "unknown"
        return { status: 200, body: { saved: card !== null, has_contact: Boolean(card && (card["contactPoint"] || card["address"])), published, removed, embed, activate_url: activateUrl(access.shop, deps.shopify.clientId) } }
      } catch (err) {
        if (err instanceof AdminError) return fail(err.code === "unauthorized" ? 409 : err.code === "no_permission" ? 403 : 502, err.code === "unauthorized" ? "reconnect" : err.code === "no_permission" ? "no_permission" : "shopify_error", err.message)
        throw err
      }
    }
    if (req.action === "shopify_tags" || req.action === "shopify_publish_tags" || req.action === "shopify_unpublish_tags") {
      if (!deps.shopify) return fail(503, "shopify_off", "Connecting a Shopify store is not switched on yet.")
      const access = await accessTokenFor(deps.shopify, store, site.id).catch(() => null)
      if (!access) return fail(409, "not_connected", "Connect the Shopify store first.")
      const admin = { ...access, fetch: deps.shopifyFetch }
      const scan = await store.latestScan(site.id)
      if (!scan) return fail(404, "not_found", "This page does not exist.")
      try {
        const want = wantedTags((scan.result as AuditResult).checks as { id: string; result?: string; evidence?: string }[])
        let verified: boolean | null = null
        let removed: boolean | null = null
        if (req.action === "shopify_publish_tags") {
          const saved = await readTags(admin)
          if (!anyTag(want) && !saved) return fail(409, "nothing_to_apply", "Nothing is missing, so there is nothing to add.")
          verified = (await publishTags(admin, want)).verified
        } else if (req.action === "shopify_unpublish_tags") {
          removed = (await removeTags(admin)).removed
        }
        const tags = await readTags(admin)
        const themes = await listThemes(admin)
        const live = themes.find((t) => t.role === "MAIN")
        const embed = live ? await embedStateOf(admin, live.id, TAGS_HANDLE).catch(() => "unknown" as const) : "unknown"
        return { status: 200, body: { saved: tags !== null, tags, want, verified, removed, embed, activate_url: activateUrl(access.shop, deps.shopify.clientId, TAGS_HANDLE) } }
      } catch (err) {
        if (err instanceof AdminError) return fail(err.code === "unauthorized" ? 409 : err.code === "no_permission" ? 403 : 502, err.code === "unauthorized" ? "reconnect" : err.code === "no_permission" ? "no_permission" : "shopify_error", err.message)
        throw err
      }
    }
    if (req.action === "shopify_pages" || req.action === "shopify_pages_publish" || req.action === "shopify_pages_undo") {
      if (!deps.shopify) return fail(503, "shopify_off", "Connecting a Shopify store is not switched on yet.")
      const access = await accessTokenFor(deps.shopify, store, site.id).catch(() => null)
      if (!access) return fail(409, "not_connected", "Connect the Shopify store first.")
      const admin = { ...access, fetch: deps.shopifyFetch }
      const scan = await store.latestScan(site.id)
      if (!scan) return fail(404, "not_found", "This page does not exist.")
      try {
        const sent = (typeof req.pages === "object" && req.pages !== null ? req.pages : {}) as Record<string, unknown>
        let done: PageKind[] = []
        let verified: boolean | null = null
        let restored: PageKind[] = []
        if (req.action === "shopify_pages_publish") {
          const texts: Partial<Record<PageKind, string>> = {}
          for (const k of PAGE_KINDS) if (typeof sent[k] === "string") texts[k] = (sent[k] as string).slice(0, 20000)
          if (!Object.values(texts).some((t) => t && t.trim())) return fail(400, "bad_request", "Write the text of at least one page first.")
          const r = await publishPages(admin, texts)
          done = r.done
          verified = r.verified
        } else if (req.action === "shopify_pages_undo") {
          restored = (await undoPages(admin)).restored
        }
        const now = await readPages(admin)
        const { memory } = await readMemory(admin)
        const r = scan.result as AuditResult & { fix_drafts?: Record<string, Record<string, unknown>>; llms_draft?: string; platform_guess?: string; platform?: string }
        const made = packagesFor(site.platform || r.platform || r.platform_guess || "", r.fix_drafts, r.fixes, r.llms_draft)
        const pk = made["organization_completeness"] ?? made["jsonld_organization"]
        const ld = pk && pk.ready ? pk.package.jsonld : undefined
        const drafts = draftPages({ name: String(ld?.["name"] ?? site.name ?? site.host), description: typeof ld?.["description"] === "string" ? (ld["description"] as string) : undefined, contact: await store.getContact(site.id) })
        const pages = Object.fromEntries(PAGE_KINDS.map((k) => [k, { exists: now[k] !== null, published: now[k]?.published === true, chars: now[k] ? plainLength(textOf(now[k]!.body)) : 0, text: now[k] ? textOf(now[k]!.body) : "", made_by_airtime: memory[k] !== undefined }]))
        return { status: 200, body: { pages, drafts, done, verified, restored, shop: access.shop } }
      } catch (err) {
        if (err instanceof PageError) return fail(400, err.code, err.message)
        if (err instanceof AdminError) return fail(err.code === "unauthorized" ? 409 : err.code === "no_permission" ? 403 : 502, err.code === "unauthorized" ? "reconnect" : err.code === "no_permission" ? "no_permission" : "shopify_error", err.message)
        throw err
      }
    }
    if (req.action === "agent_start" || req.action === "agent_status" || req.action === "agent_retry" || req.action === "agent_approve" || req.action === "agent_discard") {
      const mode: FixerMode = deps.agent ? "production" : deps.fixer ? "mock" : "off"
      if (mode === "off") return fail(503, "agent_off", deps.fixerReason || "The Fixer agent is not switched on yet.")
      const checkId = typeof req.check_id === "string" ? req.check_id : ""
      const scan = await store.latestScan(site.id)
      if (!scan) return fail(404, "not_found", "This page does not exist.")
      // a failure to simulate is only ever read in mock mode
      const scenario: MockScenario = mode === "mock" && isScenario(req.scenario) ? req.scenario : "success"
      const tag = mode === "mock" ? "mock: " : ""
      const ports = async (): Promise<ThemePort | null> => {
        if (mode === "mock") return deps.fixer!.world.shopify.port(scenario)
        const access = deps.shopify ? await accessTokenFor(deps.shopify, store, site.id).catch(() => null) : null
        return access ? shopifyThemePort({ ...access, fetch: deps.shopifyFetch }) : null
      }
      const reply = (j: AgentJob | null, extra: Record<string, unknown> = {}) => ({ status: 200, body: { mode, job: jobView(j), ...extra } })
      if (req.action === "agent_status") return reply(await store.latestJob(site.id, checkId))

      // Throwing a proposal away: only while nothing has been written to the store. It is a failed job with its own code, which does not count as an attempt.
      if (req.action === "agent_discard") {
        const job = await store.latestJob(site.id, checkId)
        if (!job) return fail(404, "no_job", "There is nothing to discard.")
        if (job.status !== "awaiting_approval" && job.status !== "ready_to_apply") return fail(409, "not_discardable", `A job that is ${job.status} cannot be discarded.`)
        return reply(await failJob(store, job, "discarded", "Discarded by you. Nothing was changed in your store."))
      }

      if (req.action === "agent_approve") {
        const job = await store.latestJob(site.id, checkId)
        if (!job || !job.proposal) return fail(404, "no_proposal", "There is no proposed change to approve.")
        if (req.approve !== true) return fail(400, "approve", "Approve the change explicitly first.")
        if (typeof req.proposal_hash !== "string" || req.proposal_hash !== job.proposal.hash) return fail(409, "stale_proposal", "The proposal changed. Review it again before approving.")
        if (job.status === "completed") return reply(job, { already: true })
        if (job.status !== "awaiting_approval" && job.status !== "ready_to_apply") return fail(409, "not_approvable", `A job that is ${job.status} cannot be approved.`)
        if (!job.validation?.ok) return fail(409, "not_valid", "This change did not pass its checks.")
        // the second click of a double click finds the job already applying and is refused here
        const now = new Date().toISOString()
        const claimed = await store.claimJob(job.id, ["awaiting_approval", "ready_to_apply"], "applying", { approved_at: now, error: "", error_code: "", logs: [...job.logs, logLine("applying", `${tag}Approved. Writing the change to a theme copy; the live theme is not touched.`)] })
        if (!claimed) return fail(409, "busy", "This change is already being applied.")
        const theme = await ports()
        if (!theme) return reply(await failJob(store, claimed, "not_connected", "The Shopify store is not connected."))
        const p = claimed.proposal as NonNullable<typeof claimed.proposal>
        const names = p.files.map((f) => f.filename)
        const manual = (note: string): Outcome => ({ outcome: "manual_patch", theme: "", files: names, verified: false, live_theme_touched: false, mode, note })
        const target = await theme.spare().catch(() => null)
        if (!target) return reply(await advance(store, claimed, "ready_to_apply", `${tag}There is no theme besides the live one to write to. Apply the patch by hand.`, { error_code: "no_spare_theme", result: manual("No unpublished theme to write to. Duplicate your theme in Shopify, or apply the patch by hand.") }))
        const w = await theme.write(target, p.files.map((f) => ({ filename: f.filename, content: f.after }))).catch((): { ok: false; code: "write_failed"; message: string } => ({ ok: false, code: "write_failed", message: "The store could not be reached." }))
        if (!w.ok) {
          if (w.code === "no_permission" || w.code === "refused") return reply(await advance(store, claimed, "ready_to_apply", `${tag}Shopify did not allow the write. The patch is ready to apply by hand.`, { error: w.message.slice(0, 300), error_code: w.code, result: manual("Shopify refused the write. Apply the patch by hand, or ask Shopify for the theme-write exemption.") }))
          return reply(await failJob(store, claimed, "write_failed", w.message))
        }
        const verifying = await advance(store, claimed, "verifying", `${tag}Written to "${target.name}". Reading the files back.`)
        const back = await theme.read(target, names).catch((): { filename: string; content: string }[] => [])
        const norm = (t: string | undefined) => (t ?? "").replace(/\r\n/g, "\n")
        const same = p.files.every((f) => norm(back.find((b) => b.filename === f.filename)?.content) === norm(f.after))
        if (!same) return reply(await failJob(store, verifying, "verify_mismatch", "The theme copy does not match the approved change after writing it."))
        return reply(await advance(store, verifying, "completed", `${tag}Verified: the copy "${target.name}" holds exactly the approved change. Publish it from Shopify when you are ready.`, { result: { outcome: "applied_to_theme_copy", theme: target.name, files: names, verified: true, live_theme_touched: false, mode, note: "The change is on an unpublished copy of your theme. Preview it, then publish that copy in Shopify." } }))
      }

      // agent_start and agent_retry: the same launch. A scan has at most one job that is not failed; asking again returns it.
      if (req.consent !== true) return fail(400, "consent", mode === "mock" ? "Confirm to start the mock run." : "Confirm that your theme code may be sent to the AI model first.")
      const r = scan.result as AuditResult & { platform?: string; platform_guess?: string }
      const fix = r.fixes.find((f) => f.check_id === checkId && f.status !== "platform_held")
      const row = r.checks.find((c) => c.id === checkId) as { id: string; evidence?: string; details?: Record<string, unknown> } | undefined
      if (!fix || !row) return fail(409, "nothing_to_fix", "There is nothing open to fix for this item.")
      const idem = `${site.id}|${checkId}|${scan.scanned_at}`
      const latest = await store.latestJob(site.id, checkId)
      const same = latest && latest.idem === idem ? latest : null
      // the panel shows the newest job of this item even if it ran on an older scan (a re-check since then gives the scan a new
// key), so a retry is judged on that job, and a job from an older scan starts over at attempt 1 on the current scan
      if (req.action === "agent_retry" && latest?.status !== "failed") return fail(409, "not_failed", "Only a failed job can be retried.")
      if (same && same.status !== "failed") return reply(same, { reused: true })
      const attempt = same ? (same.error_code === "discarded" ? same.attempt : same.attempt + 1) : 1
      const lim = deps.fixerLimits ?? { perDay: JOBS_PER_DAY, attempts: MAX_ATTEMPTS }
      if (attempt > lim.attempts) return fail(409, "too_many_attempts", `This has failed ${lim.attempts} times. Check the reason first, or run a new check.`)
      if ((await store.jobsSince(site.id, new Date(Date.now() - 86_400_000).toISOString())) >= lim.perDay) return fail(429, "too_many", `The agent can run ${lim.perDay} times a day for one page. Try again tomorrow.`)
      const shop = (await store.getShopify(site.id))?.shop ?? (mode === "mock" ? "mock-store.myshopify.com" : "")
      if (!shop) return fail(409, "not_connected", "Connect the Shopify store first.")
      const platform = site.platform || r.platform || r.platform_guess || "shopify"
      const prompt = fixPrompt(checkId, { check_id: checkId, tier: fix.tier, evidence: row.evidence ?? "", details: row.details }, site.url, platform, "en")
      let job: AgentJob
      try {
        job = await store.createJob(site.id, checkId, prompt, { mode, idem, attempt, shop, logs: [logLine("recommendation_selected", `${tag}Recommendation "${checkId}" selected.`), logLine("job_created", `${tag}Job created (attempt ${attempt}) for ${shop}.`)] })
      } catch (err) {
        // two clicks at once: the unique idem index let one create and refused the other, which now gets the first one
        const again = await store.latestJob(site.id, checkId)
        if (again && again.idem === idem && again.status !== "failed") return reply(again, { reused: true })
        throw err
      }
      // Skipped heading levels have a rule-based fix: no model, seconds instead of minutes. The AI agent only runs when the
      // rule finds nothing to change or the theme cannot be read here.
      if (mode === "production" && checkId === "raw_html_content" && deps.shopify) {
        const access = await accessTokenFor(deps.shopify, store, site.id).catch(() => null)
        const ruled = access ? await shopifyThemePort({ ...access, fetch: deps.shopifyFetch }).readLive(ONLY_FOR[checkId]).then((read) => fixHeadingLevels(read.files)).catch((): ChangedFile[] => []) : []
        if (ruled.length) {
          const started = await advance(store, job, "agent_started", "Skipped heading levels are closed by a fixed rule, without the AI model.")
          const reading = await advance(store, started, "analyzing", "The rule is checking the theme's heading levels.")
          return reply(await finishProposal(store, reading, ruled, `rule: closed skipped heading levels in ${ruled.length} file(s)`))
        }
      }
      const sent = mode === "mock" ? await deps.fixer!.world.dispatcher.dispatch(job.id, scenario) : await dispatchJob(deps.agent as AgentConfig, job.id, deps.agentFetch as never).catch(() => ({ ok: false, status: 0 }))
      if (!sent.ok) {
        await failJob(store, job, "dispatch_failed", "The agent could not be started.")
        return fail(502, "dispatch_failed", "The agent could not be started. Try again in a minute.")
      }
      job = await advance(store, job, "agent_started", mode === "mock" ? "mock: the dispatch was recorded; no GitHub workflow was started." : "The agent job was started on GitHub Actions.")
      if (mode === "production") return reply(job)
      // mock: the agent's work happens right here, step by step, on the mock store
      let j = await advance(store, job, "analyzing", "mock: the agent is reading the theme.")
      const theme = deps.fixer!.world.shopify.port(scenario)
      let files
      try {
        files = (await theme.readLive()).files
      } catch (err) {
        return reply(await failJob(store, j, "read_failed", err instanceof Error ? err.message : "The theme could not be read."))
      }
      let changes: ChangedFile[]
      try {
        changes = mockAgent(files, scenario)
      } catch (err) {
        return reply(await failJob(store, j, "agent_failed", err instanceof Error ? err.message : "The agent stopped before it finished."))
      }
      return reply(await finishProposal(store, j, changes, `mock agent: closed heading-level gaps in ${changes.length} file(s)`))
    }
    if (req.action === "shopify_probe") {
      if (!deps.shopify) return fail(503, "shopify_off", "Connecting a Shopify store is not switched on yet.")
      const access = await accessTokenFor(deps.shopify, store, site.id).catch(() => null)
      if (!access) return fail(409, "not_connected", "Connect the Shopify store first.")
      const admin = { ...access, fetch: deps.shopifyFetch }
      try {
        const themes = await listThemes(admin)
        const target = themes.find((t) => t.role !== "MAIN")
        if (!target) return fail(409, "no_spare_theme", "There is no theme besides the live one to test on. Duplicate your theme in Shopify first; the test never writes to the live theme.")
        return { status: 200, body: { theme: target.name, ...(await probeWrite(admin, target.id)) } }
      } catch (err) {
        if (err instanceof AdminError) return fail(err.code === "unauthorized" ? 409 : 502, err.code === "unauthorized" ? "reconnect" : "shopify_error", err.message)
        throw err
      }
    }
    if (req.action === "shopify_disconnect") {
      await store.deleteShopify(site.id)
      const scan = await store.latestScan(site.id)
      if (!scan) return fail(404, "not_found", "This page does not exist.")
      return { status: 200, body: await viewOf(store, site, scan, asking) }
    }
    if (req.action === "profile") {
      let profile: Profile
      try {
        profile = validateProfile(req.profile)
      } catch (err) {
        if (err instanceof ProfileError) return fail(400, "bad_profile", err.message)
        throw err
      }
      await store.setProfile(site.id, profile)
      const scan = await store.latestScan(site.id)
      if (!scan) return fail(404, "not_found", "This page does not exist.")
      return { status: 200, body: await viewOf(store, site, scan, asking) }
    }
    // Asking is done a question at a time, each in its own request, because one answer from an assistant can take
    // many seconds and a whole run in one request would not fit in the time a function is allowed to run.
    if (req.action === "ask_start") {
      if (!deps.asker) return fail(503, "asker_off", "Asking AI assistants is not switched on yet.")
      let profile = await store.getProfile(site.id)
      const limits = deps.askerLimits ?? { perSiteHours: 12, dailyRuns: 3 }
      const at = now()
      const last = (await store.askerHistory(site.id)).at(-1)
      if (last) {
        const wait = new Date(last.ran_at).getTime() + limits.perSiteHours * 3_600_000 - at
        if (wait > 0) return fail(429, "asked_recently", "You asked a little while ago. Come back later to ask again.", { "retry-after": String(Math.ceil(wait / 1000)) })
      }
      if (await store.askerRunningSince(site.id, new Date(at - 4 * 60_000).toISOString())) return fail(429, "asking_now", "We are already asking. Wait a minute.")
      if ((await store.askerRunsSince(new Date(at - 24 * 3_600_000).toISOString())) >= limits.dailyRuns) {
        return fail(429, "busy_today", "The daily limit for asking AI assistants is used up (shared by every website on this service). Try again within 24 hours.")
      }
      // No form: who and where the business is comes from its own pages, and what it sells is read from its homepage
      if (!profile) {
        const scan = await store.latestScan(site.id)
        const found = scan?.result as (AuditResult & { profile_hint?: { name: string; city: string; country: string; areas: string[] }; site_summary?: Parameters<typeof inferCategories>[0] }) | undefined
        const hint = found?.profile_hint
        const categories = hint?.city && found?.site_summary ? await inferCategories(found.site_summary, hint.name, deps.asker) : []
        if (hint?.city && categories.length) {
          profile = validateProfile({ name: hint.name, city: hint.city, country: hint.country, areas: hint.areas, categories })
          await store.setProfile(site.id, profile)
        } else {
          return { status: 400, body: { error: "need_profile", message: "We could not tell where your business is or what it sells. Tell us, and we will ask.", hint: { name: hint?.name ?? site.host, city: hint?.city ?? "", country: hint?.country ?? "", areas: hint?.areas ?? [], categories } } }
        }
      }
      const questions = buildQuestions(profile)
      const run = await store.startAskerRun(site.id, { ran_at: new Date(at).toISOString(), questions })
      return { status: 200, body: { run, total: questions.length, profile } }
    }
    if (req.action === "ask_step" || req.action === "ask_finish") {
      if (!deps.asker) return fail(503, "asker_off", "Asking AI assistants is not switched on yet.")
      const state = typeof req.run === "string" && req.run.length <= 80 ? await store.askerRunState(site.id, req.run) : null
      if (!state) return fail(404, "not_found", "This run does not exist.")
      const profile = await store.getProfile(site.id)
      if (!profile) return fail(400, "no_profile", "Tell us about your business first.")
      const stepMs = deps.askerStepMs ?? 52_000
      const within = <T>(job: Promise<T>, onTimeout: T): Promise<T> => {
        let timer: ReturnType<typeof setTimeout> | undefined
        return Promise.race([job, new Promise<T>((resolve) => (timer = setTimeout(() => resolve(onTimeout), stepMs)))]).finally(() => clearTimeout(timer))
      }

      if (req.action === "ask_step") {
        if (state.status !== "running") return fail(409, "run_over", "This run is over.")
        const i = req.i
        if (typeof i !== "number" || !Number.isInteger(i) || i < 0 || i >= state.questions.length) return fail(400, "bad_step", "Unknown question.")
        let last: Answered | undefined
        if (!state.answers[i]) {
          const timedOut: Answered = { answer: "", named: false, failed: true, error: "rate", detail: "no answer within the time allowed" }
          const answer = await within(askQuestion(deps.asker, state.questions[i] as string, profile), timedOut)
          await store.saveAskerAnswer(state.id, i, answer)
          state.answers[i] = answer
          last = answer
        }
        return {
          status: 200,
          body: {
            done: Object.keys(state.answers).length, total: state.questions.length, quota: Object.values(state.answers).some((a) => a.error === "quota"),
            // how this question went, so a run that gets no answers can be told apart from one that is only slow
            answered: last ? !last.failed : Boolean(state.answers[i] && !state.answers[i]!.failed), detail: last?.detail ?? "",
          },
        }
      }

      // ask_finish
      const scan = await store.latestScan(site.id)
      if (!scan) return fail(404, "not_found", "This page does not exist.")
      if (state.status === "done") return { status: 200, body: await viewOf(store, site, scan, { ...asking, on: true }) }
      if (state.status === "failed") return fail(409, "run_over", "This run is over.")
      const answers = state.questions.map((_, i) => state.answers[i] ?? { answer: "", named: false, failed: true, error: "other" as const })
      const noReading: AskProvider = { model: deps.asker.model, ask: deps.asker.ask, complete: async () => { throw new Error("no time") } }
      const result = await within(finishRun(profile, state.questions, answers, deps.asker), await finishRun(profile, state.questions, answers, noReading))
      if (result.answered === 0) {
        await store.finishAskerRun(state.id, "failed", null)
        return fail(503, "asker_unavailable", result.quota ? "The AI assistants are not answering more questions today. Try again tomorrow." : "The AI assistants did not answer. Try again in a moment.")
      }
      await store.finishAskerRun(state.id, "done", result)
      return { status: 200, body: await viewOf(store, site, scan, { ...asking, on: true }) }
    }
    return fail(400, "bad_action", "Unknown request.")
  } catch (err) {
    if (err instanceof StoreError) {
      const res = fail(502, "storage", "We could not reach the place where pages are kept. Try again in a moment.")
      return { ...res, body: { ...res.body, detail: err.detail } }
    }
    return fail(500, "failed", "Something went wrong.")
  }
}
