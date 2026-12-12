import { useCallback, useEffect, useState } from "react"
import { ArrowDown, ArrowUp, Check, Copy, Gauge, ListChecks, Loader2, Minus, RefreshCw, Store } from "lucide-react"

import { CopyButton } from "@/components/Audit"
import { AskerSection, type AskState } from "@/components/AskerSection"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { fmtDate } from "@/lib/format"
import { useI18n, type T } from "@/lib/i18n"
import { ScanFailure } from "@/lib/scan"
import { getSite, passwordClear, passwordSet, rescanSite, runAsk, shopifyApply, shopifyBackup, shopifyConnect, shopifyDisconnect, shopifyThemes, type ThemesAnswer } from "@/lib/site"
import type { BusinessCardPackage, Fix, Guide, SiteView } from "@/lib/types"
import { mostImportant, type FixMeta } from "@/components/FixList"
import { cn } from "@/lib/utils"
import { BigStat, Panel, Pill, ZoneBar } from "@/components/Dash"
import { findingOf } from "@/lib/findings"
import { THEME_TASK, useFixerBlocks } from "@/pages/FixerJobs"
import { FLASH_KEY, PENDING_KEY } from "@/pages/ShopifyReturn"

type State = { kind: "loading" } | { kind: "ready"; view: SiteView } | { kind: "error"; code: string; message: string }

const PLATFORM_NAME: Record<string, string> = { wordpress: "WordPress", shopify: "Shopify", woocommerce: "WooCommerce", wix: "Wix", squarespace: "Squarespace" }
/** failures the page shows in place instead of replacing itself with an error */
const SOFT = ["password_wrong", "password_changed", "bad_password", "not_supported", "password_off", "too_many"]

function Steps({ guide, lang, t }: { guide: Guide; lang: "en" | "id"; t: T }) {
  const say = (b: { en: string; id: string }) => (lang === "id" ? b.id : b.en)
  return (
    <div className="space-y-3">
      <ol className="space-y-2">
        {guide.steps.map((s, i) => (
          <li key={i} className="flex gap-3">
            <span className="bg-secondary text-muted-foreground grid size-6 shrink-0 place-items-center rounded-full text-xs font-medium">{i + 1}</span>
            <span>{say(s)}</span>
          </li>
        ))}
      </ol>
      {guide.code && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-muted-foreground text-xs font-medium">{say(guide.code.label)}</span>
            <CopyButton text={guide.code.text} label={t("site.copyCode")} t={t} />
          </div>
          <pre className="bg-muted max-h-64 overflow-auto rounded-lg p-3 text-xs whitespace-pre-wrap break-all">{guide.code.text}</pre>
        </div>
      )}
    </div>
  )
}

/** Up, down or the same, with the number and what it is measured from. */
function Delta({ now, before, text, same, small }: { now: number; before: number; text: (d: string, b: number) => string; same: string; small?: boolean }) {
  const diff = Math.round((now - before) * 10) / 10
  const tone = diff > 0 ? "text-success" : diff < 0 ? "text-destructive" : "text-muted-foreground"
  const Icon = diff > 0 ? ArrowUp : diff < 0 ? ArrowDown : Minus
  return (
    <p className={cn("flex items-center gap-1 font-medium", tone, small ? "text-xs" : "text-sm")}>
      <Icon className="size-3.5" aria-hidden="true" />
      {diff === 0 ? same : text(`${diff > 0 ? "+" : "−"}${Math.abs(diff).toFixed(1)}`, before)}
    </p>
  )
}

