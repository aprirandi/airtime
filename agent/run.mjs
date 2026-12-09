// Runs inside the GitHub Actions job (.github/workflows/fixer-agent.yml). This repository is public: this script prints NOTHING
// about the theme or the model's work, only a one-line status. The theme files and the patch go over HTTPS to Airtime.
import { execFileSync, spawn, spawnSync } from "node:child_process"
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs"
import { dirname, join, normalize, isAbsolute } from "node:path"

const API = process.env.AIRTIME_API || "https://airtime-ai.vercel.app/api/site"
const KEY = process.env.AGENT_KEY
const JOB = process.env.JOB_ID
if (!KEY || !JOB) throw new Error("missing settings")

const post = async (body) => {
  const r = await fetch(API, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ agent_key: KEY, job_id: JOB, ...body }) })
  return { status: r.status, json: await r.json().catch(() => ({})) }
}
const finish = async (error) => {
  if (error) await post({ action: "agent_push", error }).catch(() => undefined)
  console.log(`job ${JOB}: ${error ? "failed" : "done"}`)
  process.exit(error ? 1 : 0)
}

const pulled = await post({ action: "agent_pull" })
if (pulled.status !== 200) await finish("The theme could not be read.")
const { prompt, files } = pulled.json

const work = join(process.cwd(), "work", "theme")
mkdirSync(work, { recursive: true })
for (const f of files) {
  const n = normalize(f.filename)
  if (isAbsolute(n) || n.startsWith("..") || n.includes("\0")) continue
  mkdirSync(dirname(join(work, n)), { recursive: true })
  writeFileSync(join(work, n), f.content)
}
const git = (...a) => execFileSync("git", ["-c", "user.email=a@airtime.local", "-c", "user.name=airtime", ...a], { cwd: work, stdio: "pipe" }).toString()
git("init", "-q")
git("add", "-A")
git("commit", "-qm", "before")

// no shell, no web: the agent may only read and edit the files in this folder
writeFileSync(join(work, "opencode.json"), JSON.stringify({ $schema: "https://opencode.ai/config.json", permission: { bash: "deny", webfetch: "deny", edit: "allow", external_directory: "deny" }, tools: { bash: false, webfetch: false } }))
const bin = join(process.cwd(), "node_modules", ".bin", "opencode")
// A paid DeepSeek model when DEEPSEEK_API_KEY is set; otherwise the free OpenCode models. With the key set, the run never
// falls back to a free model: the owner agreed to one provider, and the theme must not go to another.
const paid = Boolean(process.env.DEEPSEEK_API_KEY)
const listed = (provider) => spawnSync(bin, ["models", provider], { encoding: "utf8" }).stdout?.split("\n").map((x) => x.trim()).filter(Boolean) ?? []
let candidates
if (paid) {
  const models = listed("deepseek")
  const wanted = (process.env.AGENT_MODEL || "").startsWith("deepseek/") ? process.env.AGENT_MODEL : "deepseek/deepseek-flash"
  if (!models.includes(wanted)) await finish(`The model ${wanted} is not offered by OpenCode. Available: ${models.slice(0, 8).join(", ") || "none"}. Set the AGENT_MODEL variable to one of them.`)
  candidates = [wanted]
} else {
  const models = listed("opencode")
  const wanted = process.env.AGENT_MODEL || "opencode/deepseek-v4.1-flash-free"
  const free = models.filter((m) => m.endsWith("-free"))
  candidates = [...(models.includes(wanted) ? [wanted] : []), ...free.filter((m) => m !== wanted)].slice(0, 4)
}
if (!candidates.length) await finish("No model is available right now.")

const guard = "You are working only inside the current folder, a copy of a Shopify theme. There is no shell: do not try to run commands. Use only your file tools to read, search and edit files (read, glob, grep, list, edit). Be economical: search with grep to find where the problem is, open only the files you need and never the whole folder, make the smallest edit that fixes it, then stop without explaining. Edit files in this folder only. Change only what the problem needs and keep the design, text and behaviour. If you cannot fix it inside this folder, say so and change nothing."
const env = { ...process.env }
delete env.AGENT_KEY

