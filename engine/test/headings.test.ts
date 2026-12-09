import { describe, expect, it } from "vitest"
import { fixHeadingLevels, fixHeadingText } from "../src/headings"

describe("rule-based heading fixer", () => {
  it("closes a skipped level and keeps the closing tag in step", () => {
    expect(fixHeadingText("<h2>A</h2><h4 class=\"x\">B</h4>")).toBe("<h2>A</h2><h3 class=\"x\">B</h3>")
  })
  it("keeps siblings and a clean outline untouched", () => {
    const ok = "<h1>A</h1><h2>B</h2><h3>C</h3><h2>D</h2><h3>E</h3>"
    expect(fixHeadingText(ok)).toBe(ok)
  })
  it("moves a whole skipped branch up one level, not just its first heading", () => {
    expect(fixHeadingText("<h2>A</h2><h4>B</h4><h5>C</h5><h4>D</h4>")).toBe("<h2>A</h2><h3>B</h3><h4>C</h4><h3>D</h3>")
  })
  it("works across Liquid output inside headings", () => {
    expect(fixHeadingText("<h2>{{ a }}</h2>{% if x %}<h5>{{ b }}</h5>{% endif %}")).toBe("<h2>{{ a }}</h2>{% if x %}<h3>{{ b }}</h3>{% endif %}")
  })
  it("only returns files that changed, and only allowed Liquid files", () => {
    const out = fixHeadingLevels([
      { filename: "sections/a.liquid", content: "<h2>A</h2><h4>B</h4>" },
      { filename: "sections/b.liquid", content: "<h2>A</h2><h3>B</h3>" },
      { filename: "assets/c.js", content: "<h2>A</h2><h4>B</h4>" },
    ])
    expect(out.map((c) => c.filename)).toEqual(["sections/a.liquid"])
  })
})