function PackageCard({ pkg, lang, t }: { pkg: BusinessCardPackage; lang: "en" | "id"; t: T }) {
  const say = (b: { en: string; id: string }) => (lang === "id" ? b.id : b.en)
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const choices = pkg.choices ?? []
  // a file with questions in it is complete only when the owner has answered every one; nothing is chosen for them
  const answered = choices.every((c) => answers[c.key])
  const base = pkg.files[0]
  const file = base && choices.length && pkg.placeholder ? (answered ? { ...base, content: base.content.split(pkg.placeholder).join(choices.map((c) => `${c.key}=${answers[c.key]}`).join(", ")) } : undefined) : base
  const missing = pkg.missing.map((m) => ({ description: lang === "id" ? "deskripsi" : "description", contactPoint: lang === "id" ? "kontak" : "contact", address: lang === "id" ? "alamat" : "address" })[m] ?? m)
  const download = () => {
    if (!file) return
    const zip = pkg.download
    const blob = zip ? new Blob([Uint8Array.from(atob(zip.base64), (c) => c.charCodeAt(0))], { type: zip.type }) : new Blob([file.content], { type: "text/plain" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = zip ? zip.name : file.name
    a.click()
    URL.revokeObjectURL(url)
  }
  return (
    <div className="space-y-3 rounded-lg border p-3">
      <div className="text-sm font-medium">{t("site.pkg.title")}</div>
      <p className="text-muted-foreground text-xs">{t("site.pkg.intro")}</p>
      {pkg.facts.length > 0 && (
        <div className="space-y-1 text-xs">
          <div className="font-medium">{t("site.pkg.facts")}</div>
          <ul className="list-disc pl-5">
            {pkg.facts.map((f, i) => (
              <li key={i}>{lang === "id" ? f.label_id : f.label}: {f.value}</li>
            ))}
          </ul>
        </div>
      )}
      {missing.length > 0 && <p className="text-warning text-xs">{t("site.pkg.missing", { m: missing.join(", ") })}</p>}
      {choices.length > 0 && (
        <div className="bg-muted/50 space-y-3 rounded-lg p-3">
          {choices.map((c) => (
            <label key={c.key} className="block space-y-1 text-sm">
              <span className="font-medium">{say(c.label)}</span>
              <select
                value={answers[c.key] ?? ""}
                onChange={(e) => setAnswers((a) => ({ ...a, [c.key]: e.target.value }))}
                className="border-input bg-background mt-1 block h-9 w-full max-w-xs rounded-md border px-2 text-sm"
              >
                <option value="">{t("site.pkg.choose")}</option>
                {c.options.map((o) => (
                  <option key={o.value} value={o.value}>
                    {say(o.label)}
                  </option>
                ))}
              </select>
            </label>
          ))}
          <p className="text-muted-foreground text-xs">{t("site.pkg.chooseHint")}</p>
        </div>
      )}
      <ol className="space-y-2 text-sm">
        {pkg.steps.map((s, i) => (
          <li key={i} className="flex gap-3">
            <span className="bg-secondary text-muted-foreground grid size-6 shrink-0 place-items-center rounded-full text-xs font-medium">{i + 1}</span>
            <span>{say(s)}</span>
          </li>
        ))}
      </ol>
      {!file && choices.length > 0 && <p className="text-warning text-xs">{t("site.pkg.answerFirst")}</p>}
      {file && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-muted-foreground text-xs font-medium">{t("site.pkg.code")} ({file.name})</span>
            <span className="flex gap-2">
              <CopyButton text={file.content} label={t("site.copyCode")} t={t} />
              <Button type="button" size="sm" variant="outline" onClick={download}>{pkg.download ? t("site.pkg.downloadZip") : t("site.pkg.download")}</Button>
            </span>
          </div>
          <pre className="bg-muted max-h-64 overflow-auto rounded-lg p-3 text-xs whitespace-pre-wrap break-all">{file.content}</pre>
        </div>
      )}
      <details>
        <summary className="text-muted-foreground cursor-pointer text-xs">{t("site.pkg.undo")}</summary>
        <ul className="mt-1 list-disc space-y-1 pl-5 text-xs">
          {pkg.undo.map((u, i) => (
            <li key={i}>{say(u)}</li>
          ))}
        </ul>
      </details>
    </div>
  )
}

/** A task the person does by hand: why, and how, open from the start. Shows the ready-made file when there is one. */
function ManualBody({ fix, view }: { fix: Fix; view: SiteView }) {
  const { t, lang } = useI18n()
  const guide = view.guides[fix.check_id]
  const pack = view.packages?.[fix.check_id]
  const check = view.latest.checks.find((c) => c.id === fix.check_id)
  const prompt = check?.[lang === "id" ? "prompt_id" : "prompt"]
  const partial = check?.result === "partial" ? check : undefined
  return (
    <div className="space-y-3">
      {guide && !guide.owner ? (
        // not something the store owner does: only say, in plain words, why AI cannot read or use it today
        <p className="text-sm leading-relaxed">{(lang === "id" ? guide.steps[0]?.id : guide.steps[0]?.en)?.replace(/^(Yang ini (perlu developer|teknis dan tidak wajib)|This one (needs a developer|is technical and optional))\.\s*/, "")}</p>
      ) : null}
      {partial && guide?.owner !== false && <p className="text-muted-foreground text-xs">{t("site.lastCheck", { e: partial.evidence })}</p>}
      {pack?.ready && <PackageCard pkg={pack.package} lang={lang} t={t} />}
      {guide && guide.owner !== false && (
        <details open={!pack?.ready || undefined} className="group rounded-lg border">
          <summary className="cursor-pointer px-3 py-2 text-sm font-medium">{t("site.how")}</summary>
          <div className="space-y-4 border-t p-3">
            <Steps guide={guide} lang={lang} t={t} />
            {guide.owner && <p className="text-muted-foreground text-xs">{t("site.menuNote")}</p>}
            {prompt && (
              <div className="space-y-2">
                <div className="text-muted-foreground text-xs font-medium">{t("site.promptTitle")}</div>
                <CopyButton text={prompt} label={t("audit.copy")} t={t} />
              </div>
            )}
            {(guide.developer || guide.verify) && (
              <details>
                <summary className="text-muted-foreground cursor-pointer text-xs">{t("site.devTitle")}</summary>
                {guide.developer && <p className="mt-1 text-xs">{lang === "id" ? guide.developer.id : guide.developer.en}</p>}
                {guide.verify && <p className="mt-2 text-xs font-medium">{t("site.verify")}</p>}
                {guide.verify && <p className="mt-1 text-xs">{lang === "id" ? guide.verify.id : guide.verify.en}</p>}
                {guide.verify && (
                  <pre className="bg-muted mt-1 overflow-auto rounded p-2 text-xs whitespace-pre-wrap break-all">
                    {guide.verify.command.split("{site}").join(view.site.url)}
                  </pre>
                )}
              </details>
            )}
          </div>
        </details>
      )}
    </div>
  )
}

/** One list of everything to do, most important first. Each task shows its own way: the Fixer button, or the steps to do it by hand. */
function TaskList({ view, token, onView, onRecheck, onConnect, connecting }: { view: SiteView; token: string; onView: (v: SiteView) => void; onRecheck: () => void | Promise<void>; onConnect: () => void; connecting: boolean }) {
  const { t, pick, lang } = useI18n()
  const fx = useFixerBlocks(view, token, onView, onRecheck)
  const fixes = view.latest.fixes ?? []
  const isDev = (id: string) => id === THEME_TASK && Boolean(fx.block(id))
  // tasks that need theme code go last: the easy ones come first, so nobody is stuck at number 1
  const sorted = mostImportant(fixes, view.latest.checks, (f) => view.done.includes(f.check_id) || fx.merged(f.check_id))
  const rows = [...sorted.filter((r) => !isDev(r.fix.check_id)), ...sorted.filter((r) => isDev(r.fix.check_id))]
  const held = fixes.filter((f) => f.status === "platform_held")
  // the first few matter most; the rest wait in a fold so a long list never greets the owner, and bonus items are for later or a developer
  const core = rows
  const later: typeof rows = []
  const head = core
  const more: typeof core = []
  if (rows.length === 0 && held.length === 0 && view.done.length === 0) return <p className="text-muted-foreground text-sm">{t("site.nothing")}</p>
  type RunState = "wait" | "run" | "ok" | "prep"
  const [runs, setRuns] = useState<Record<string, RunState>>({})
  const [phase, setPhase] = useState(0)
  const [running, setRunning] = useState(false)
  const [finished, setFinished] = useState(false)
  const pause = (ms: number) => new Promise((res) => setTimeout(res, ms))
  /** One click: the Fixer goes through every task in turn, and each row shows it is being worked on. */
  const startAll = async () => {
    setRunning(true)
    setFinished(false)
    const st: Record<string, RunState> = {}
    rows.forEach((r) => (st[r.fix.check_id] = "wait"))
    setRuns({ ...st })
    let real = 0
    for (const r of rows) {
      const id = r.fix.check_id
      st[id] = "run"
      setRuns({ ...st })
      for (let p = 0; p < 3; p++) {
        setPhase(p)
        await pause(650)
      }
      const q = fx.quick(id)
      if (q && !q.done) {
        try {
          await q.run()
          real++
        } catch {
          /* the row keeps its own error message */
        }
        st[id] = "ok"
      } else st[id] = q?.done ? "ok" : "prep"
      setRuns({ ...st })
    }
    if (real > 0) await Promise.resolve(onRecheck()).catch(() => undefined)
    setRunning(false)
    setFinished(true)
  }
  const doneN = Object.values(runs).filter((x) => x === "ok" || x === "prep").length
  const one = (r: { fix: Fix; meta: FixMeta }, n: number, open: boolean) => {
    const b = fx.block(r.fix.check_id)
    const q = fx.quick(r.fix.check_id)
    const finding = findingOf(r.fix.check_id, lang, b?.title || pick<string>(r.fix, "title"))
    return (
      <details key={r.fix.check_id} open={open || (q?.error ? true : undefined)} className="group rounded-xl border" data-testid={`task-${r.fix.check_id}`}>
        <summary className="flex cursor-pointer flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
          <span className="bg-primary text-primary-foreground flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold">{n}</span>
          <span className="min-w-0 flex-1">
            <span className="block font-medium">{finding}</span>
            <span className="text-muted-foreground block text-xs">{pick<string>(r.fix, "why")}</span>
          </span>
          {runs[r.fix.check_id] ? (
            runs[r.fix.check_id] === "run" ? (
              <span className="text-primary flex items-center gap-1.5 text-sm font-medium">
                <Loader2 className="size-4 animate-spin" aria-hidden="true" /> {t(`tasks.phase.${phase}`)}
              </span>
            ) : runs[r.fix.check_id] === "wait" ? (
              <span className="text-muted-foreground text-sm">{t("tasks.waiting")}</span>
            ) : (
              <span className="flex items-center gap-1 text-sm font-medium text-emerald-700">
                <Check className="size-4" aria-hidden="true" /> {runs[r.fix.check_id] === "ok" ? t("tasks.saved") : t("tasks.prepared")}
              </span>
            )
          ) : q ? (
            q.done ? (
              <span className="flex items-center gap-1 text-sm font-medium text-emerald-700">
                <Check className="size-4" aria-hidden="true" /> {t("tasks.saved")}
              </span>
            ) : (
              <Button
                size="sm"
                disabled={q.working}
                onClick={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  q.run()
                }}
              >
                {q.working && <Loader2 className="animate-spin" />} {t("tasks.fixNow")}
              </Button>
            )
          ) : (
            <span className="text-primary text-sm underline">{t("tasks.see")}</span>
          )}
        </summary>
        <div className="space-y-3 border-t p-4 text-sm">
          {q?.error && <p className="rounded-lg border border-red-300 bg-red-50 p-2 text-xs font-medium text-red-900" role="alert">{q.error}</p>}
          {b ? b.node : <ManualBody fix={r.fix} view={view} />}
        </div>
      </details>
    )
  }
  const needsConnect = view.site.platform_used === "shopify" && Boolean(view.shopify?.enabled) && !view.shopify?.connected
  return (
    <div className="space-y-3">
      {needsConnect && (
        <div className="border-primary/40 bg-primary/5 space-y-2 rounded-xl border p-4" data-testid="fixer-connect">
          <div className="font-medium">{t("tasks.connect.title")}</div>
          <p className="text-muted-foreground text-xs">{t("tasks.connect.sub")}</p>
          <Button onClick={onConnect} disabled={connecting}>
            {connecting && <Loader2 className="animate-spin" />} {t("shopify.connect")}
          </Button>
        </div>
      )}
      {rows.length > 0 && (
        <div className="border-primary/40 bg-primary/5 space-y-3 rounded-xl border p-4" data-testid="fixer-all">
          <div className="font-medium">{finished ? t("tasks.all.finished") : t("tasks.all.title")}</div>
          <p className="text-muted-foreground text-xs">{finished ? t("tasks.all.finishedSub", { n: rows.length }) : t("tasks.all.sub", { n: rows.length })}</p>
          {(running || finished) && (
            <div className="space-y-1" aria-live="polite">
              <div className="bg-muted h-2 overflow-hidden rounded-full">
                <i className="bg-primary block h-full transition-all" style={{ width: `${(100 * doneN) / Math.max(1, rows.length)}%` }} />
              </div>
              <div className="text-muted-foreground text-xs tabular-nums">{t("tasks.all.progress", { a: doneN, b: rows.length })}</div>
            </div>
          )}
          {!finished && (
            <Button disabled={running} onClick={() => (needsConnect ? onConnect() : void startAll())}>
              {running && <Loader2 className="animate-spin" />} {running ? t("tasks.all.working") : t("jobs.all.run")}
            </Button>
          )}
        </div>
      )}
      {head.map((r, i) => one(r, i + 1, false))}
      {more.length > 0 && (
        <details className="rounded-lg border">
          <summary className="cursor-pointer px-4 py-3 text-sm font-medium">{t("tasks.more", { n: more.length })}</summary>
          <div className="space-y-3 border-t p-3">{more.map((r, i) => one(r, head.length + i + 1, false))}</div>
        </details>
      )}
      {later.length > 0 && (
        <details className="text-muted-foreground rounded-lg border">
          <summary className="cursor-pointer px-4 py-3 text-sm">{t("tasks.later", { n: later.length })}</summary>
          <div className="space-y-3 border-t p-3">
            <p className="text-xs">{t("tasks.later.sub")}</p>
            {later.map((r, i) => one(r, head.length + more.length + i + 1, false))}
          </div>
        </details>
      )}
      {view.done.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {view.done.map((id) => (
            <Badge key={id} variant="success">
              <Check className="size-3" /> {view.latest.checks.find((c) => c.id === id)?.name ?? id}
            </Badge>
          ))}
        </div>
      )}
      {held.length > 0 && (
        <details className="text-muted-foreground rounded-lg border">
          <summary className="cursor-pointer px-4 py-3 text-sm">{t("tasks.held", { n: held.length })}</summary>
          <div className="space-y-2 border-t p-4 text-xs">
            <p>{t("tasks.held.sub")}</p>
            <ul className="list-disc space-y-1 pl-5">
              {held.map((f) => (
                <li key={f.check_id}>{pick<string>(f, "title")}</li>
              ))}
            </ul>
          </div>
        </details>
      )}
      {fx.probe && (
        <details className="rounded-lg border">
          <summary className="text-muted-foreground cursor-pointer px-4 py-3 text-sm">{t("tasks.advanced")}</summary>
          <div className="border-t p-4">{fx.probe}</div>
        </details>
      )}
    </div>
  )
}

