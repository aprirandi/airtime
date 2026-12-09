/**
 * The Fixer agent that writes a fix to the owner's theme code as a patch. It runs in a GitHub Actions job on a free AI model
 * (OpenCode). This repository is public, so nothing about a client's theme may ever reach a log or an artifact: the job
 * receives the theme files from Airtime over HTTPS, writes only a patch back to Airtime, and prints nothing but a status.
 * Nothing is written to the store here; the owner reads the patch and applies it.
 */
import { timingSafeEqual } from "node:crypto"
import { adminQuery } from "./shopify-admin"
import { readFiles, THEME_ID, type Admin } from "./shopify-themes"

export interface AgentConfig {
  /** the secret the GitHub job proves itself with (a GitHub secret, never a workflow input) */
  key: string
  /** a fine-grained GitHub token that may only start workflows in the repository */
  githubToken: string
  repo: string
  workflow: string
  ref: string
}

export function agentFromEnv(env: Record<string, string | undefined> = process.env): AgentConfig | null {
  const key = env["AGENT_KEY"]
  const githubToken = env["GITHUB_DISPATCH_TOKEN"]
  if (!key || key.length < 24 || !githubToken) return null
  return { key, githubToken, repo: env["AGENT_REPO"] || "aprirandi/airtime", workflow: env["AGENT_WORKFLOW"] || "fixer-agent.yml", ref: env["AGENT_REF"] || "main" }
}

export const keyOk = (given: unknown, expected: string) => {
  if (typeof given !== "string") return false
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

export type { FixerJob as AgentJob, FixerState as JobStatus } from "./fixer-jobs"
export { MAX_PATCH } from "./fixer-jobs"
export const JOBS_PER_DAY = 3
export const MAX_ATTEMPTS = 3
const FETCH_JSON = (u: string, i: RequestInit) => fetch(u, i)

/** Starts the GitHub workflow. The only input is the job id, which is not a secret: the job must also hold the key. */
export async function dispatchJob(cfg: AgentConfig, jobId: string, doFetch: typeof FETCH_JSON = FETCH_JSON): Promise<{ ok: boolean; status: number }> {
  const r = await doFetch(`https://api.github.com/repos/${cfg.repo}/actions/workflows/${encodeURIComponent(cfg.workflow)}/dispatches`, {
    method: "POST",
    headers: { authorization: `Bearer ${cfg.githubToken}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "content-type": "application/json", "user-agent": "airtime" },
    body: JSON.stringify({ ref: cfg.ref, inputs: { job_id: jobId } }),
  })
  return { ok: r.status === 204, status: r.status }
}

/** For a finding that lives in a known kind of markup: only the files with that markup are given to the agent. */
export const ONLY_FOR: Record<string, RegExp> = { raw_html_content: /<h[1-6][\s>]/i }

const WANTED = /^(layout|sections|snippets|blocks|templates)\/[A-Za-z0-9_.-]+\.liquid$/
const MAX_FILES = 200
const MAX_FILE = 200_000
const MAX_TOTAL = 2_500_000

/** The theme's text files the agent may need (Liquid only), within a size budget; `only` keeps the files whose text matches. Never images, settings or secrets. */
export async function themeSources(c: Admin, themeId: string, only?: RegExp): Promise<{ filename: string; content: string }[]> {
  if (!THEME_ID.test(themeId)) throw new Error("not a theme id")
  const names: string[] = []
  let after: string | null = null
  for (let page = 0; page < 6; page++) {
    const r: { theme: { files: { nodes: { filename: string; size: string | number }[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } } | null } = await adminQuery({
      ...c,
      query: `query($id: ID!, $after: String) { theme(id: $id) { files(first: 250, after: $after) { nodes { filename size } pageInfo { hasNextPage endCursor } } } }`,
      variables: { id: themeId, after },
    })
    for (const f of r.theme?.files.nodes ?? []) if (WANTED.test(f.filename) && Number(f.size) <= MAX_FILE) names.push(f.filename)
    if (!r.theme?.files.pageInfo.hasNextPage) break
    after = r.theme.files.pageInfo.endCursor
  }
  const out: { filename: string; content: string }[] = []
  let total = 0
  const chosen = names.slice(0, MAX_FILES)
  for (let i = 0; i < chosen.length; i += 25) {
    for (const f of await readFiles(c, themeId, chosen.slice(i, i + 25))) {
      if (f.content === null || total + f.content.length > MAX_TOTAL) continue
      // the agent pays tokens for every file it opens, so a finding that lives in a known kind of markup gets only those files
      if (only && !only.test(f.content)) continue
      total += f.content.length
      out.push({ filename: f.filename, content: f.content })
    }
  }
  return out
}
