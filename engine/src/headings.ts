/**
 * The rule-based heading fixer: closes skipped heading levels (h2 followed by h4 becomes h2 then h3) without a model. It only
 * ever rewrites the digit in `<hN` / `</hN>` tags, so the result is predictable, takes milliseconds and passes the
 * headings-only validation by construction. Anything it cannot decide (no skipped level found) is left to the AI agent.
 */
import { ALLOWED_FILE, type ChangedFile, type ThemeFile } from "./fixer-jobs"

const HEADING = /<(\/?)h([1-6])(\b[^>]*)>/gi

/** The new text of one file, or the same text when no level is skipped. */
export function fixHeadingText(text: string): string {
  const outline: { orig: number; now: number }[] = []
  const open: number[] = []
  return text.replace(HEADING, (all, slash: string, level: string, rest: string) => {
    const n = Number(level)
    if (slash) {
      const l = open.pop() ?? n
      return `</h${l}>`
    }
    while ((outline.at(-1)?.orig ?? 0) >= n && outline.length) outline.pop()
    const top = outline.at(-1)
    const now = top ? Math.min(n, top.now + 1) : n
    outline.push({ orig: n, now })
    open.push(now)
    return now === n ? all : `<h${now}${rest}>`
  })
}

export function fixHeadingLevels(files: ThemeFile[]): ChangedFile[] {
  const out: ChangedFile[] = []
  for (const f of files) {
    if (!ALLOWED_FILE.test(f.filename)) continue
    const after = fixHeadingText(f.content)
    if (after !== f.content) out.push({ filename: f.filename, before: f.content, after })
  }
  return out
}
