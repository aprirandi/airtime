import { API_BASE, ScanFailure } from "@/lib/scan"
import type { BusinessProfile, FixChoice, SiteView } from "@/lib/types"

async function call<T = SiteView>(body: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  let res: Response
  try {
    res = await fetch(`${API_BASE}/api/site`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal })
  } catch (err) {
    if ((err as Error).name === "AbortError") throw err
    throw new ScanFailure("network", "network")
  }
  let data: unknown
  try {
    data = await res.json()
  } catch {
    throw new ScanFailure("network", "network")
  }
  if (!res.ok) {
    const e = data as { error?: string; message?: string }
    throw new ScanFailure(e.error ?? "failed", e.message ?? "failed", data)
  }
  return data as T
}

/** Scan an address and open a page for it. Fails with code "storage_off" when pages are not switched on. */
export const createSite = (url: string, platform: string, signal?: AbortSignal) => call({ action: "create", url, platform }, signal)
export const getSite = (token: string, signal?: AbortSignal) => call({ action: "get", token }, signal)
export const rescanSite = (token: string) => call({ action: "rescan", token })
export const setFix = (token: string, check_id: string, state: FixChoice) => call({ action: "fix", token, check_id, state })
export const saveProfile = (token: string, profile: Record<string, string>) => call({ action: "profile", token, profile })
export const askStart = (token: string) => call<{ run: string; total: number }>({ action: "ask_start", token })
export const askStep = (token: string, run: string, i: number) => call<{ done: number; total: number; quota: boolean }>({ action: "ask_step", token, run, i })
export const askFinish = (token: string, run: string) => call({ action: "ask_finish", token, run })
/** Without an address, the page's own store is used. */
export const shopifyConnect = (token: string, shop?: string) => call<{ url: string }>({ action: "shopify_connect", token, ...(shop ? { shop } : {}) })
export const shopifyDisconnect = (token: string) => call({ action: "shopify_disconnect", token })
export interface ThemeInfo { id: string; name: string; role: "MAIN" | "UNPUBLISHED" | "DEVELOPMENT"; updatedAt: string }
export interface ThemeCheck {
  layout: { exists: boolean; hasHead: boolean; rendersCard: boolean; size: number }
  cardSnippet: boolean
  robots: "default" | "airtime" | "custom"
}
export interface BackupFile { filename: string; existed: boolean; size: number; checksum: string; taken_at: string }
export interface Applied { what: string; verified: boolean; files: { filename: string; verified: boolean }[] }
export interface ThemesAnswer { themes: ThemeInfo[]; theme?: ThemeInfo; inspection?: ThemeCheck; backup?: BackupFile[]; applied?: Applied }
/** Read only: the store's themes, and with a theme, what its files say. */
export const shopifyThemes = (token: string, theme_id?: string) => call<ThemesAnswer>({ action: "shopify_themes", token, ...(theme_id ? { theme_id } : {}) })
/** Copies the files the Fixer may change; reads the store, changes nothing in it. */
export const shopifyBackup = (token: string, theme_id: string) => call<ThemesAnswer>({ action: "shopify_backup", token, theme_id })
/** Writes one of the Fixer's items into a theme that is not live, after a backup, and reads it back. */
export const shopifyApply = (token: string, theme_id: string, what: "business_card" | "content_signals", answers?: Record<string, string>) =>
  call<ThemesAnswer>({ action: "shopify_apply", token, theme_id, what, ...(answers ? { answers } : {}) })
