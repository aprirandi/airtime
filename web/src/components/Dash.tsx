import type { LucideIcon } from "lucide-react"
import type { ReactNode } from "react"

import { cn } from "@/lib/utils"

/** A dashboard panel: an icon and a title in a header, then the content. */
export function Panel({ icon: Icon, title, aside, children, className, testId }: { icon?: LucideIcon; title: string; aside?: ReactNode; children: ReactNode; className?: string; testId?: string }) {
  return (
    <section className={cn("bg-card space-y-4 rounded-2xl border p-5 shadow-xs", className)} data-testid={testId}>
      <header className="flex items-center justify-between gap-3">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          {Icon && <Icon className="text-muted-foreground size-4" aria-hidden="true" />}
          {title}
        </h3>
        {aside}
      </header>
      {children}
    </section>
  )
}

const TONES = {
  good: "bg-emerald-100 text-emerald-800",
  mid: "bg-amber-100 text-amber-900",
  bad: "bg-red-100 text-red-800",
  none: "bg-muted text-muted-foreground",
} as const
export type Tone = keyof typeof TONES

export function Pill({ tone = "none", children }: { tone?: Tone; children: ReactNode }) {
  return <span className={cn("rounded-md px-2 py-0.5 text-[11px] font-semibold tracking-wide uppercase", TONES[tone])}>{children}</span>
}

/** A big number with a unit and a short verdict next to it. */
export function BigStat({ value, unit, pill, note }: { value: string; unit?: string; pill?: ReactNode; note?: string }) {
  return (
    <div className="flex flex-wrap items-end gap-x-3 gap-y-1">
      <div className="text-4xl font-semibold tabular-nums">
        {value}
        {unit && <span className="text-muted-foreground text-xl font-normal">{unit}</span>}
      </div>
      {pill}
      {note && <p className="text-muted-foreground w-full text-xs">{note}</p>}
    </div>
  )
}

/** A bar in three zones with a marker: where a share sits between not yet, needs work and good. */
export function ZoneBar({ share, labels, cuts = [34, 67] }: { share: number; labels: [string, string, string]; cuts?: [number, number] }) {
  const at = Math.max(0, Math.min(100, share))
  const tone = at < cuts[0] ? "bg-red-500" : at < cuts[1] ? "bg-amber-500" : "bg-emerald-500"
  return (
    <div className="space-y-1.5">
      <div className="relative">
        <div className="bg-muted h-3 rounded-full">
          <div className={cn("h-3 rounded-full", tone)} style={{ width: `${Math.max(at, 3)}%` }} />
        </div>
        <span className="border-background bg-foreground absolute top-1/2 size-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-4 shadow" style={{ left: `${Math.max(3, Math.min(97, at))}%` }} aria-hidden="true" />
      </div>
      <div className="text-muted-foreground relative flex text-[11px]">
        <span style={{ width: `${cuts[0]}%` }}>{labels[0]}</span>
        <span style={{ width: `${cuts[1] - cuts[0]}%` }}>{labels[1]}</span>
        <span className="flex-1 text-right">{labels[2]}</span>
      </div>
    </div>
  )
}

/** A small labelled figure in a grid with hairlines between cells. */
export function Metric({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 px-1 py-2.5">
      <span className="text-muted-foreground text-sm">{label}</span>
      <span className={cn("text-lg font-semibold tabular-nums", tone)}>{value}</span>
    </div>
  )
}
