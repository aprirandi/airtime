// Runs inside the GitHub Actions job (.github/workflows/fixer-agent.yml). This repository is public: this script prints NOTHING
// about the theme or the model's work, only a one-line status. The theme files and the patch go over HTTPS to Airtime.
import { execFileSync, spawnSync } from "node:child_process"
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
writeFileSync(join(work, "opencode.json"), JSON.stringify({ $schema: "https://opencode.ai/config.json", permission: { bash: "deny", webfetch: "deny", edit: "allow" } }))
const bin = join(process.cwd(), "node_modules", ".bin", "opencode")
const models = spawnSync(bin, ["models", "opencode"], { encoding: "utf8" }).stdout?.split("\n").map((x) => x.trim()).filter(Boolean) ?? []
const wanted = process.env.AGENT_MODEL || "opencode/deepseek-v4.1-flash-free"
const model = models.includes(wanted) ? wanted : models.find((m) => m.endsWith("-free"))
if (!model) await finish("No free model is available right now.")

const guard = "You are working only inside the current folder, a copy of a Shopify theme. Edit files in this folder only. Change only what the problem needs and keep the design, text and behaviour. If you cannot fix it inside this folder, say so and change nothing."
const env = { ...process.env }
delete env.AGENT_KEY
// the model's output is dropped, not printed: it can quote the theme and this log is public
const run = spawnSync(bin, ["run", "-m", model, `${guard}\n\n${prompt}`], { cwd: work, env, timeout: 12 * 60_000, stdio: ["ignore", "ignore", "ignore"] })
if (run.error || run.status !== 0) await finish("The agent did not finish.")

const patch = git("diff")
if (!patch.trim()) await finish("The agent made no change.")
// the whole text of each changed file goes back too: Airtime builds the diff itself and checks it before showing it
const changed = git("diff", "--name-only").split("\n").map((x) => x.trim()).filter(Boolean).slice(0, 10).map((filename) => ({ filename, content: readFileSync(join(work, filename), "utf8") }))
const pushed = await post({ action: "agent_push", patch, files: changed, summary: `${model.replace("opencode/", "")}: ${patch.split("\n").filter((l) => l.startsWith("+++ ")).map((l) => l.slice(6)).join(", ").slice(0, 300)}` })
await finish(pushed.status === 200 ? "" : "The result could not be saved.")