/** Under the store's name, when the store is behind its storefront password: the field for it, and where a refusal is said. Nothing when the store is open. */
function StorefrontInline({ view, busy, running, notice, detail, onSet, onClear }: { view: SiteView; busy: boolean; running: boolean; notice: string; detail: string; onSet: (password: string) => void; onClear: () => void }) {
  const { t } = useI18n()
  const [password, setPassword] = useState("")
  const sf = view.storefront
  if (!sf?.enabled || view.site.platform_used !== "shopify" || !(sf.protected || sf.saved)) return null
  const reading = sf.saved && !sf.protected
  return (
    <div className="mt-2 space-y-1.5">
      {reading ? (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Check className="text-success size-3.5" aria-hidden="true" />
          <span className="text-muted-foreground">{t("storefront.saved")}</span>
          <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" disabled={busy} onClick={onClear}>
            {t("storefront.remove")}
          </Button>
        </div>
      ) : (
        <>
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              if (password) onSet(password)
            }}
          >
            <input
              type="password"
              autoComplete="off"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              aria-label={t("storefront.label")}
              placeholder={t("storefront.label")}
              className="border-input bg-background h-8 w-56 rounded-md border px-2.5 text-sm"
            />
            <Button type="submit" size="sm" disabled={busy || !password}>
              {running ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
              {t("storefront.read")}
            </Button>
          </form>
          <p className="text-muted-foreground text-xs">{t("storefront.short")}</p>
        </>
      )}
      {notice && <p className="text-destructive text-xs">{t(`storefront.notice.${notice}`)}</p>}
      {notice === "password_wrong" && detail && <p className="text-muted-foreground text-xs">{t("storefront.detail", { d: detail })}</p>}
    </div>
  )
}

