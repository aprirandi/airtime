import { useEffect, useState } from "react"
import { Bot, Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { useI18n } from "@/lib/i18n"
import { ScanFailure } from "@/lib/scan"
import { agentStart, agentStatus, contactSet, shopifyCard, shopifyPublishCard, shopifyPages, shopifyProbe, shopifyPublishPages, shopifyPublishTags, shopifyTags, shopifyUndoPages, shopifyUnpublishCard, shopifyUnpublishTags, type AgentJob, type CardState, type PagesState, type Probe, type TagsState } from "@/lib/site"
import type { SiteView } from "@/lib/types"
import { cn } from "@/lib/utils"

type Status = "approve" | "waiting" | "applied" | "done" | "manual" | "connect" | "permission"

const TONE: Record<Status, string> = {
  approve: "bg-amber-100 text-amber-900",
  waiting: "bg-sky-100 text-sky-900",
  applied: "bg-sky-100 text-sky-900",
  done: "bg-emerald-100 text-emerald-900",
  manual: "bg-muted text-foreground",
  connect: "bg-muted text-foreground",
  permission: "bg-violet-100 text-violet-900",
}

const CARD_IDS = ["jsonld_organization", "organization_completeness"]
const SIGNAL_ID = "content_signals"
const TAG_IDS = ["metadata_complete", "pricing_structured"]
const PAGE_ID = "trust_pages"
/** Fixes that live only in theme code: Shopify lets an app write theme files only after an exemption. */
const THEME_IDS = ["raw_html_content"]
const MIN_CHARS = 500
const plain = (x: string) => x.replace(/\s+/g, " ").trim().length

function Chip({ status }: { status: Status }) {
  const { t } = useI18n()
  return <span className={cn("rounded px-2 py-0.5 text-[11px] font-semibold tracking-wide uppercase", TONE[status])}>{t(`jobs.status.${status}`)}</span>
}

/** The Fixer's job list: what it will do for you (you approve), what it did (its status), and what you do yourself. */
export function FixerJobs({ view, token, onView }: { view: SiteView; token: string; onView: (v: SiteView) => void }) {
  const { t, pick } = useI18n()
  const connected = Boolean(view.shopify?.connected)
  const [card, setCard] = useState<CardState | null>(null)
  const [tags, setTags] = useState<TagsState | null>(null)
  const [pg, setPg] = useState<PagesState | null>(null)
  const [pgNeeds, setPgNeeds] = useState(false)
  const [texts, setTexts] = useState<{ about: string; contact: string }>({ about: "", contact: "" })
  const [probe, setProbe] = useState<Probe | null>(null)
  const [agent, setAgent] = useState<Record<string, AgentJob | null>>({})
  const [consent, setConsent] = useState(false)
  const [copied, setCopied] = useState(false)
  const [working, setWorking] = useState("")
  const [error, setError] = useState("")
  const c0 = view.contact
  const [form, setForm] = useState({ phone: c0?.phone ?? "", email: c0?.email ?? "", street: c0?.street ?? "", locality: c0?.locality ?? "", region: c0?.region ?? "", postcode: c0?.postcode ?? "", country: c0?.country ?? "" })

  useEffect(() => {
    if (!connected) return
    let live = true
    shopifyCard(token).then((r) => live && setCard(r), () => undefined)
    shopifyTags(token).then((r) => live && setTags(r), () => undefined)
    shopifyPages(token).then(
      (r) => {
        if (!live) return
        setPg(r)
        setTexts({ about: r.pages.about.text || r.drafts.about, contact: r.pages.contact.text || r.drafts.contact })
      },
      (e) => live && e instanceof ScanFailure && e.code === "no_permission" && setPgNeeds(true)
    )
    return () => {
      live = false
    }
  }, [connected, token])

  useEffect(() => {
    if (!connected) return
    let live = true
    const load = () =>
      THEME_IDS.forEach((id) =>
        agentStatus(token, id).then(
          (r) => live && setAgent((a) => ({ ...a, [id]: r.job })),
          () => undefined
        )
      )
    load()
    const timer = setInterval(() => {
      if (Object.values(agent).some((j) => j && (j.status === "queued" || j.status === "running"))) load()
    }, 6000)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [connected, token, agent])

  const result = (id: string) => view.latest.checks.find((c) => c.id === id)?.result
  const passes = (id: string) => result(id) === "pass"
  const inList = (id: string) => (view.latest.fixes ?? []).some((f) => f.check_id === id)
  const cardIds = CARD_IDS.filter(inList)
  const cardDone = cardIds.length > 0 ? cardIds.every(passes) : card?.saved === true && card.embed === "active"

  const run = async (kind: string, job: () => Promise<void>) => {
    setWorking(kind)
    setError("")
    try {
      await job()
    } catch (err) {
      const code = err instanceof ScanFailure ? err.code : ""
      setError(code === "bad_contact" && err instanceof ScanFailure ? err.message : code === "reconnect" ? t("themes.reconnect") : code === "no_permission" ? t("themes.apply.nopermission") : t("jobs.failed"))
    }
    setWorking("")
  }
  const hasForm = Object.values(form).some((v) => v.trim())
  const approve = () =>
    run("approve", async () => {
      if (hasForm) onView(await contactSet(token, form))
      setCard(await shopifyPublishCard(token))
    })
  const approveTags = () => run("tags", async () => setTags(await shopifyPublishTags(token)))
  const undoTags = () => run("tags-undo", async () => setTags(await shopifyUnpublishTags(token)))
  const approvePages = () =>
    run("pages", async () => {
      const r = await shopifyPublishPages(token, { about: plain(texts.about) >= MIN_CHARS ? texts.about : "", contact: plain(texts.contact) >= MIN_CHARS ? texts.contact : "" })
      setPg(r)
    })
  const undoPages = () => run("pages-undo", async () => {
    const r = await shopifyUndoPages(token)
    setPg(r)
    setTexts({ about: r.pages.about.text || r.drafts.about, contact: r.pages.contact.text || r.drafts.contact })
  })
  const runProbe = () => run("probe", async () => setProbe(await shopifyProbe(token)))
  const startAgent = (id: string) =>
    run("agent", async () => {
      const r = await agentStart(token, id)
      setAgent((a) => ({ ...a, [id]: r.job }))
    })
  const copyPatch = async (patch: string) => {
    try {
      await navigator.clipboard.writeText(patch)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }
  const undo = () => run("undo", async () => setCard(await shopifyUnpublishCard(token)))

  let cardStatus: Status
  if (!connected) cardStatus = "connect"
  else if (cardDone) cardStatus = "done"
  else if (!card || !card.saved) cardStatus = "approve"
  else if (card.embed !== "active") cardStatus = "waiting"
  else cardStatus = "applied"

  const field = (k: keyof typeof form, label: string, placeholder = "") => (
    <label className="flex flex-col gap-1 text-xs">
      <span className="text-muted-foreground">{label}</span>
      <input value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} placeholder={placeholder} className="border-input bg-background h-8 rounded-md border px-2 text-sm" />
    </label>
  )

  const tagIds = TAG_IDS.filter(inList)
  const tagsDone = tagIds.length > 0 && tagIds.every(passes)
  const wanted = Object.entries(tags?.want ?? {}).filter(([, on]) => on).map(([k]) => k)
  const showTags = connected && (tagIds.length > 0 || tags?.saved === true) && (wanted.length > 0 || tags?.saved === true)
  let tagsStatus: Status
  if (tagsDone) tagsStatus = "done"
  else if (!tags || !tags.saved) tagsStatus = "approve"
  else if (tags.embed !== "active") tagsStatus = "waiting"
  else tagsStatus = "applied"
  const showPages = connected && (inList(PAGE_ID) || pg?.pages.about.made_by_airtime === true || pg?.pages.contact.made_by_airtime === true)
  const madeAny = pg?.pages.about.made_by_airtime === true || pg?.pages.contact.made_by_airtime === true
  const pagesStatus: Status = passes(PAGE_ID) ? "done" : pgNeeds ? "connect" : madeAny ? "applied" : "approve"
  const readyPages = (["about", "contact"] as const).filter((k) => plain(texts[k]) >= MIN_CHARS)
  const others = (view.latest.fixes ?? []).filter((f) => f.status !== "platform_held" && !view.done.includes(f.check_id) && !CARD_IDS.includes(f.check_id) && f.check_id !== SIGNAL_ID && !(showTags && TAG_IDS.includes(f.check_id)) && !(showPages && f.check_id === PAGE_ID))
  const held = (view.latest.fixes ?? []).filter((f) => f.status === "platform_held").length
  const signalStatus: Status = !inList(SIGNAL_ID) || passes(SIGNAL_ID) ? "done" : "permission"

  return (
    <section className="space-y-3" id="fixer-jobs">
      <div className="flex items-center gap-2">
        <Bot className="size-5" aria-hidden="true" />
        <h2 className="text-lg font-semibold">{t("jobs.title")}</h2>
      </div>
      <p className="text-muted-foreground text-sm">{t("jobs.sub")}</p>
      <Card>
        <CardContent className="divide-y p-0">
          {(cardIds.length > 0 || card?.saved) && (
            <div className="space-y-3 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-medium">{t("jobs.card.title")}</div>
                <Chip status={cardStatus} />
              </div>
              <p className="text-muted-foreground text-xs">{t(`jobs.card.${cardStatus}`)}</p>
              {connected && cardStatus !== "done" && (
                <div className="space-y-3">
                  <div className="grid gap-2 sm:grid-cols-2">
                    {field("phone", t("jobs.f.phone"), "+62 21 555 0123")}
                    {field("email", t("jobs.f.email"), "hello@shop.example")}
                    {field("street", t("jobs.f.street"))}
                    {field("locality", t("jobs.f.locality"))}
                    {field("region", t("jobs.f.region"))}
                    {field("postcode", t("jobs.f.postcode"))}
                    {field("country", t("jobs.f.country"), "ID")}
                  </div>
                  <p className="text-muted-foreground text-xs">{t("jobs.f.note")}</p>
                </div>
              )}
              {connected && (
                <div className="flex flex-wrap items-center gap-2">
                  {cardStatus !== "done" && (
                    <Button size="sm" disabled={working !== ""} onClick={() => void approve()}>
                      {working === "approve" ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
                      {card?.saved ? t("jobs.update") : t("jobs.approve")}
                    </Button>
                  )}
                  {card?.saved && (
                    <Button size="sm" variant="outline" disabled={working !== ""} onClick={() => void undo()}>
                      {working === "undo" ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
                      {t("jobs.undo")}
                    </Button>
                  )}
                  {card && card.saved && card.embed !== "active" && (
                    <a className="text-primary text-sm underline" href={card.activate_url} target="_blank" rel="noreferrer">
                      {t("embed.turnon")}
                    </a>
                  )}
                </div>
              )}
              {error ? (
                <p className="text-destructive text-xs" role="alert">
                  {error}
                </p>
              ) : null}
            </div>
          )}
          {showTags && (
            <div className="space-y-3 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-medium">{t("jobs.tags.title")}</div>
                <Chip status={tagsStatus} />
              </div>
              <p className="text-muted-foreground text-xs">{t(`jobs.tags.${tagsStatus}`)}</p>
              {tagsStatus !== "done" && wanted.length > 0 && (
                <ul className="text-muted-foreground list-disc pl-5 text-xs">
                  {wanted.map((k) => (
                    <li key={k}>{t(`jobs.tags.k.${k}`)}</li>
                  ))}
                </ul>
              )}
              <div className="flex flex-wrap items-center gap-2">
                {tagsStatus !== "done" && (
                  <Button size="sm" disabled={working !== ""} onClick={() => void approveTags()}>
                    {working === "tags" ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
                    {tags?.saved ? t("jobs.update") : t("jobs.approve")}
                  </Button>
                )}
                {tags?.saved && (
                  <Button size="sm" variant="outline" disabled={working !== ""} onClick={() => void undoTags()}>
                    {working === "tags-undo" ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
                    {t("jobs.undo")}
                  </Button>
                )}
                {tags?.saved && tags.embed !== "active" && (
                  <a className="text-primary text-sm underline" href={tags.activate_url} target="_blank" rel="noreferrer">
                    {t("embed.turnon")}
                  </a>
                )}
              </div>
            </div>
          )}
          {showPages && (
            <div className="space-y-3 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-medium">{t("jobs.pages.title")}</div>
                <Chip status={pagesStatus} />
              </div>
              <p className="text-muted-foreground text-xs">{t(`jobs.pages.${pagesStatus}`)}</p>
              {pgNeeds ? (
                <p className="text-muted-foreground text-xs">{t("jobs.pages.scope")}</p>
              ) : (
                <div className="space-y-3">
                  {(["about", "contact"] as const).map((k) => (
                    <label key={k} className="flex flex-col gap-1 text-xs">
                      <span className="text-muted-foreground">
                        {t(`jobs.pages.${k}`)} ({plain(texts[k])}/{MIN_CHARS})
                      </span>
                      <textarea value={texts[k]} onChange={(e) => setTexts({ ...texts, [k]: e.target.value })} rows={6} className="border-input bg-background rounded-md border p-2 text-sm" />
                    </label>
                  ))}
                  <p className="text-muted-foreground text-xs">{t("jobs.pages.note")}</p>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button size="sm" disabled={working !== "" || readyPages.length === 0} onClick={() => void approvePages()}>
                      {working === "pages" ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
                      {madeAny ? t("jobs.update") : t("jobs.approve")}
                    </Button>
                    {madeAny && (
                      <Button size="sm" variant="outline" disabled={working !== ""} onClick={() => void undoPages()}>
                        {working === "pages-undo" ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
                        {t("jobs.undo")}
                      </Button>
                    )}
                    {pg ? (
                      <a className="text-primary text-sm underline" href={`https://${pg.shop}/admin/settings/policies`} target="_blank" rel="noreferrer">
                        {t("jobs.pages.privacy")}
                      </a>
                    ) : null}
                  </div>
                </div>
              )}
            </div>
          )}
          {inList(SIGNAL_ID) && (
            <div className="space-y-1 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-medium">{t("jobs.signal.title")}</div>
                <Chip status={signalStatus} />
              </div>
              <p className="text-muted-foreground text-xs">{t(`jobs.signal.${signalStatus}`)}</p>
            </div>
          )}
          {others.map((f) => (
            <div key={f.check_id} className="space-y-1 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-medium">{pick<string>(f, "title")}</div>
                <Chip status={THEME_IDS.includes(f.check_id) ? "permission" : "manual"} />
              </div>
              <p className="text-muted-foreground text-xs">{THEME_IDS.includes(f.check_id) ? t("jobs.theme") : t("jobs.other")}</p>
              {THEME_IDS.includes(f.check_id) && connected && (
                <div className="space-y-2">
                  {(() => {
                    const job = agent[f.check_id]
                    const busy = job?.status === "queued" || job?.status === "running"
                    return (
                      <>
                        {!busy && (
                          <label className="flex items-start gap-2 text-xs">
                            <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-0.5" />
                            <span>{t("jobs.agent.consent")}</span>
                          </label>
                        )}
                        <div className="flex flex-wrap items-center gap-2">
                          <Button size="sm" variant="outline" disabled={working !== "" || busy || !consent} onClick={() => void startAgent(f.check_id)}>
                            {working === "agent" || busy ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
                            {busy ? t("jobs.agent.working") : t("jobs.agent.run")}
                          </Button>
                        </div>
                        {job?.status === "failed" && <p className="text-destructive text-xs">{t("jobs.agent.failed", { why: job.error })}</p>}
                        {job?.status === "done" && (
                          <div className="space-y-2">
                            <p className="text-xs">{t("jobs.agent.done")}</p>
                            <pre className="bg-muted max-h-72 overflow-auto rounded-md p-3 text-xs whitespace-pre-wrap">{job.patch}</pre>
                            <Button size="sm" onClick={() => void copyPatch(job.patch)}>
                              {copied ? t("jobs.agent.copied") : t("jobs.agent.copy")}
                            </Button>
                            <p className="text-muted-foreground text-xs">{t("jobs.agent.apply")}</p>
                          </div>
                        )}
                      </>
                    )
                  })()}
                </div>
              )}
            </div>
          ))}
          {connected && (
            <div className="space-y-2 p-4">
              <div className="font-medium">{t("jobs.probe.title")}</div>
              <p className="text-muted-foreground text-xs">{t("jobs.probe.sub")}</p>
              <Button size="sm" variant="outline" disabled={working !== ""} onClick={() => void runProbe()}>
                {working === "probe" ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
                {t("jobs.probe.run")}
              </Button>
              {probe && (
                <p className="text-xs" role="status">
                  {probe.allowed ? t("jobs.probe.yes", { theme: probe.theme }) : t("jobs.probe.no", { theme: probe.theme })}
                  {probe.message ? ` ${probe.message}` : ""}
                </p>
              )}
            </div>
          )}
          {held > 0 && (
            <div className="text-muted-foreground p-4 text-xs">{t("jobs.held", { n: String(held) })}</div>
          )}
        </CardContent>
      </Card>
    </section>
  )
}
