import { useEffect, useState, type ReactNode } from "react"
import { Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { useI18n } from "@/lib/i18n"
import { ScanFailure } from "@/lib/scan"
import { FixerJobPanel } from "@/pages/FixerJobPanel"
import { contactSet, shopifyShopContact, shopifyCard, shopifyPublishCard, shopifyPages, shopifyProbe, shopifyPublishPages, shopifyPublishTags, shopifyTags, shopifyUndoPages, shopifyUnpublishCard, shopifyUnpublishTags, type CardState, type PagesState, type Probe, type TagsState } from "@/lib/site"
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
export const SIGNAL_ID = "content_signals"
const TAG_IDS = ["metadata_complete", "pricing_structured"]
const PAGE_ID = "trust_pages"
/** Fixes that live only in theme code: Shopify lets an app write theme files only after an exemption. */
const THEME_IDS = ["raw_html_content"]
export const THEME_TASK = THEME_IDS[0]
/** Every task the Fixer can do (or, for theme code, prepare). */
export const FIXER_IDS = [...CARD_IDS, ...TAG_IDS, PAGE_ID, ...THEME_IDS]
const MIN_CHARS = 500
const plain = (x: string) => x.replace(/\s+/g, " ").trim().length

export function Chip({ status }: { status: Status }) {
  const { t } = useI18n()
  return <span className={cn("rounded px-2 py-0.5 text-[11px] font-semibold tracking-wide uppercase", TONE[status])}>{t(`jobs.status.${status}`)}</span>
}

export interface TaskBlock {
  title: string
  chip: ReactNode
  node: ReactNode
}

/**
 * The Fixer's work for each task: a ready-made block (what it will do, you approve, undo) for a fix it can run,
 * and the probe. The page puts these inside the one task list.
 */
export function useFixerBlocks(view: SiteView, token: string, onView: (v: SiteView) => void, onRecheck?: () => void | Promise<void>) {
  const { t } = useI18n()
  const connected = Boolean(view.shopify?.connected)
  const [card, setCard] = useState<CardState | null>(null)
  const [tags, setTags] = useState<TagsState | null>(null)
  const [pg, setPg] = useState<PagesState | null>(null)
  const [pgNeeds, setPgNeeds] = useState(false)
  const [texts, setTexts] = useState<{ about: string; contact: string }>({ about: "", contact: "" })
  const [probe, setProbe] = useState<Probe | null>(null)
  const [working, setWorking] = useState("")
  const [note, setNote] = useState<{ id: string; ok: boolean; text: string } | null>(null)
  const [editing, setEditing] = useState("")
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
    // the store's own details prefill the card, so the owner corrects instead of typing (only into an empty form)
    shopifyShopContact(token).then(
      (r) => live && setForm((f) => (Object.values(f).some((v) => v.trim()) ? f : { ...f, ...r.contact })),
      () => undefined
    )
    return () => {
      live = false
    }
  }, [connected, token])

  const result = (id: string) => view.latest.checks.find((c) => c.id === id)?.result
  const passes = (id: string) => result(id) === "pass"
  const inList = (id: string) => (view.latest.fixes ?? []).some((f) => f.check_id === id)
  const cardIds = CARD_IDS.filter(inList)
  const cardDone = cardIds.length > 0 ? cardIds.every(passes) : card?.saved === true && card.embed === "active"

  const scopeOf = (kind: string) => (kind === "probe" ? "probe" : kind.startsWith("tags") ? "tags" : kind.startsWith("pages") ? "pages" : "card")
  /** Runs one action and always says what happened: saved, undone, or the reason it did not work. */
  const run = async (kind: string, job: () => Promise<void>, ok = "") => {
    const id = scopeOf(kind)
    setWorking(kind)
    setNote(null)
    try {
      await job()
      if (ok) setNote({ id, ok: true, text: t(ok, { at: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) }) })
      setEditing("")
    } catch (err) {
      const code = err instanceof ScanFailure ? err.code : ""
      const say = (m: string) =>
        /^Enter a phone number with at least 6/.test(m) ? t("jobs.err.phone") : /^Enter a valid email/.test(m) ? t("jobs.err.email") : /^For the address/.test(m) ? t("jobs.err.address") : /^Enter a phone number, an email/.test(m) ? t("jobs.err.empty") : m
      const why = code === "bad_contact" && err instanceof ScanFailure ? say(err.message) : code === "reconnect" ? t("themes.reconnect") : code === "no_permission" ? t("themes.apply.nopermission") : t("jobs.failed")
      setNote({ id, ok: false, text: why })
    }
    setWorking("")
  }
  const hasForm = Object.values(form).some((v) => v.trim())
  const approve = () =>
    run("approve", async () => {
      if (hasForm) onView(await contactSet(token, form))
      setCard(await shopifyPublishCard(token))
    }, "jobs.ok.saved")
  const approveTags = () => run("tags", async () => setTags(await shopifyPublishTags(token)), "jobs.ok.saved")
  const undoTags = () => run("tags-undo", async () => setTags(await shopifyUnpublishTags(token)), "jobs.ok.undone")
  const approvePages = () =>
    run("pages", async () => {
      const r = await shopifyPublishPages(token, { about: plain(texts.about) >= MIN_CHARS ? texts.about : "", contact: plain(texts.contact) >= MIN_CHARS ? texts.contact : "" })
      setPg(r)
    }, "jobs.ok.saved")
  const undoPages = () => run("pages-undo", async () => {
    const r = await shopifyUndoPages(token)
    setPg(r)
    setTexts({ about: r.pages.about.text || r.drafts.about, contact: r.pages.contact.text || r.drafts.contact })
  }, "jobs.ok.undone")
  const runProbe = () => run("probe", async () => setProbe(await shopifyProbe(token)))
  const undo = () => run("undo", async () => setCard(await shopifyUnpublishCard(token)), "jobs.ok.undone")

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

  const spin = (kind: string) => (working === kind ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null)
  const noteOf = (id: string) =>
    note?.id === id ? (
      <p className={cn("rounded-lg border p-2 text-xs font-medium", note.ok ? "border-emerald-300 bg-emerald-50 text-emerald-900" : "border-red-300 bg-red-50 text-red-900")} role={note.ok ? "status" : "alert"}>
        {note.ok ? "✓ " : ""}
        {note.text}
      </p>
    ) : null
  /** What a finished task shows instead of its form: that it is saved, what was saved, how to undo it. */
  const savedBox = (title: string, lines: string[], extra: ReactNode, kind: string, onUndo: () => void, onEdit?: () => void) => (
    <div className="space-y-3 rounded-lg border border-emerald-300 bg-emerald-50 p-3 text-emerald-950">
      <div className="font-medium">✓ {title}</div>
      {lines.length > 0 && (
        <ul className="list-disc pl-5 text-xs">
          {lines.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      )}
      {extra}
      <div className="flex flex-wrap items-center gap-2">
        {onRecheck && (
          <Button size="sm" onClick={onRecheck} disabled={working !== ""}>
            {t("jobs.recheck")}
          </Button>
        )}
        {onEdit && (
          <Button size="sm" variant="outline" disabled={working !== ""} onClick={onEdit}>
            {t("jobs.edit")}
          </Button>
        )}
        <Button size="sm" variant="outline" disabled={working !== ""} onClick={onUndo}>
          {spin(kind)}
          {t("jobs.undoReset")}
        </Button>
      </div>
    </div>
  )

  const cardSaved = Boolean(card?.saved) || cardStatus === "done"
  const cardForm = !cardSaved || editing === "card"
  const contactLines = [form.phone, form.email, [form.street, form.locality, form.region, form.postcode, form.country].filter((x) => x.trim()).join(", ")].filter((x) => x.trim())
  const cardNode = (
    <div className="space-y-3">
      {noteOf("card")}
      {cardSaved && !cardForm ? (
        savedBox(
          t("jobs.card.savedTitle"),
          contactLines,
          <>
            <p className="text-xs">{t(`jobs.card.${cardStatus}`)}</p>
            {card && card.saved && card.embed !== "active" && (
              <a className="text-primary text-sm underline" href={card.activate_url} target="_blank" rel="noreferrer">
                {t("embed.turnon")}
              </a>
            )}
          </>,
          "undo",
          () => void undo(),
          () => setEditing("card")
        )
      ) : (
        <>
          <p className="text-muted-foreground text-xs">{t(`jobs.card.${cardStatus}`)}</p>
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
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" disabled={working !== ""} onClick={() => void approve()}>
              {spin("approve")}
              {cardSaved ? t("jobs.saveChanges") : t("jobs.approve")}
            </Button>
            {cardSaved && (
              <Button size="sm" variant="ghost" disabled={working !== ""} onClick={() => setEditing("")}>
                {t("jobs.cancel")}
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  )

  const tagsSaved = Boolean(tags?.saved) || tagsStatus === "done"
  const tagsNode = (
    <div className="space-y-3">
      {noteOf("tags")}
      {wanted.length > 0 && (
        <ul className={cn("list-disc pl-5 text-xs", !tagsSaved && "text-muted-foreground")}>
          {wanted.map((k) => (
            <li key={k}>{t(`jobs.tags.k.${k}`)}</li>
          ))}
        </ul>
      )}
      {tagsSaved ? (
        savedBox(
          t("jobs.tags.savedTitle"),
          [],
          <>
            <p className="text-xs">{t(`jobs.tags.${tagsStatus}`)}</p>
            {tagsStatus !== "done" && wanted.includes("og_image") && tags?.saved && tags.embed === "active" && <p className="rounded-lg bg-amber-50 p-3 text-xs text-amber-900">{t("jobs.tags.noimg")}</p>}
            {tags?.saved && tags.embed !== "active" && (
              <a className="text-primary text-sm underline" href={tags.activate_url} target="_blank" rel="noreferrer">
                {t("embed.turnon")}
              </a>
            )}
          </>,
          "tags-undo",
          () => void undoTags()
        )
      ) : (
        <>
          <p className="text-muted-foreground text-xs">{t(`jobs.tags.${tagsStatus}`)}</p>
          <Button size="sm" disabled={working !== ""} onClick={() => void approveTags()}>
            {spin("tags")}
            {t("jobs.approve")}
          </Button>
        </>
      )}
    </div>
  )

  const pagesForm = !madeAny || editing === "pages"
  const pagesNode = (
    <div className="space-y-3">
      {noteOf("pages")}
      {madeAny && !pagesForm ? (
        savedBox(t("jobs.pages.savedTitle"), (["about", "contact"] as const).filter((k) => pg?.pages[k].made_by_airtime).map((k) => t(`jobs.pages.${k}`)), <p className="text-xs">{t(`jobs.pages.${pagesStatus}`)}</p>, "pages-undo", () => void undoPages(), () => setEditing("pages"))
      ) : pgNeeds ? (
        <p className="text-muted-foreground text-xs">{t("jobs.pages.scope")}</p>
      ) : (
        <div className="space-y-3">
          <p className="text-muted-foreground text-xs">{t(`jobs.pages.${pagesStatus}`)}</p>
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
              {spin("pages")}
              {madeAny ? t("jobs.saveChanges") : t("jobs.approve")}
            </Button>
            {madeAny && (
              <Button size="sm" variant="ghost" disabled={working !== ""} onClick={() => setEditing("")}>
                {t("jobs.cancel")}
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
  )

  /** One approval for everything the Fixer can do on its own: card, page tags, About and Contact pages. */
  const pendingAll = [
    ...(cardIds.length > 0 && !cardSaved ? [{ id: "card", label: t("jobs.card.title") }] : []),
    ...(showTags && !tagsSaved ? [{ id: "tags", label: t("jobs.tags.title") }] : []),
    ...(showPages && !madeAny && !passes(PAGE_ID) && readyPages.length > 0 ? [{ id: "pages", label: t("jobs.pages.title") }] : []),
  ]
  type RunStep = { id: string; label: string; state: "wait" | "run" | "ok" | "bad" }
  const [runSteps, setRunSteps] = useState<RunStep[]>([])
  const approveAll = async () => {
    setWorking("all")
    setNote(null)
    const todo = pendingAll.map((p) => ({ ...p, state: "wait" as RunStep["state"] }))
    const steps: RunStep[] = [...todo, { id: "recheck", label: t("jobs.all.recheck"), state: "wait" }]
    const mark = (id: string, state: RunStep["state"]) => {
      const i = steps.findIndex((x) => x.id === id)
      if (i >= 0) steps[i] = { ...steps[i], state }
      setRunSteps([...steps])
    }
    setRunSteps([...steps])
    let okCount = 0
    const bad: string[] = []
    for (const p of todo) {
      mark(p.id, "run")
      try {
        if (p.id === "card") {
          if (hasForm) onView(await contactSet(token, form))
          setCard(await shopifyPublishCard(token))
        } else if (p.id === "tags") setTags(await shopifyPublishTags(token))
        else setPg(await shopifyPublishPages(token, { about: plain(texts.about) >= MIN_CHARS ? texts.about : "", contact: plain(texts.contact) >= MIN_CHARS ? texts.contact : "" }))
        okCount++
        mark(p.id, "ok")
      } catch (err) {
        bad.push(`${p.label}${err instanceof ScanFailure ? ` (${err.code})` : ""}`)
        mark(p.id, "bad")
      }
    }
    if (okCount > 0 && onRecheck) {
      mark("recheck", "run")
      try {
        await onRecheck()
        mark("recheck", "ok")
      } catch {
        mark("recheck", "bad")
      }
    } else mark("recheck", "wait")
    setNote({ id: "all", ok: bad.length === 0, text: bad.length === 0 ? t("jobs.all.done", { n: String(okCount) }) : t("jobs.all.partial", { ok: String(okCount), bad: bad.join(", ") }) })
    setWorking("")
  }
  const stepsList =
    runSteps.length > 0 ? (
      <ul className="space-y-1.5 text-sm" aria-live="polite">
        {runSteps.map((x) => (
          <li key={x.id} className="flex items-center gap-2">
            <span className={cn("flex size-5 items-center justify-center rounded-full text-[11px] font-bold", x.state === "ok" ? "bg-emerald-600 text-white" : x.state === "bad" ? "bg-red-600 text-white" : "bg-muted text-muted-foreground")}>
              {x.state === "run" ? <Loader2 className="size-3 animate-spin" aria-hidden="true" /> : x.state === "ok" ? "✓" : x.state === "bad" ? "!" : "·"}
            </span>
            <span className={x.state === "wait" ? "text-muted-foreground" : ""}>{x.label}</span>
          </li>
        ))}
      </ul>
    ) : null
  // after the run the list shrinks (everything is saved), so the result stays on screen on its own
  const allDone = note?.id === "all" && pendingAll.length < 1
  const allNode = connected && allDone ? (
    <div className="border-primary/40 bg-primary/5 space-y-3 rounded-xl border p-4" data-testid="fixer-all">
      <div className="font-medium">{t("jobs.all.finished")}</div>
      {stepsList}
      {noteOf("all")}
    </div>
  ) : connected && pendingAll.length >= 1 ? (
    <div className="border-primary/40 bg-primary/5 space-y-3 rounded-xl border p-4" data-testid="fixer-all">
      <div className="font-medium">{t("jobs.all.title")}</div>
      <p className="text-muted-foreground text-xs">{t("jobs.all.sub")}</p>
      {runSteps.length > 0 ? (
        stepsList
      ) : (
        <ul className="list-disc pl-5 text-sm">
          {pendingAll.map((p) => (
            <li key={p.id}>{p.label}</li>
          ))}
        </ul>
      )}
      {pendingAll.some((p) => p.id === "card") && contactLines.length > 0 && working === "" && (
        <div className="bg-background rounded-lg border p-3 text-xs">
          <div className="text-muted-foreground mb-1">{t("jobs.all.prefilled")}</div>
          {contactLines.map((l) => (
            <div key={l}>{l}</div>
          ))}
        </div>
      )}
      <p className="text-muted-foreground text-xs">{t("jobs.all.note")}</p>
      {noteOf("all")}
      <Button disabled={working !== ""} onClick={() => void approveAll()}>
        {spin("all")}
        {t("jobs.all.run")}
      </Button>
    </div>
  ) : null

  const blocks: Record<string, TaskBlock> = {}
  const merged = new Set<string>()
  if (connected) {
    if (cardIds.length > 0) {
      blocks[cardIds[0]] = { title: t("jobs.card.title"), chip: <Chip status={cardStatus} />, node: cardNode }
      cardIds.slice(1).forEach((id) => merged.add(id))
    }
    if (showTags && tagIds.length > 0) {
      blocks[tagIds[0]] = { title: t("jobs.tags.title"), chip: <Chip status={tagsStatus} />, node: tagsNode }
      tagIds.slice(1).forEach((id) => merged.add(id))
    }
    if (showPages && inList(PAGE_ID)) blocks[PAGE_ID] = { title: t("jobs.pages.title"), chip: <Chip status={pagesStatus} />, node: pagesNode }
    for (const id of THEME_IDS) if (inList(id)) blocks[id] = { title: "", chip: <Chip status="permission" />, node: <FixerJobPanel token={token} checkId={id} /> }
  }

  const probeNode = connected ? (
    <div className="space-y-2">
      <div className="font-medium">{t("jobs.probe.title")}</div>
      <p className="text-muted-foreground text-xs">{t("jobs.probe.sub")}</p>
      <Button size="sm" variant="outline" disabled={working !== ""} onClick={() => void runProbe()}>
        {working === "probe" ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}
        {t("jobs.probe.run")}
      </Button>
      {noteOf("probe")}
      {probe && (
        <p className="text-xs" role="status">
          {probe.allowed ? t("jobs.probe.yes", { theme: probe.theme }) : t("jobs.probe.no", { theme: probe.theme })}
          {probe.message ? ` ${probe.message}` : ""}
        </p>
      )}
    </div>
  ) : null

  /** One click per task: what runs it right in the list, and how it stands. Only for tasks the Fixer can save by itself. */
  type Quick = { needsInput?: boolean; done: boolean; working: boolean; error: string; run: () => unknown }
  const quick: Record<string, Quick> = {}
  const errOf = (id: string) => (note?.id === id && !note.ok ? note.text : "")
  if (connected) {
    if (cardIds.length > 0) quick[cardIds[0]] = { needsInput: !cardSaved && !form.phone.trim() && !form.email.trim(), done: cardSaved, working: working === "approve", error: errOf("card"), run: () => approve() }
    if (showTags && tagIds.length > 0) quick[tagIds[0]] = { done: tagsSaved, working: working === "tags", error: errOf("tags"), run: () => approveTags() }
    if (showPages && inList(PAGE_ID) && (madeAny || readyPages.length > 0)) quick[PAGE_ID] = { done: madeAny || passes(PAGE_ID), working: working === "pages", error: errOf("pages"), run: () => approvePages() }
  }

  return { quick: (id: string): Quick | undefined => quick[id], all: allNode, block: (id: string): TaskBlock | undefined => blocks[id], merged: (id: string) => merged.has(id), probe: probeNode }
}
