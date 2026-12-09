# Automated Fixer Agent

The Fixer takes one recommendation from an audit, has an agent write the fix to the store's theme code, checks it, and then
**waits for the owner to approve the exact change**. It never applies anything on its own.

## Lifecycle of a job

```
recommendation_selected → job_created → agent_started → analyzing → preparing_fix → validating
  → awaiting_approval → applying → verifying → completed
                              ↘ ready_to_apply (the store refused the write: apply the patch by hand; "Try applying again" later)
any state before completed → failed (with error_code and a readable reason)
```

The allowed moves are in `engine/src/fixer-jobs.ts` (`canTransition`); an illegal move throws and writes nothing. Every move
adds a log line (never theme code, never a secret).

- **One job per scan and recommendation.** The job key is `site | check | scanned_at`. Asking again returns the existing job
  (`reused: true`); in Supabase a unique index (`agent_jobs_one_per_scan`) makes two clicks at once create one job.
- **Approval is exact.** `agent_approve` needs `approve: true` and the `proposal_hash` of the change that was shown. Approving
  moves the job `awaiting_approval → applying` with a conditional update, so a double click applies once; approving a
  completed job again is a no-op.
- **Safe and reversible.** The change is written to an **unpublished copy** of the theme, never the live one (the port refuses
  `role == MAIN`), then read back and compared with the approved text. The owner previews and publishes the copy.
- **No theme-write assumption.** `themeFilesUpsert` needs `write_themes` *and* a Shopify exemption. If Shopify refuses, the
  job ends in `ready_to_apply` with the patch to apply by hand.
- **Retry.** A failed job can be retried (`agent_retry`, up to 3 attempts per scan; 3 jobs per day per site).
- **Validation** (server side, before anything is shown for approval): only `layout|sections|snippets|blocks|templates/*.liquid`;
  at most 10 files and 400 changed lines; no added `<script>`, `<iframe>`, `javascript:` or inline handler; Liquid tags still
  match; new web addresses are a warning. The server builds the diff itself from the before/after text.

## Where the code is

| Piece | File |
| --- | --- |
| States, mode choice, diff, proposal, validation, `advance` | `engine/src/fixer-jobs.ts` |
| Ports (theme read/write) — real Shopify and the mock, mock dispatcher, mock agent | `engine/src/fixer-ports.ts` |
| Actions `agent_start / agent_status / agent_retry / agent_approve` (owner), `agent_pull / agent_push` (GitHub job, key auth) | `engine/src/sites.ts` |
| Mode wiring from the environment | `engine/src/node-site.ts` |
| GitHub Actions job (production agent) | `.github/workflows/fixer-agent.yml`, `agent/run.mjs` |
| Panel in the Fixer Jobs list | `web/src/pages/FixerJobPanel.tsx` |
| Table | `supabase/schema.sql` (`agent_jobs`, re-runnable) |

## Modes and environment variables

| Variable | Meaning |
| --- | --- |
| `FIXER_MODE` | `mock` or `production`. Anything else turns the Fixer **off**. |
| `FIXER_ALLOW_MOCK` | `1` allows `FIXER_MODE=mock` on a deployed server (`VERCEL` / `NODE_ENV=production`). Normally unset. |
| `AGENT_KEY` | Production. 24+ characters. Set in Vercel and as a GitHub secret of the same name. Proves the GitHub job to Airtime. |
| `GITHUB_DISPATCH_TOKEN` | Production. A token with Actions read/write on the repository only. Set in Vercel. |
| `AGENT_REPO`, `AGENT_WORKFLOW`, `AGENT_REF` | Optional. Default `aprirandi/airtime`, `fixer-agent.yml`, `main`. |
| `FIXER_JOBS_PER_DAY`, `FIXER_MAX_ATTEMPTS` | Optional, whole numbers 1 to 100 (default 3 and 3). Jobs one page may start in 24 hours, and attempts one scan may have. Every job can cost money on a paid model, so keep these low outside development. |
| `AIRTIME_API`, `AGENT_MODEL` | GitHub Actions *variables* (not secrets) for the workflow. `AGENT_MODEL` is `deepseek/<name>` when paid, default `deepseek/deepseek-flash` (OpenCode also offers `deepseek/deepseek-v4-pro`). |
| `DEEPSEEK_API_KEY` | GitHub Actions **secret**. When set, the agent uses DeepSeek through OpenCode and never falls back to a free model. When unset, free OpenCode models are tried. |

Resolution: with `FIXER_MODE` unset, the Fixer is **production** if `AGENT_KEY` and `GITHUB_DISPATCH_TOKEN` are set, **mock**
on a developer machine, and **off** on a deployed server. Production with a missing secret is **off with a reason**, never
mock. Mock on a deployed server is refused unless `FIXER_ALLOW_MOCK=1`. Every response carries `mode`, and the panel shows a
banner saying MOCK or live. Secrets are never put in logs, job rows or responses.

A Vercel environment variable is read only by deployments made **after** it was saved. After changing one, the next merge to
`main` (any change) deploys with it; an earlier deployment keeps its old values.

## What the mock is (and is not)

`FIXER_MODE=mock` swaps the edges, not the flow:

| Real | Mock |
| --- | --- |
| Supabase `agent_jobs` | `memoryStore()` (same rules, incl. the unique key) |
| Shopify Admin read/write | `MockShopify`: a live theme and a copy, in memory |
| GitHub Actions dispatch | `MockDispatcher`: records the job id, makes no request |
| AI model in GitHub Actions | `mockAgent`: closes heading-level gaps deterministically |

It can simulate: `agent_crash`, `no_change`, `bad_output`, `read_fail`, `dispatch_fail`, `write_denied`, `write_corrupt`,
`verify_fail` (the panel has a *Simulate* menu; the server reads `scenario` only in mock mode). Passing mock tests prove the
**flow and the guards**; they say nothing about Shopify's real answers or about how good a real model's fix is.

## Run it locally

```bash
cd web && npm run build:site
cd ../engine && npx tsx scripts/serve.mts      # http://localhost:8790, FIXER_MODE=mock
```

## Before production

1. Run `supabase/schema.sql` (new `agent_jobs` columns and the unique index).
2. Set `AGENT_KEY` (Vercel + GitHub secret), `GITHUB_DISPATCH_TOKEN` (Vercel), `FIXER_MODE=production`; merge so the workflow is on `main`; redeploy Vercel.
3. Connect a dev store, run one job end to end, and confirm: the GitHub log shows only a status line; the proposal appears; approval writes to a copy or lands in `ready_to_apply` with Shopify's own words.
4. Decide on the Shopify theme-write exemption (or the Theme Access route) if automatic apply is wanted.