export interface Published { published: { verified: boolean; bytes: number }; embed: "active" | "off" | "absent" | "unknown"; activate_url: string }
/** Saves the business card in the app's own storage in the store; no theme file is written. Safe to repeat: it also re-checks whether the embed is on. */
export const shopifyPublishCard = (token: string) => call<Published & CardState>({ action: "shopify_publish_card", token })
export interface CardState { saved: boolean; has_contact: boolean; published: { verified: boolean; bytes: number } | null; removed: { removed: boolean } | null; embed: "active" | "off" | "absent" | "unknown"; activate_url: string }
/** Where the business card stands in the store. Read only. */
export const shopifyCard = (token: string) => call<CardState>({ action: "shopify_card", token })
/** Takes the card out of the store; the theme is not touched. */
/** What the store already says about itself (phone, email, address), to prefill the business card. */
export const shopifyShopContact = (token: string) => call<{ contact: Record<string, string> }>({ action: "shopify_shop_contact", token })
export const shopifyUnpublishCard = (token: string) => call<CardState>({ action: "shopify_unpublish_card", token })
export interface TagsState { saved: boolean; tags: Record<string, boolean> | null; want: Record<string, boolean>; verified: boolean | null; removed: boolean | null; embed: "active" | "off" | "absent" | "unknown"; activate_url: string }
/** Page tags and product prices: read, switch on what is missing, or take them out again. The theme is not touched. */
export const shopifyTags = (token: string) => call<TagsState>({ action: "shopify_tags", token })
export const shopifyPublishTags = (token: string) => call<TagsState>({ action: "shopify_publish_tags", token })
export const shopifyUnpublishTags = (token: string) => call<TagsState>({ action: "shopify_unpublish_tags", token })
export interface PageRow { exists: boolean; published: boolean; chars: number; text: string; made_by_airtime: boolean }
export interface PagesState { pages: Record<"about" | "contact", PageRow>; drafts: Record<"about" | "contact", string>; done: string[]; verified: boolean | null; restored: string[]; shop: string }
/** About and Contact pages: read, publish the owner's edited text (500+ characters each), or undo. */
export const shopifyPages = (token: string) => call<PagesState>({ action: "shopify_pages", token })
export const shopifyPublishPages = (token: string, pages: Record<string, string>) => call<PagesState>({ action: "shopify_pages_publish", token, pages })
export const shopifyUndoPages = (token: string) => call<PagesState>({ action: "shopify_pages_undo", token })
export interface Probe { theme: string; allowed: boolean; step: string; code?: string; message?: string }
/** Writes and deletes one harmless file on a theme that is not live, to see whether Shopify lets Airtime edit theme code. */
export const shopifyProbe = (token: string) => call<Probe>({ action: "shopify_probe", token })
export type FixerState = "job_created" | "agent_started" | "analyzing" | "preparing_fix" | "validating" | "awaiting_approval" | "ready_to_apply" | "applying" | "verifying" | "completed" | "failed"
export type FixerMode = "mock" | "production"
export interface FixerCheck { id: string; ok: boolean; severity: "error" | "warn"; message: string }
export interface AgentJob {
  id: string
  status: FixerState
  mode: FixerMode
  attempt: number
  summary: string
  patch: string
  error: string
  error_code: string
  created_at: string
  updated_at: string
  approved_at: string | null
  shop?: string
  contents?: { filename: string; content: string }[]
  proposal: { summary: string; hash: string; patch: string; stats: { files: number; added: number; removed: number }; files: string[] } | null
  validation: { ok: boolean; checks: FixerCheck[] } | null
  logs: { at: string; state: string; level: "info" | "error"; msg: string }[]
  result: { outcome: "applied_to_theme_copy" | "manual_patch"; theme: string; files: string[]; verified: boolean; live_theme_touched: false; note: string } | null
}
export interface AgentReply { mode: FixerMode; job: AgentJob | null; reused?: boolean; already?: boolean }
/** Failures the mock can simulate; the server reads this only in mock mode. */
export const MOCK_SCENARIOS = ["success", "no_change", "bad_output", "agent_crash", "read_fail", "dispatch_fail", "write_denied", "write_corrupt", "verify_fail"] as const
/** The Fixer agent: writes a fix, checks it, and waits. Nothing reaches the store until the owner approves the exact change. */
export const agentStart = (token: string, checkId: string, scenario?: string) => call<AgentReply>({ action: "agent_start", token, check_id: checkId, consent: true, scenario })
export const agentRetry = (token: string, checkId: string, scenario?: string) => call<AgentReply>({ action: "agent_retry", token, check_id: checkId, consent: true, scenario })
/** Throw a proposal away while nothing has been written to the store. It does not count as a failed attempt. */
export const agentDiscard = (token: string, checkId: string) => call<AgentReply>({ action: "agent_discard", token, check_id: checkId })
export const agentStatus = (token: string, checkId: string) => call<AgentReply>({ action: "agent_status", token, check_id: checkId })
export const agentApprove = (token: string, checkId: string, proposalHash: string, scenario?: string) => call<AgentReply>({ action: "agent_approve", token, check_id: checkId, approve: true, proposal_hash: proposalHash, scenario })
export const contactSet = (token: string, contact: Record<string, string>) => call({ action: "contact_set", token, contact })
export const passwordSet = (token: string, password: string) => call({ action: "password_set", token, password })
export const passwordClear = (token: string) => call({ action: "password_clear", token })
export type { BusinessProfile }

export interface AskProgress {
  done: number
  total: number
}

/** Ask the questions one at a time, three at once, each in its own request, then put the answers together. */
export async function runAsk(token: string, onProgress: (p: AskProgress) => void): Promise<SiteView> {
  const { run, total } = await askStart(token)
  onProgress({ done: 0, total })
  let next = 0
  let answered = 0
  let quota = false
  await Promise.all(
    Array.from({ length: 3 }, async () => {
      while (next < total && !quota) {
        const i = next++
        try {
          quota = (await askStep(token, run, i)).quota
        } catch {
          /* an unanswered question counts as not answered; the others go on */
        }
        onProgress({ done: ++answered, total })
      }
    })
  )
  return askFinish(token, run)
}
