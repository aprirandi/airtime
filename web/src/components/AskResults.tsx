import { ArrowRight, MessageCircleQuestion, Swords, Wrench, ListChecks } from "lucide-react"

import { BigStat, Metric, Panel, Pill, ZoneBar, type Tone } from "@/components/Dash"
import { mostImportant } from "@/components/FixList"
import { Button } from "@/components/ui/button"
import { fmtDate } from "@/lib/format"
import { useI18n } from "@/lib/i18n"
import type { AskerRunView, SiteView } from "@/lib/types"
import { cn } from "@/lib/utils"
import { FIXER_IDS, THEME_TASK } from "@/pages/FixerJobs"

/** The results of asking AI: how often you are named, who else is, and what the Fixer does about the gaps. */
export function AskResults({ view, latest, goAudit }: { view: SiteView; latest: AskerRunView; goAudit?: () => void }) {
  const { t, pick } = useI18n()
  const history = view.asker.history
  const first = history[0]
  const share = latest.answered ? Math.round((100 * latest.named) / latest.answered) : 0
  const tone: Tone = latest.answered === 0 ? "none" : share >= 67 ? "good" : share >= 34 ? "mid" : "bad"
  const verdict = tone === "good" ? t("ask.v.good") : tone === "mid" ? t("ask.v.mid") : tone === "bad" ? t("ask.v.bad") : t("ask.v.none")
  const top = latest.rivals[0]
  const failed = latest.items.filter((i) => i.failed).length

  const open = mostImportant(view.latest.fixes ?? [], view.latest.checks, (f) => view.done.includes(f.check_id))
  const all = (view.latest.fixes ?? []).filter((f) => f.status !== "platform_held" && FIXER_IDS.includes(f.check_id))
  const fixerDone = all.filter((f) => view.done.includes(f.check_id)).length
  const fixerOpen = open.filter((r) => FIXER_IDS.includes(r.fix.check_id))
  const rows = [...fixerOpen, ...open.filter((r) => !FIXER_IDS.includes(r.fix.check_id))].slice(0, 4)
  const lastTwo = history.length > 1 ? history[history.length - 2] : null

  const step = (n: number, title: string, body: string, state: "done" | "now" | "next") => (
    <li className={cn("flex-1 space-y-1 rounded-xl border p-3", state === "now" && "border-primary bg-primary/5", state === "next" && "border-dashed opacity-80")}>
      <div className="flex items-center gap-2 text-xs font-semibold">
        <span className={cn("flex size-5 items-center justify-center rounded-full text-[11px]", state === "next" ? "bg-muted" : "bg-primary text-primary-foreground")}>{n}</span>
        {title}
      </div>
      <p className="text-sm">{body}</p>
    </li>
  )

  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-[3fr_2fr]">
        <Panel icon={MessageCircleQuestion} title={t("ask.p.named")} aside={<span className="text-muted-foreground text-xs">{t("ask.lastRun", { d: fmtDate(latest.ran_at.slice(0, 10)) })}</span>} testId="ask-score">
          <BigStat value={`${latest.named}/${latest.answered}`} pill={<Pill tone={tone}>{verdict}</Pill>} note={latest.named === 0 ? t("ask.none") : undefined} />
          <ZoneBar share={share} labels={[t("ask.z.low"), t("ask.z.mid"), t("ask.z.high")]} />
          <div className="divide-y rounded-xl border px-3 sm:grid sm:grid-cols-2 sm:divide-x sm:divide-y-0 [&>*]:sm:px-3">
            <Metric label={t("ask.m.share")} value={`${share}%`} />
            <Metric label={t("ask.m.top")} value={top ? `${top.name} · ${top.count}` : "–"} tone={top ? "text-destructive" : undefined} />
            <div className="hidden border-t sm:block sm:col-span-2" />
            <Metric label={t("ask.m.asked")} value={String(latest.asked)} />
            <Metric label={t("ask.m.failed")} value={String(failed)} />
          </div>
        </Panel>

        <Panel icon={Swords} title={t("ask.rivals")} testId="ask-bars">
          <div className="space-y-2.5">
            {[{ name: t("ask.you"), count: latest.named, us: true }, ...latest.rivals.slice(0, 5).map((r) => ({ ...r, us: false }))].map((r) => (
              <div key={r.name} className="grid grid-cols-[7rem_minmax(0,1fr)_auto] items-center gap-2 text-xs">
                <span className={cn("truncate", r.us && "font-semibold")}>{r.name}</span>
                <span className="bg-muted block h-3 rounded-full">
                  <i className={cn("block h-3 rounded-full", r.us ? "bg-primary" : "bg-red-400")} style={{ width: `${latest.answered ? Math.max(3, Math.round((100 * r.count) / latest.answered)) : 0}%` }} />
                </span>
                <b className="tabular-nums">{r.count}/{latest.answered}</b>
              </div>
            ))}
            {latest.rivals.length === 0 && !latest.readOthers && <p className="text-muted-foreground text-xs">{t("ask.noRivals")}</p>}
          </div>
        </Panel>
      </div>

      <Panel icon={Wrench} title={t("ask.fx.title")} aside={goAudit && <Button size="sm" variant="outline" onClick={goAudit}>{t("ask.fx.open")} <ArrowRight className="size-3.5" /></Button>} testId="ask-fixer">
        <ol className="flex flex-col gap-2 md:flex-row">
          {step(1, t("ask.fx.s1"), t("ask.fx.s1b", { n: latest.answered - latest.named, a: latest.answered }), "done")}
          {step(2, t("ask.fx.s2"), fixerOpen.length > 0 ? t("ask.fx.s2open", { n: fixerOpen.length, d: fixerDone }) : t("ask.fx.s2done", { d: fixerDone }), fixerOpen.length > 0 ? "now" : "done")}
          {step(3, t("ask.fx.s3"), lastTwo ? t("ask.fx.s3cmp", { n1: lastTwo.named, a1: lastTwo.answered, n2: latest.named, a2: latest.answered }) : t("ask.fx.s3first"), "next")}
        </ol>
        {rows.length > 0 && (
          <ul className="divide-y rounded-xl border text-sm">
            {rows.map((r) => {
              const theme = r.fix.check_id === THEME_TASK
              const doable = FIXER_IDS.includes(r.fix.check_id) && !theme
              return (
                <li key={r.fix.check_id} className="flex items-center gap-3 px-3 py-2">
                  <ListChecks className="text-muted-foreground size-4 shrink-0" aria-hidden="true" />
                  <span className="min-w-0 flex-1">{pick<string>(r.fix, "title")}</span>
                  <Pill tone={doable ? "mid" : "none"}>{doable ? t("ask.fx.byFixer") : theme ? t("tasks.kind.dev") : t("ask.fx.byYou")}</Pill>
                </li>
              )
            })}
          </ul>
        )}
        <p className="text-muted-foreground text-xs">{t("ask.fx.note")}</p>
      </Panel>

      {history.length > 1 && first && (
        <Panel title={t("ask.link.title")}>
          <ul className="space-y-1 text-sm">
            {history.map((h, i) => (
              <li key={h.ran_at} className={i === history.length - 1 ? "font-medium" : "text-muted-foreground"}>
                {t("ask.link.row", { d: fmtDate(h.ran_at.slice(0, 10)), s: h.audit_score ?? "–", n: h.named, a: h.answered })}
              </li>
            ))}
          </ul>
          <p className="text-muted-foreground text-xs">{t("ask.link.caveat")}</p>
        </Panel>
      )}

      <p className="text-muted-foreground text-xs">{t("ask.vary")}</p>
    </div>
  )
}