// Before the real work, ask each free model a question with no theme in it. A model that does not answer in a minute is
// skipped, so one slow or overloaded free model does not use up the whole run. This question holds nothing of the client's,
// so its answer may be read here; the real run's output may not (it can quote the theme and this log is public).
let model = ""
const skipped = []
for (const m of candidates) {
  const t0 = Date.now()
  const ping = spawnSync(bin, ["run", "-m", m, "Reply with the single word OK."], { cwd: work, env, encoding: "utf8", timeout: 75_000 })
  if (!ping.error && ping.status === 0 && /ok/i.test(ping.stdout ?? "")) { model = m; break }
  skipped.push(`${m.replace("opencode/", "")}: ${ping.error?.code === "ETIMEDOUT" ? "no answer in 75s" : `exit ${ping.status}`} (${Math.round((Date.now() - t0) / 1000)}s)`)
}
for (const line of skipped) console.log(`skipped ${line}`)
if (!model) await finish(`No free model answered a one-word test (${skipped.length} tried). Try again later.`)
console.log(`model ${model.replace("opencode/", "")}`)

const t1 = Date.now()
// Each step re-sends the whole conversation, so tokens grow with the square of the steps. The run is therefore stopped after
// MAX_STEPS tool calls and after MAX_MINUTES, and keeps whatever was already edited.
const MAX_STEPS = 40
const MAX_MINUTES = 6
// The model's words are never printed: they can quote the theme and this log is public. Its events are read here only to
// count them (how many of each kind, which tools it used, whether it reported an error), and only those counts are printed.
const kinds = {}
const tools = {}
const problems = []
let steps = 0
let stopped = ""
let ranShell = false
const ended = await new Promise((resolve) => {
  const child = spawn(bin, ["run", "--format", "json", "-m", model, `${guard}\n\n${prompt}`], { cwd: work, env, stdio: ["ignore", "pipe", "ignore"] })
  const timer = setTimeout(() => { stopped = `${MAX_MINUTES} minutes`; child.kill("SIGKILL") }, MAX_MINUTES * 60_000)
  let buf = ""
  const take = (line) => {
    let ev
    try { ev = JSON.parse(line) } catch { return }
    const kind = String(ev?.type ?? "unknown").slice(0, 40)
    kinds[kind] = (kinds[kind] ?? 0) + 1
    const tool = ev?.part?.tool ?? ev?.tool
    if (typeof tool === "string") {
      tools[tool.slice(0, 30)] = (tools[tool.slice(0, 30)] ?? 0) + 1
      // a shell command that really ran: the config forbids it, so this means the config was not honoured
      if (tool === "bash" && ev?.part?.state?.status !== "error") ranShell = true
      if (kind.includes("tool") && ++steps >= MAX_STEPS && !stopped) { stopped = `${MAX_STEPS} steps`; child.kill("SIGKILL") }
    }
    if (ev?.part?.state?.status === "error" || /error/i.test(kind)) problems.push(String(ev?.error?.name ?? ev?.part?.state?.status ?? kind).slice(0, 60))
  }
  child.stdout.on("data", (d) => {
    buf += d
    let i
    while ((i = buf.indexOf("\n")) >= 0) { take(buf.slice(0, i)); buf = buf.slice(i + 1) }
  })
  child.on("close", (code) => { clearTimeout(timer); resolve({ code }) })
  child.on("error", () => { clearTimeout(timer); resolve({ code: -1 }) })
})
const mins = Math.round((Date.now() - t1) / 6000) / 10
const count = (o) => Object.entries(o).map(([k, v]) => `${k}x${v}`).join(" ") || "none"
const summary = `events: ${count(kinds)} | tools: ${count(tools)} | errors: ${[...new Set(problems)].slice(0, 5).join(", ") || "none"} | ${mins} min${stopped ? ` | stopped at ${stopped}` : ""}`
console.log(summary)
const short = model.replace("opencode/", "")
if (ranShell) await finish("The agent ran shell commands, which are not allowed here. Its result was discarded.")
// a run that was stopped keeps what it edited; one that ended by itself with an error code does not
if (!stopped && ended.code !== 0) await finish(`The agent stopped with exit code ${ended.code ?? "none"} after ${mins} minutes on ${short}.`)

const patch = git("diff")
if (!patch.trim()) await finish(`The agent made no change${stopped ? ` and was stopped at ${stopped}` : ""}. (${summary})`)
// the whole text of each changed file goes back too: Airtime builds the diff itself and checks it before showing it
const changed = git("diff", "--name-only").split("\n").map((x) => x.trim()).filter(Boolean).slice(0, 10).map((filename) => ({ filename, content: readFileSync(join(work, filename), "utf8") }))
const pushed = await post({ action: "agent_push", patch, files: changed, summary: `${model.replace("opencode/", "")}: ${patch.split("\n").filter((l) => l.startsWith("+++ ")).map((l) => l.slice(6)).join(", ").slice(0, 300)}` })
await finish(pushed.status === 200 ? "" : "The result could not be saved.")
