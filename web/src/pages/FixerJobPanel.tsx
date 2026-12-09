import { useCallback, useEffect, useState } from "react"
import { AlertTriangle, Bot, CheckCircle2, Circle, Loader2, XCircle } from "lucide-react"
import { Button } from "@/components/ui/button"
import { useI18n } from "@/lib/i18n"
import { ScanFailure } from "@/lib/scan"
import { MOCK_SCENARIOS, agentApprove, agentDiscard, agentRetry, agentStart, agentStatus, type AgentJob, type AgentReply, type FixerState } from "@/lib/site"
import { cn } from "@/lib/utils"

/** The steps a job passes, in order. ready_to_apply stands in the place of applying..completed when the store refuses the write. */
const STEPS: FixerState[] = ["job_created", "agent_started", "analyzing", "preparing_fix", "validating", "awaiting_approval", "applying", "verifying", "completed"]
const ACTIVE: FixerState[] = ["job_created", "agent_started", "analyzing", "preparing_fix", "validating", "applying", "verifying"]
/** Where a failed job stopped, read from its log: the last state it reached before "failed". */
const reached = (job: AgentJob): FixerState => ((job.logs.filter((l) => l.state !== "failed").at(-1)?.state as FixerState | undefined) ?? "job_created")

function stepIndex(job: AgentJob): number {
  const s = job.status === "failed" ? reached(job) : job.status === "ready_to_apply" ? "awaiting_approval" : job.status
  return Math.max(0, STEPS.indexOf(s))
}

function DiffView({ patch }: { patch: string }) {
  return (
    <pre className="bg-muted max-h-72 overflow-auto rounded-md p-3 text-xs" data-testid="fixer-diff">
      {patch.split("\n").map((l, i) => (
        <div key={i} className={cn("whitespace-pre-wrap", l.startsWith("+") && !l.startsWith("+++") && "bg-emerald-100 text-emerald-900", l.startsWith("-") && !l.startsWith("---") && "bg-red-100 text-red-900", l.startsWith("@@") && "text-sky-800")}>
          {l || " "}
        </div>
      ))}
    </pre>
  )
}

/** The store refused the write, so the owner puts the change in by hand: plain steps in the Shopify admin, no terminal, or a message to send to a developer. */
function ManualGuide({ job }: { job: AgentJob }) {
  const { t } = useI18n()
  const [done, setDone] = useState("")
  const admin = job.shop ? `https://${job.shop}/admin/themes` : ""
  const files = job.contents ?? []
  const copy = (key: string, text: string) => void navigator.clipboard.writeText(text).then(() => setDone(key), () => setDone(""))
  const message = [t("fx.dev.msg", { shop: job.shop ?? "" }), "", ...files.map((f) => `- ${f.filename}`), "", t("fx.dev.patch"), "", job.proposal?.patch ?? job.patch].join("\n")
  return (
    <div className="space-y-3 text-sm" data-testid="fixer-manual">
      <div className="rounded-lg border border-violet-300 bg-violet-50 p-3 text-violet-900">
        <div className="font-medium">{t("fx.manual.title")}</div>
        <p className="mt-1 text-xs">{t("fx.manual.why")}</p>
      </div>
      <ol className="list-decimal space-y-2 pl-5 text-xs">
        <li>
          {t("fx.manual.s1")}{" "}
          {admin && (
            <a className="text-primary underline" href={admin} target="_blank" rel="noreferrer">
              {t("fx.manual.open")}
            </a>
          )}
        </li>
        <li>{t("fx.manual.s2")}</li>
        <li>
          {t("fx.manual.s3")}
          <ul className="mt-2 space-y-1.5">
            {files.map((f) => (
              <li key={f.filename} className="flex flex-wrap items-center gap-2">
                <code className="bg-muted rounded px-1.5 py-0.5">{f.filename}</code>
                <Button size="sm" variant="outline" onClick={() => copy(f.filename, f.content)}>
                  {done === f.filename ? t("fx.copied") : t("fx.manual.copyFile")}
                </Button>
              </li>
            ))}
          </ul>
        </li>
        <li>{t("fx.manual.s4")}</li>
      </ol>
      <div className="rounded-lg bg-muted/60 p-3 text-xs">
        <div className="font-medium">{t("fx.manual.undoTitle")}</div>
        <ul className="mt-1 list-disc space-y-1 pl-5">
          <li>{t("fx.manual.undo1")}</li>
          <li>{t("fx.manual.undo2")}</li>
          <li>{t("fx.manual.undo3")}</li>
        </ul>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" onClick={() => copy("dev", message)}>
          {done === "dev" ? t("fx.copied") : t("fx.manual.dev")}
        </Button>
        <span className="text-muted-foreground text-xs">{t("fx.manual.devNote")}</span>
      </div>
      <details className="text-xs">
        <summary className="text-muted-foreground cursor-pointer">{t("fx.manual.tech")}</summary>
        <div className="mt-2 space-y-2">
          <p>{t("fx.manual")}</p>
          {job.error && <p className="text-muted-foreground">{job.error}</p>}
          <Button size="sm" variant="outline" onClick={() => copy("patch", job.proposal?.patch ?? job.patch)}>
            {done === "patch" ? t("fx.copied") : t("fx.copy")}
          </Button>
        </div>
      </details>
    </div>
  )
}

