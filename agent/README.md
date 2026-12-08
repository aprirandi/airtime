# Airtime fixer agent (first version)

Runs [OpenCode](https://opencode.ai) with a **free model** on a copy of a theme, so a fix such as the heading order is
written for you and shown as a patch. It does not need Shopify's theme-write exemption, because you pull and push the theme
yourself with Shopify CLI (or paste the patch).

```
npm i -g opencode-ai
shopify theme pull --theme <id-of-a-copy>       # a duplicate of your theme, never the live one
# on the Airtime page, open the finding and click "Copy prompt", save it as prompt.txt
agent/fix.sh <theme-folder> prompt.txt
```

Then read `airtime-fix.patch`. Undo: `git checkout . && rm airtime-fix.patch`. Check the result on the duplicate theme's
preview, then publish it yourself and press Re-check on the Airtime page.

## Things to know before using it on a client's theme

- Free models rotate, and some free OpenCode models may log or train on what they receive. The theme code is sent to the
  model's provider. Use it on a client's theme only with their agreement, and read the provider's terms for the model you pick.
  List models with `opencode models opencode`.
- A model can be wrong. The patch is the safety: nothing is applied unless you apply it, and the finding is only closed when
  Re-check on the Airtime page passes.
- Not every finding can be fixed in theme files (for example a page that is mostly scripts and data).
