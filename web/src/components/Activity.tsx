import { useState } from "react"
import { Check, ClipboardList, Eye, MessageCircleQuestion, PenLine, ScanSearch, ShieldCheck, TrendingUp, UserCheck, Wrench } from "lucide-react"

import { Card, CardContent } from "@/components/ui/card"
import { fmtDate } from "@/lib/format"
import { useI18n } from "@/lib/i18n"
import type { SiteView } from "@/lib/types"
import { cn } from "@/lib/utils"

const day = (iso: string) => iso.slice(0, 10)
const round1 = (n: number) => Math.round(n * 10) / 10
const sign = (n: number) => `${n > 0 ? "+" : ""}${round1(n)}`

/** What Airtime did for this site, step by step, with the result of each step and what was checked. Every number comes from the page's own data. */
export function WorkStrip({ view, openTasks }: { view: SiteView; openTasks: number }) {
  const { t } = useI18n()
  const checks = view.latest.checks
  const passed = checks.filter((c) => c.result === "pass").length
  const ask = view.asker.latest
  const rival = ask?.rivals[0]
  const done = view.done.length
  const steps: { key: string; icon: typeof ScanSearch; result: string; check?: string; state: "done" | "wait" | "idle" }[] = [
    { key: "auditor", icon: ScanSearch, result: t("work.r.auditor", { p: passed, n: checks.length }), check: t("work.c.auditor"), state: "done" },
    { key: "asker", icon: MessageCircleQuestion, result: ask ? t("work.r.asker", { n: ask.named, a: ask.answered }) : t("work.r.askerNone"), check: ask ? t("work.c.asker") : undefined, state: ask ? "done" : "idle" },
    { key: "analyst", icon: Eye, result: rival ? t("work.r.analyst", { name: rival.name, n: rival.count }) : ask ? t("work.r.analystNone") : t("work.r.waitAsk"), state: ask ? "done" : "idle" },
    { key: "planner", icon: ClipboardList, result: t("work.r.planner", { n: openTasks }), check: t("work.c.planner"), state: "done" },
    { key: "owner", icon: UserCheck, result: t("work.r.owner"), state: openTasks > 0 ? "wait" : "done" },
    { key: "fixer", icon: Wrench, result: t("work.r.fixer", { n: done }), check: done > 0 ? t("work.c.fixer") : undefined, state: done > 0 ? "done" : "idle" },
    { key: "reporter", icon: TrendingUp, result: t("work.r.reporter", { d: fmtDate(day(view.latest.scanned_at)) }), state: "done" },
  ]
  const checked = steps.filter((s) => s.check)
  return (
    <section className="space-y-3" data-testid="work-strip">
      <div>
        <h2 className="text-lg font-semibold">{t("work.title")}</h2>
        <p className="text-muted-foreground text-sm">{t("work.sub")}</p>
      </div>
      <ol className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {steps.map((s, i) => (
          <li key={s.key} className={cn("space-y-1 rounded-xl border p-3", s.state === "wait" && "border-dashed border-amber-400 bg-amber-50/60", s.state === "idle" && "opacity-70")}>
            <div className="flex items-center gap-2">
              <span className={cn("flex size-7 shrink-0 items-center justify-center rounded-full", s.state === "done" ? "bg-primary text-primary-foreground" : "bg-muted")}>
                <s.icon className="size-4" aria-hidden="true" />
              </span>
              <span className="text-sm font-medium">
                {i + 1}. {t(`work.n.${s.key}`)}
              </span>
            </div>
            <p className="text-muted-foreground text-xs">{t(`work.d.${s.key}`)}</p>
            <p className="text-sm font-medium">{s.result}</p>
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap items-start gap-x-2 gap-y-1 rounded-xl border border-violet-300 bg-violet-50 p-3 text-xs text-violet-950">
        <span className="flex items-center gap-1 font-semibold">
          <ShieldCheck className="size-4" aria-hidden="true" /> {t("work.master")}
        </span>
        {checked.map((s) => (
          <span key={s.key} className="flex items-center gap-1">
            <Check className="size-3" aria-hidden="true" /> {s.check}
          </span>
        ))}
      </div>
    </section>
  )
}

/** The short report: where the score and the AI mentions stand now, compared with the first check, and the next thing to do. */
export function DailyReport({ view, next }: { view: SiteView; next: string }) {
  const { t } = useI18n()
  const now = view.latest.score
  const first = view.baseline?.score ?? null
  const changed = now !== null && first !== null && view.history.length > 1 ? now - first : null
  const ask = view.asker.latest
  const askBefore = view.asker.history.length > 1 ? view.asker.history[view.asker.history.length - 2] : null
  const open = (view.latest.fixes ?? []).filter((f) => f.status !== "platform_held")
  const doneNow = open.filter((f) => view.done.includes(f.check_id)).length
  const tile = (label: string, value: string, note: string, tone = "") => (
    <div className="rounded-lg border bg-background p-3">
      <div className="text-muted-foreground text-xs">{label}</div>
      <div className={cn("text-2xl font-semibold tabular-nums", tone)}>{value}</div>
      <div className="text-muted-foreground text-xs">{note}</div>
    </div>
  )
  return (
    <Card data-testid="daily-report">
      <CardContent className="space-y-3">
        <div>
          <h2 className="text-lg font-semibold">{t("report.title")}</h2>
          <p className="text-muted-foreground text-xs">{t("report.sub", { d: fmtDate(day(view.latest.scanned_at)) })}</p>
        </div>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {tile(t("report.score"), now === null ? "–" : String(now), changed === null ? t("report.first") : changed === 0 ? t("report.same") : t("report.since", { d: sign(changed) }), changed !== null && changed > 0 ? "text-success" : changed !== null && changed < 0 ? "text-destructive" : "")}
          {tile(t("report.named"), ask ? `${ask.named}/${ask.answered}` : "–", ask ? (askBefore ? t("report.namedBefore", { n: askBefore.named, a: askBefore.answered }) : t("report.firstAsk")) : t("report.notAsked"))}
          {tile(t("report.done"), `${doneNow}/${open.length}`, t("report.doneNote"))}
          {tile(t("report.left"), String(Math.max(0, open.length - doneNow)), t("report.leftNote"))}
        </div>
        {next && (
          <p className="text-sm">
            <span className="font-medium">{t("report.next")}</span> {next}
          </p>
        )}
        <p className="text-muted-foreground text-xs">{t("report.daily")}</p>
      </CardContent>
    </Card>
  )
}

/** Everything Airtime did on this page, newest first, in plain words. */
export function ActivityLog({ view }: { view: SiteView }) {
  const { t } = useI18n()
  const [all, setAll] = useState(false)
  type Row = { at: string; text: string }
  const rows: Row[] = []
  view.history.forEach((h, i) => {
    const before = i > 0 ? view.history[i - 1].score : null
    rows.push({
      at: h.scanned_at,
      text: h.score === null ? t("log.scan") : before === null || i === 0 ? t("log.scanFirst", { s: h.score }) : t("log.scanNext", { s: h.score, d: sign(h.score - (before ?? h.score)) }),
    })
  })
  view.asker.history.forEach((h) => rows.push({ at: h.ran_at, text: t("log.ask", { n: h.named, a: h.answered }) }))
  if (view.shopify?.connected) rows.push({ at: view.shopify.connected.connected_at, text: t("log.shopify", { shop: view.shopify.connected.shop }) })
  if (view.done.length > 0) rows.push({ at: view.latest.scanned_at, text: t("log.done", { n: view.done.length }) })
  rows.sort((a, b) => (a.at < b.at ? 1 : -1))
  const shown = all ? rows : rows.slice(0, 6)
  const when = (iso: string) => new Date(iso).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })
  return (
    <details className="rounded-lg border" data-testid="activity-log">
      <summary className="cursor-pointer px-4 py-3 font-medium">
        <PenLine className="mr-2 inline size-4" aria-hidden="true" />
        {t("log.title")} <span className="text-muted-foreground text-sm font-normal">· {t("log.sub", { n: rows.length })}</span>
      </summary>
      <ul className="divide-y border-t text-sm">
        {shown.map((r, i) => (
          <li key={`${r.at}-${i}`} className="flex flex-wrap items-baseline gap-x-3 px-4 py-2">
            <span className="text-muted-foreground w-36 shrink-0 text-xs tabular-nums">{when(r.at)}</span>
            <span>{r.text}</span>
          </li>
        ))}
      </ul>
      {rows.length > 6 && !all && (
        <button type="button" className="text-primary w-full border-t px-4 py-2 text-left text-sm underline" onClick={() => setAll(true)}>
          {t("log.more", { n: rows.length - 6 })}
        </button>
      )}
    </details>
  )
}