/**
 * One Fixer job for one recommendation: start it, watch it step by step, read the proposed change and its checks, approve it,
 * see the result. Nothing is applied until "Approve and apply" is pressed on the exact change shown.
 */
export function FixerJobPanel({ token, checkId }: { token: string; checkId: string }) {
  const { t } = useI18n()
  const [reply, setReply] = useState<AgentReply | null>(null)
  const [consent, setConsent] = useState(false)
  const [scenario, setScenario] = useState("success")
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  // why the panel cannot work (the Fixer is off on the server, or the server failed): shown, never hidden
  const [off, setOff] = useState<{ code: string; message: string } | null>(null)
  const job = reply?.job ?? null
  const mock = reply?.mode === "mock"

  const load = useCallback(async () => {
    try {
      setReply(await agentStatus(token, checkId))
      setOff(null)
    } catch (e) {
      setOff(e instanceof ScanFailure ? { code: e.code, message: e.message } : { code: "network", message: String(e) })
    }
  }, [token, checkId])
  useEffect(() => {
    void load()
  }, [load])
  // a job running on GitHub moves on its own: look again until it stops at a step that waits for the owner
  useEffect(() => {
    if (!job || !ACTIVE.includes(job.status)) return
    const timer = setInterval(() => void load(), 4000)
    return () => clearInterval(timer)
  }, [job, load])

  const act = async (go: () => Promise<AgentReply>) => {
    setBusy(true)
    setError("")
    try {
      setReply(await go())
      setOpen(false)
      // a simulated failure is for one step only; the next step runs clean unless it is chosen again
      setScenario("success")
    } catch (e) {
      setError(e instanceof ScanFailure ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  const sim = mock && scenario !== "success" ? scenario : undefined
  const failed = job?.status === "failed"
  const working = busy || (job !== null && ACTIVE.includes(job.status))

  if (!reply) {
    return (
      <div className="space-y-1 rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900" data-testid="fixer-off" role="status">
        <div className="flex items-center gap-2 font-medium">
          <Bot className="size-4" aria-hidden="true" />
          Airtime Fixer
        </div>
        <p>{off ? t("fx.off", { why: off.message }) : t("fx.loading")}</p>
        {off && <p className="opacity-70">{t("fx.errorCode", { code: off.code })}</p>}
      </div>
    )
  }
  const idx = job ? stepIndex(job) : -1

  return (
    <div className="space-y-3 rounded-md border p-3" data-testid="fixer-panel" data-state={job?.status ?? "none"}>
      <div className="flex items-center gap-2 text-sm font-medium">
        <Bot className="size-4" aria-hidden="true" />
        <span>Airtime Fixer</span>
        {job && <span className="text-muted-foreground text-xs font-normal">{t("fx.attempt", { n: job.attempt })}</span>}
      </div>
      <p className={cn("rounded px-2 py-1.5 text-xs", mock ? "bg-amber-100 text-amber-900" : "bg-sky-100 text-sky-900")} data-testid="fixer-mode">
        {mock ? t("fx.mock") : t("fx.live")}
      </p>

      {job && (
        <ol className="flex flex-wrap gap-1.5" aria-label={t("fx.stepsLabel")}>
          {STEPS.map((s, i) => {
            const state = i < idx ? "done" : i === idx ? (failed ? "stopped" : "here") : "todo"
            const label = s === "awaiting_approval" && job.status === "ready_to_apply" ? t("fx.state.ready_to_apply") : t(`fx.state.${s}`)
            const here = state === "here"
            return (
              <li key={s} className={cn("flex items-center gap-1 rounded px-2 py-0.5 text-[11px]", here ? "bg-primary text-primary-foreground" : state === "done" ? "bg-emerald-100 text-emerald-900" : state === "stopped" ? "bg-red-100 text-red-900" : "bg-muted text-muted-foreground")} aria-current={here ? "step" : undefined}>
                {state === "stopped" ? <XCircle className="size-3" aria-hidden="true" /> : state === "done" || here ? <CheckCircle2 className="size-3" aria-hidden="true" /> : <Circle className="size-3" aria-hidden="true" />}
                {label}
              </li>
            )
          })}
        </ol>
      )}
      {job && (
        <p className="flex items-center gap-1.5 text-xs font-medium" role="status">
          {working && <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />}
          {t(`fx.state.${job.status}`)}
        </p>
      )}

      {failed && job && job.error_code === "discarded" && (
        <div className="rounded border border-emerald-300 bg-emerald-50 p-2 text-xs text-emerald-900" role="status" data-testid="fixer-discarded">
          <p className="font-medium">{t("fx.discarded.title")}</p>
          <p>{t("fx.discarded.body")}</p>
        </div>
      )}
      {failed && job && job.error_code !== "discarded" && (
        <div className="rounded border border-red-300 bg-red-50 p-2 text-xs text-red-900" role="alert" data-testid="fixer-error">
          <p>{t("fx.error", { why: job.error })}</p>
          <p className="opacity-70">{t("fx.errorCode", { code: job.error_code })}</p>
        </div>
      )}

      {job?.proposal && (
        <div className="space-y-2">
          <div className="text-xs">
            <span className="font-medium">{t("fx.proposal")}: </span>
            {t("fx.proposalStats", { files: job.proposal.stats.files, added: job.proposal.stats.added, removed: job.proposal.stats.removed })}
            <span className="text-muted-foreground"> ({job.proposal.files.join(", ")})</span>
          </div>
          {open && <DiffView patch={job.proposal.patch} />}
        </div>
      )}

      {job?.validation && (
        <div className="space-y-1" data-testid="fixer-validation">
          <div className="text-xs font-medium">{t("fx.validation")}</div>
          <ul className="space-y-0.5 text-xs">
            {job.validation.checks.map((c) => (
              <li key={c.id} className="flex items-start gap-1.5">
                {c.ok ? <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-emerald-700" aria-hidden="true" /> : c.severity === "warn" ? <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-700" aria-hidden="true" /> : <XCircle className="mt-0.5 size-3.5 shrink-0 text-red-700" aria-hidden="true" />}
                <span>{c.ok || c.severity === "error" ? c.message : `${t("fx.warn")}: ${c.message}`}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {job?.result && job.status !== "ready_to_apply" && (
        <div className={cn("space-y-1 rounded border p-2 text-xs", job.status === "completed" ? "border-emerald-300 bg-emerald-50 text-emerald-900" : "border-violet-300 bg-violet-50 text-violet-900")} data-testid="fixer-result">
          <div className="font-medium">{t("fx.result")}</div>
          {job.result.theme && <p>{job.result.theme}</p>}
          <p>{job.result.verified ? t("fx.verified") : t("fx.notVerified")}</p>
          <p>{t("fx.liveSafe")}</p>
          <p>{job.result.note}</p>
        </div>
      )}
      {job?.status === "ready_to_apply" && <ManualGuide job={job} />}

      {job && job.logs.length > 0 && (
        <details className="text-xs" data-testid="fixer-logs">
          <summary className="cursor-pointer font-medium">{t("fx.logs", { n: job.logs.length })}</summary>
          <ul className="mt-1 space-y-0.5 font-mono">
            {job.logs.map((l, i) => (
              <li key={i} className={l.level === "error" ? "text-red-700" : "text-muted-foreground"}>
                {l.at.slice(11, 19)} {l.state}: {l.msg}
              </li>
            ))}
          </ul>
        </details>
      )}

      {error && <p className="text-destructive text-xs" role="alert">{error}</p>}

      {(!job || failed) && (
        <label className="flex items-start gap-2 text-xs">
          <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-0.5" />
          <span>{mock ? t("fx.consent.mock") : t("fx.consent.live")}</span>
        </label>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {(!job || failed) && mock && (
          <label className="flex items-center gap-1.5 text-xs">
            {t("fx.simulate")}
            <select value={scenario} onChange={(e) => setScenario(e.target.value)} className="bg-background rounded border px-1 py-1" data-testid="fixer-scenario">
              {MOCK_SCENARIOS.map((s) => (
                <option key={s} value={s}>{t(`fx.scn.${s}`)}</option>
              ))}
            </select>
          </label>
        )}
        {!job && (
          <Button size="sm" disabled={busy || !consent} onClick={() => void act(() => agentStart(token, checkId, sim))}>
            {busy && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
            {t("fx.start")}
          </Button>
        )}
        {failed && (
          <Button size="sm" variant="outline" disabled={busy || !consent} onClick={() => void act(() => agentRetry(token, checkId, sim))}>
            {job?.error_code === "discarded" ? t("fx.startAgain") : t("fx.retry")}
          </Button>
        )}
        {job?.status === "awaiting_approval" && job.proposal && (
          <>
            <Button size="sm" variant="outline" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
              {open ? t("fx.hide") : t("fx.review")}
            </Button>
            <Button size="sm" disabled={busy || !open || !job.validation?.ok} onClick={() => void act(() => agentApprove(token, checkId, job.proposal!.hash, sim))}>
              {busy && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
              {t("fx.approve")}
            </Button>
          </>
        )}
        {job?.status === "ready_to_apply" && job.proposal && (
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void act(() => agentApprove(token, checkId, job.proposal!.hash, sim))}>
            {t("fx.retryApply")}
          </Button>
        )}
        {(job?.status === "awaiting_approval" || job?.status === "ready_to_apply") && (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act(() => agentDiscard(token, checkId))} data-testid="fixer-discard">
            {t("fx.discard")}
          </Button>
        )}
      </div>
      {mock && (job?.status === "awaiting_approval" || job?.status === "ready_to_apply") && (
        <label className="flex items-center gap-1.5 text-xs">
          {t("fx.simulate")}
          <select value={scenario} onChange={(e) => setScenario(e.target.value)} className="bg-background rounded border px-1 py-1" data-testid="fixer-scenario-apply">
            {["success", "write_denied", "write_corrupt", "verify_fail"].map((s) => (
              <option key={s} value={s}>{t(`fx.scn.${s}`)}</option>
            ))}
          </select>
        </label>
      )}
      {job?.status === "awaiting_approval" && !open && <p className="text-muted-foreground text-xs">{t("fx.approveHint")}</p>}
    </div>
  )
}