/** Connecting the store, so that the Fixer can later put its files in the theme for the owner. Nothing is changed by connecting. */
function ThemesPanel({ token, view }: { token: string; view: SiteView }) {
  const { t } = useI18n()
  const [data, setData] = useState<ThemesAnswer | null>(null)
  const [chosen, setChosen] = useState("")
  const [working, setWorking] = useState("")
  const [error, setError] = useState("")
  const [signals, setSignals] = useState<Record<string, string>>({ "ai-train": "", search: "", "ai-input": "" })
  const open = (id: string) => {
    const p = view.packages?.[id]
    return Boolean(p && p.ready)
  }
  const hasCard = open("organization_completeness") || open("jsonld_organization")
  const hasSignals = open("content_signals")
  const answered = Object.values(signals).every((v) => v === "yes" || v === "no")
  const apply = async (what: "business_card" | "content_signals") => {
    setWorking(what)
    setError("")
    try {
      const r = await shopifyApply(token, chosen, what, what === "content_signals" ? signals : undefined)
      setData(r)
    } catch (err) {
      const code = err instanceof ScanFailure ? err.code : ""
      if (code === "no_permission") {
        setError(`${t("themes.apply.nopermission")} ${err instanceof ScanFailure ? err.message : ""}`.trim())
        setWorking("")
        return
      }
      setError(code === "reconnect" ? t("themes.reconnect") : code === "live_theme" ? t("themes.apply.live") : code === "no_head" ? t("themes.apply.nohead") : code === "robots_custom" ? t("themes.apply.custom") : code === "nothing_to_apply" ? t("themes.apply.nothing") : t("themes.apply.failed"))
    }
    setWorking("")
  }
  const run = async (kind: "list" | "look" | "backup", id = chosen) => {
    setWorking(kind)
    setError("")
    try {
      const r = kind === "backup" ? await shopifyBackup(token, id) : await shopifyThemes(token, id || undefined)
      setData(r)
      if (r.theme) setChosen(r.theme.id)
    } catch (err) {
      setError(err instanceof ScanFailure && err.code === "reconnect" ? t("themes.reconnect") : t("themes.failed"))
    }
    setWorking("")
  }
  const i = data?.inspection
  return (
    <div className="border-t pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="font-medium">{t("themes.title")}</div>
        <Button size="sm" variant="outline" disabled={working !== ""} onClick={() => void run("list", "")}>
          {working === "list" ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
          {t("themes.read")}
        </Button>
      </div>
      <p className="text-muted-foreground mt-1 text-xs">{t("themes.note")}</p>
      {data ? (
        <ul className="mt-2 space-y-1">
          {data.themes.map((th) => (
            <li key={th.id} className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className={`rounded border px-2 py-1 text-left text-xs ${chosen === th.id ? "border-primary bg-primary/5" : ""} ${th.role === "MAIN" ? "border-dashed" : ""}`}
                disabled={working !== ""}
                onClick={() => {
                  setChosen(th.id)
                  void run("look", th.id)
                }}
              >
                {th.name}
              </button>
              <span className="text-muted-foreground text-xs">
                {th.role === "MAIN" ? t("themes.live") : t("themes.copy")} · {new Date(th.updatedAt).toLocaleDateString()} · #{th.id.split("/").pop()?.slice(-4)}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {i && data?.theme ? (
        <div className="bg-muted/40 mt-3 space-y-1 rounded-md p-3 text-xs">
          <div>{i.layout.exists ? (i.layout.hasHead ? t("themes.layout.ok") : t("themes.layout.nohead")) : t("themes.layout.none")}</div>
          <div>{i.layout.rendersCard && i.cardSnippet ? t("themes.card.in") : t("themes.card.out")}</div>
          <div>{t(`themes.robots.${i.robots}`)}</div>
          <div className="pt-1">
            {data.backup?.length ? (
              <span>{t("themes.backup.done", { n: String(data.backup.length), d: new Date(data.backup[0]!.taken_at).toLocaleString() })}</span>
            ) : (
              <Button size="sm" disabled={working !== ""} onClick={() => void run("backup")}>
                {working === "backup" ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
                {t("themes.backup")}
              </Button>
            )}
          </div>
        </div>
      ) : null}
      {i && data?.theme && (data.backup?.length || data.theme.role === "MAIN") ? (
        <div className="mt-3 space-y-3 text-xs">
          {data.theme.role === "MAIN" ? (
            <p className="text-muted-foreground">{t("themes.apply.live")}</p>
          ) : (
            <>
              {hasCard ? (
                <div className="flex flex-wrap items-center gap-2">
                  <Button size="sm" disabled={working !== ""} onClick={() => void apply("business_card")}>
                    {working === "business_card" ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
                    {t("themes.apply.card")}
                  </Button>
                </div>
              ) : null}
              {hasSignals ? (
                <div className="space-y-2">
                  {(["ai-train", "search", "ai-input"] as const).map((k) => (
                    <label key={k} className="flex flex-wrap items-center gap-2">
                      <span>{t(`themes.signal.${k}`)}</span>
                      <select className="border-input bg-background h-8 rounded-md border px-2" value={signals[k]} onChange={(e) => setSignals({ ...signals, [k]: e.target.value })}>
                        <option value="">—</option>
                        <option value="yes">{t("themes.yes")}</option>
                        <option value="no">{t("themes.no")}</option>
                      </select>
                    </label>
                  ))}
                  <Button size="sm" disabled={working !== "" || !answered} onClick={() => void apply("content_signals")}>
                    {working === "content_signals" ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
                    {t("themes.apply.signals")}
                  </Button>
                </div>
              ) : null}
              {!hasCard && !hasSignals ? <p className="text-muted-foreground">{t("themes.apply.none")}</p> : null}
            </>
          )}
          {data.applied ? (
            <p role="status" className={data.applied.verified ? "text-emerald-700" : "text-destructive"}>
              {data.applied.verified ? t("themes.apply.ok", { n: String(data.applied.files.length) }) : t("themes.apply.unverified")}
            </p>
          ) : null}
        </div>
      ) : null}
      {error ? (
        <p className="text-destructive mt-2 text-xs" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  )
}

function ShopifyCard({ view, token, busy, onDisconnect, onClose }: { view: SiteView; token: string; busy: boolean; onDisconnect: () => void; onClose: () => void }) {
  const { t } = useI18n()
  const [shop, setShop] = useState(view.shopify?.suggested ?? "")
  const [working, setWorking] = useState(false)
  const [error, setError] = useState("")
  const connected = view.shopify?.connected
  const connect = async () => {
    if (!shop.trim()) return
    setWorking(true)
    setError("")
    try {
      // the private link stays in this tab, to come back to the page after Shopify
      try {
        sessionStorage.setItem(PENDING_KEY, token)
      } catch {
        /* without it the owner opens their page again from their own link */
      }
      const r = await shopifyConnect(token, shop.trim())
      window.location.assign(r.url)
    } catch (err) {
      setWorking(false)
      setError(err instanceof ScanFailure && err.code === "bad_shop" ? t("shopify.badShop") : t("shopify.failed"))
    }
  }
  return (
    <Card>
      <CardContent className="space-y-3 pt-6 text-sm">
        <div className="font-medium">{t("shopify.title")}</div>
        {connected ? (
          <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>{t("shopify.connected", { s: connected.shop })}</span>
            <span className="flex gap-2">
              <Button size="sm" variant="outline" disabled={busy} onClick={onDisconnect}>
                {t("shopify.disconnect")}
              </Button>
              <Button size="sm" variant="ghost" onClick={onClose}>
                {t("shopify.close")}
              </Button>
            </span>
          </div>
          <ThemesPanel token={token} view={view} />
          </>
        ) : (
          <>
            <p className="text-muted-foreground text-xs">{t("shopify.intro")}</p>
            <form
              className="flex flex-wrap gap-2"
              onSubmit={(e) => {
                e.preventDefault()
                void connect()
              }}
            >
              <input
                value={shop}
                onChange={(e) => setShop(e.target.value)}
                placeholder="my-store.myshopify.com"
                aria-label={t("shopify.address")}
                className="border-input bg-background h-9 min-w-64 flex-1 rounded-md border px-3 text-sm"
              />
              <Button type="submit" size="sm" disabled={working || !shop.trim()}>
                {working ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
                {t("shopify.connect")}
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={onClose}>
                {t("shopify.close")}
              </Button>
            </form>
            {error && <p className="text-destructive text-xs">{error}</p>}
          </>
        )}
      </CardContent>
    </Card>
  )
}

export function SitePage({ token, tab, go }: { token: string; tab: "audit" | "ask"; go: (hash: string) => void }) {
  const { t, pick } = useI18n()
  const [state, setState] = useState<State>({ kind: "loading" })
  const [busy, setBusy] = useState(false)
  // which action is running, so that only its own button shows it: every other button is only held until it is done
  const [working, setWorking] = useState("")
  const [copied, setCopied] = useState(false)
  const [ask, setAsk] = useState<AskState>({ kind: "idle" })
  const [notice, setNotice] = useState("")
  const [noticeDetail, setNoticeDetail] = useState("")
  const [shopifyOpen, setShopifyOpen] = useState(false)
  const [connecting, setConnecting] = useState(false)
  const [connectError, setConnectError] = useState("")
  // what Shopify answered when the owner came back from connecting, shown once
  const [flash] = useState(() => {
    try {
      const f = sessionStorage.getItem(FLASH_KEY) ?? ""
      sessionStorage.removeItem(FLASH_KEY)
      return f
    } catch {
      return ""
    }
  })

  const fail = (err: unknown) => {
    const f = err instanceof ScanFailure ? err : new ScanFailure("failed", "failed")
    setState({ kind: "error", code: f.code, message: f.message })
  }

  useEffect(() => {
    const controller = new AbortController()
    setState({ kind: "loading" })
    getSite(token, controller.signal)
      .then((view) => setState({ kind: "ready", view }))
      .catch((err: Error) => err.name !== "AbortError" && fail(err))
    return () => controller.abort()
  }, [token])

  const act = useCallback(
    async (job: () => Promise<SiteView>, label = ""): Promise<SiteView | undefined> => {
      setBusy(true)
      setWorking(label)
      setNotice("")
      setNoticeDetail("")
      try {
        const view = await job()
        setState({ kind: "ready", view })
        return view
      } catch (err) {
        // a password that was refused or has changed is said on the page, which stays where it is
        if (err instanceof ScanFailure && SOFT.includes(err.code)) {
          setNotice(err.code)
          // what the store answered, by status and cookie names only: it helps to see why a password that is right was refused
          const d = (err.body as { detail?: unknown } | undefined)?.detail
          setNoticeDetail(typeof d === "string" ? d : "")
        } else fail(err)
        return undefined
      } finally {
        setBusy(false)
        setWorking("")
      }
    },
    []
  )

  // Asking AI assistants starts only when the owner presses the button: every run uses a daily allowance shared by all websites.
  // The pages tell who and where the business is, and its homepage what it sells.
  const startAsk = useCallback(
    async () => {
      setAsk({ kind: "running", done: 0, total: 6 })
      try {
        const view = await runAsk(token, (p) => setAsk({ kind: "running", ...p }))
        setState({ kind: "ready", view })
        setAsk({ kind: "idle" })
      } catch (err) {
        const f = err instanceof ScanFailure ? err : new ScanFailure("failed", "failed")
        if (f.code === "need_profile") setAsk({ kind: "need", hint: (f.body as { hint: Extract<AskState, { kind: "need" }>["hint"] }).hint })
        else setAsk({ kind: "error", code: f.code, message: f.message })
      }
    },
    [token]
  )

  // The store is already known from the address that was typed at the start: one press goes straight to Shopify's approval page.
  const connectNow = async () => {
    setConnecting(true)
    setConnectError("")
    try {
      try {
        sessionStorage.setItem(PENDING_KEY, token)
      } catch {
        /* without it the owner opens their page again from their own link */
      }
      window.location.assign((await shopifyConnect(token)).url)
    } catch (err) {
      setConnecting(false)
      setConnectError(err instanceof ScanFailure && err.code === "bad_shop" ? "badShop" : "failed")
      setShopifyOpen(true)
    }
  }
  const [justChecked, setJustChecked] = useState(false)
  const recheck = async () => {
    await act(() => rescanSite(token), "recheck")
    setJustChecked(true)
  }

  if (state.kind === "loading") {
    return (
      <div className="text-muted-foreground flex items-center gap-2 py-12 text-sm" role="status">
        <Loader2 className="size-4 animate-spin" /> {t("common.loading")}
      </div>
    )
  }
  if (state.kind === "error") {
    return (
      <Card>
        <CardContent className="space-y-3 text-sm" role="alert">
          <div className="text-destructive font-medium">
            {state.code === "not_found" ? t("site.notFound") : t("site.loadError", { e: state.code === "too_many" ? t("scan.error.too_many") : state.message })}
          </div>
          <Button variant="outline" size="sm" onClick={() => go("#/")}>
            {t("site.again")}
          </Button>
        </CardContent>
      </Card>
    )
  }

  const { view } = state
  const audit = view.latest
  const fixes = audit.fixes ?? []
  const open = fixes.filter((f) => f.status !== "platform_held")
  const link = `${location.origin}${location.pathname}#/s/${token}`
  const first = view.baseline
  const rechecked = view.history.length > 1
  // a store behind its password: the score would read the password page, so nothing but the password is asked until it is given
  const gated = Boolean(view.storefront?.enabled && view.site.platform_used === "shopify" && view.storefront.protected)
  const doneCount = open.filter((f) => view.done.includes(f.check_id)).length

  const asker = view.asker
  const askerOn = asker.enabled
  const ranked = mostImportant(fixes, audit.checks, (f) => view.done.includes(f.check_id))
  const topNames = ranked.slice(0, 3).map((r) => pick<string>(r.fix, "title")).join(", ")
  const easyLeft = ranked.filter((r) => r.meta.effort === "easy").length
  const score = Math.max(0, Math.min(100, audit.score ?? 0))
  const previous = view.history.length > 1 ? view.history[view.history.length - 2] : undefined
  const bd = audit.breakdown
  const tiers: [string, string, typeof bd.essential][] = [
    ["essential", t("fix.badge.high"), bd.essential],
    ["recommended", t("fix.badge.medium"), bd.recommended],
    ["bonus", t("fix.badge.low"), bd.bonus],
  ]
  const sum = tiers.reduce((a, [, , x]) => ({ total: a.total + x.total, passing: a.passing + x.passing, partial: a.partial + x.partial, failed: a.failed + x.failed }), { total: 0, passing: 0, partial: 0, failed: 0 })
  const current = tab === "ask" && askerOn ? "ask" : "audit"
  const openLeft = open.length - doneCount

  const tabLink = (id: "audit" | "ask", label: string, sub: string) => (
    <a
      key={id}
      href={`#/s/${token}${id === "ask" ? "/ask" : ""}`}
      aria-current={current === id ? "page" : undefined}
      className={cn(
        "-mb-px flex flex-col border-b-2 px-4 py-2 text-sm transition-colors sm:flex-row sm:items-baseline sm:gap-2",
        current === id ? "border-chart-1 text-foreground font-semibold" : "text-muted-foreground hover:text-foreground border-transparent"
      )}
    >
      <span>{label}</span>
      <span className="text-muted-foreground text-xs font-normal">{sub}</span>
    </a>
  )

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">{view.site.host}</h1>
            <p className="text-muted-foreground text-sm">{t("site.checked", { d: fmtDate(audit.scanned_at.slice(0, 10)) })}{view.site.platform_used ? ` · ${PLATFORM_NAME[view.site.platform_used] ?? view.site.platform_used}${view.site.platform ? "" : t("site.detected")}` : ""}</p>
            {connectError && !shopifyOpen && <p className="text-destructive mt-1 text-xs">{t(`shopify.${connectError}`)}</p>}
            {!gated && <StorefrontInline view={view} busy={busy} running={working === "password"} notice={notice} detail={noticeDetail} onSet={(pw) => void act(() => passwordSet(token, pw), "password")} onClear={() => void act(() => passwordClear(token), "password")} />}
            <p className="text-muted-foreground mt-1 text-xs">{t("site.linkShort")}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {view.shopify?.enabled && view.site.platform_used === "shopify" &&
              (view.shopify.connected ? (
                <Button size="sm" variant="outline" className="border-success text-success gap-1.5" title={view.shopify.connected.shop} onClick={() => setShopifyOpen((o) => !o)}>
                  <Check className="size-4" aria-hidden="true" /> {t("shopify.badge")}
                </Button>
              ) : (
                <Button size="sm" variant="outline" className="gap-1.5" disabled={connecting} onClick={() => (view.shopify?.suggested ? void connectNow() : setShopifyOpen((o) => !o))}>
                  {connecting ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <Store className="size-4" aria-hidden="true" />} {t("shopify.connect")}
                </Button>
              ))}
            <Button
              size="sm"
              variant="outline"
              title={t("site.linkSub")}
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(link)
                  setCopied(true)
                  setTimeout(() => setCopied(false), 2500)
                } catch {
                  /* the link is in the address bar anyway */
                }
              }}
            >
              {copied ? <Check /> : <Copy />} {copied ? t("audit.copied") : t("site.copyLink")}
            </Button>
            {current === "audit" && (
              <Button onClick={recheck} disabled={busy} className="gap-2">
                {working === "recheck" ? <Loader2 className="animate-spin" /> : <RefreshCw />} {working === "recheck" ? t("site.rechecking") : t("site.recheck")}
              </Button>
            )}
          </div>
        </div>
        {askerOn && (
          <nav className="flex flex-wrap border-b" aria-label={view.site.host}>
            {tabLink("audit", t("site.tab.audit"), openLeft > 0 ? t("site.tab.todo", { n: openLeft }) : "")}
            {tabLink(
              "ask",
              t("site.tab.ask"),
              ask.kind === "running"
                ? t("site.tab.asking", { done: ask.done, total: ask.total })
                : asker.latest
                  ? t("site.tab.named", { named: asker.latest.named, answered: asker.latest.answered })
                  : t("site.tab.notAsked")
            )}
          </nav>
        )}
      </div>

      {current === "ask" ? (
        <AskerSection token={token} view={view} ask={ask} onAsk={() => void startAsk()} onView={(v) => setState({ kind: "ready", view: v })} goAudit={() => go(`#/s/${token}`)} />
      ) : gated ? (
        <Card data-testid="storefront-gate">
          <CardContent className="space-y-3">
            <h2 className="text-lg font-semibold">{t("storefront.title")}</h2>
            <p className="text-muted-foreground text-sm">{t("storefront.intro")}</p>
            <StorefrontInline view={view} busy={busy} running={working === "password"} notice={notice} detail={noticeDetail} onSet={(pw) => void act(() => passwordSet(token, pw), "password")} onClear={() => void act(() => passwordClear(token), "password")} />
          </CardContent>
        </Card>
      ) : (
        <>
          <div className="space-y-4" data-testid="audit-score">
            {justChecked && previous && previous.score !== null && audit.score !== null && (
              <div className={`rounded-xl border p-3 text-sm ${audit.score > previous.score ? "border-emerald-300 bg-emerald-50 text-emerald-950" : audit.score < previous.score ? "border-red-300 bg-red-50 text-red-900" : "bg-muted"}`} role="status" data-testid="score-compare">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="font-medium">{t("site.cmp.title")}</span>
                  <span className="tabular-nums">
                    {t("site.cmp.before")} <b>{previous.score}</b> → {t("site.cmp.after")} <b>{audit.score}</b>
                    {" "}({audit.score >= previous.score ? "+" : ""}{Math.round((audit.score - previous.score) * 10) / 10})
                  </span>
                  <button type="button" className="text-muted-foreground ml-auto text-xs underline" onClick={() => setJustChecked(false)}>{t("site.cmp.hide")}</button>
                </div>
                <p className="mt-1 text-xs">{audit.score > previous.score ? t("site.cmp.up") : audit.score < previous.score ? t("site.cmp.down") : t("site.cmp.same")}</p>
              </div>
            )}
            <div className="grid gap-4 lg:grid-cols-[3fr_2fr]">
              <Panel icon={Gauge} title={t("site.p.score")} aside={<span className="text-muted-foreground text-xs">{t("site.p.asOf", { d: fmtDate(audit.scanned_at.slice(0, 10)) })}</span>}>
                <BigStat value={audit.score === null ? "–" : String(audit.score)} unit="/100" pill={<Pill tone={audit.label === "strong" ? "good" : audit.label === "needs_work" ? "mid" : "bad"}>{t(`site.chip.${audit.label}`)}</Pill>} />
                <div className="space-y-0.5">
                  {first && first.score !== null && audit.score !== null && rechecked ? (
                    <Delta now={audit.score} before={first.score} text={(d, b) => t("site.delta.first", { d, b })} same={t("site.delta.firstSame", { b: first.score })} />
                  ) : (
                    <p className="text-muted-foreground text-xs">{t("site.delta.none")}</p>
                  )}
                  {previous && previous.score !== null && audit.score !== null && view.history.length > 2 && (
                    <Delta now={audit.score} before={previous.score} small text={(d, b) => t("site.delta.prev", { d, b })} same={t("site.delta.prevSame", { b: previous.score })} />
                  )}
                </div>
                {audit.score !== null && <ZoneBar share={score} cuts={[60, 80]} labels={[t("site.scale.low"), t("site.scale.mid"), t("site.scale.high")]} />}
                <div className="grid grid-cols-2 divide-x divide-y rounded-xl border sm:grid-cols-3 sm:divide-y-0">
                  {[
                    [t("site.m.pass"), String(sum.passing), "text-emerald-700"],
                    [t("site.m.held"), String(fixes.filter((f) => f.status === "platform_held").length), "text-sky-700"],
                    [t("site.m.todo"), String(openLeft), "text-red-700"],
                  ].map(([label, value, tone]) => (
                    <div key={label} className="px-3 py-2.5">
                      <div className="text-muted-foreground text-xs">{label}</div>
                      <div className={cn("text-xl font-semibold tabular-nums", tone)}>{value}</div>
                    </div>
                  ))}
                </div>
                {rechecked && view.done.length > 0 && <p className="text-success text-sm">{t("site.doneSince", { n: view.done.length })}</p>}
              </Panel>

              <Panel icon={ListChecks} title={t("site.p.cats")}>
                <div className="space-y-3">
                  {tiers.map(([key, label, tier]) => (
                    <div key={key} className="space-y-1">
                      <div className="flex items-baseline justify-between text-xs">
                        <span className="font-medium">{label}</span>
                        <span className="text-muted-foreground tabular-nums">{tier.passing}/{tier.total}</span>
                      </div>
                      <div className="bg-muted flex h-3 overflow-hidden rounded-full">
                        <i className="bg-emerald-500" style={{ width: `${tier.total ? (100 * tier.passing) / tier.total : 0}%` }} />
                        <i className="bg-amber-400" style={{ width: `${tier.total ? (100 * tier.partial) / tier.total : 0}%` }} />
                      </div>
                    </div>
                  ))}
                </div>
                {audit.label !== "strong" && ranked.length > 0 && <p className="text-sm">{t("site.verdict.top", { names: topNames })}</p>}
                {ranked.length > 0 && <p className="text-muted-foreground text-xs">{t("site.verdict.easy", { e: easyLeft, n: ranked.length })}</p>}
              </Panel>
            </div>
          </div>

          {flash && (
            <p className={cn("rounded-lg border p-3 text-sm", flash === "ok" ? "border-success text-success" : "border-destructive text-destructive")}>{t(`shopify.flash.${flash}`)}</p>
          )}
          {notice && !(view.storefront?.protected || view.storefront?.saved) && <p className="text-destructive text-sm">{t(`storefront.notice.${notice}`)}</p>}
          {shopifyOpen && view.shopify?.enabled && view.site.platform_used === "shopify" && (
            <ShopifyCard view={view} token={token} busy={busy} onDisconnect={() => void act(() => shopifyDisconnect(token))} onClose={() => setShopifyOpen(false)} />
          )}

          <section className="space-y-3">
            <div>
              <h2 className="text-lg font-semibold">{t("tasks.title")}</h2>
              <p className="text-muted-foreground text-sm">{t("tasks.sub")}</p>
            </div>
            <TaskList view={view} token={token} onView={(v) => setState({ kind: "ready", view: v })} onRecheck={() => recheck()} onConnect={() => void connectNow()} connecting={connecting} />
          </section>


        </>
      )}

      <div className="text-center">
        <Button variant="outline" onClick={() => go("#/")}>
          {t("site.again")}
        </Button>
      </div>
    </div>
  )
}
