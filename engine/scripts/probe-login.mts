// Runs Airtime's own storefront login against a real store with a MADE-UP password, to see that it opens the password page,
// finds the form, posts it as a browser would and understands the answer. Prints names only, never a cookie value.
import { httpFetcher } from "../src/http"
import { cookiePairs, parsePasswordForm, storefrontLogin } from "../src/storefront"

const base = (process.argv[2] ?? "").replace(/\/+$/, "")
if (!/^https:\/\/[a-z0-9.-]+$/.test(base)) {
  console.log("Give the store's address, like https://my-store.myshopify.com")
  process.exit(0)
}
const fetcher = httpFetcher({ timeoutMs: 15_000 })
const page = await fetcher(`${base}/password`)
console.log("GET /password:", page.status, "| ended at:", page.finalUrl, "| cookies:", cookiePairs(page.header("set-cookie")).map(([k]) => k).join(", ") || "(none)")
const form = parsePasswordForm(page.text, page.finalUrl || page.url)
console.log("form found:", form ? `yes, posts to ${new URL(form.action).pathname}, hidden fields: ${Object.keys(form.fields).join(", ") || "(none)"}` : "NO")
const result = await storefrontLogin(fetcher, base, "airtime-probe-not-a-password")
console.log("login with a made-up password:", JSON.stringify(result))
console.log(result.ok === false && result.reason === "wrong" ? "OK: the store was asked the way a browser asks, and answered that the password is wrong." : "UNEXPECTED: see above.")
