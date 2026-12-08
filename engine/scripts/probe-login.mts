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
// what the store says to a wrong password, with the form's token and session, and without them: a store that processes the
// password says so in words; one that refuses the request itself does not
const words = (html: string) => [...new Set((html.match(/(?:wrong|incorrect|invalid|try again|not correct)[^<"]{0,50}/gi) ?? []).map((x) => x.trim()))].slice(0, 3).join(" | ") || "(no message)"
if (form) {
  const jar = cookiePairs(page.header("set-cookie")).map(([k, v]) => `${k}=${v}`).join("; ")
  const host = new URL(base).host
  for (const [label, fields, cookie] of [["with the token and the session", form.fields, jar], ["without the token", {}, jar], ["without the session", form.fields, ""]] as const) {
    const r = await fetcher(form.action, { method: "POST", body: new URLSearchParams({ ...fields, password: "airtime-probe-not-a-password" }).toString(), noRedirect: true, headers: { "content-type": "application/x-www-form-urlencoded" }, cookie: { host, value: cookie } })
    console.log(`wrong password ${label}: status ${r.status} | says: ${words(r.text)}`)
  }
}
const result = await storefrontLogin(fetcher, base, "airtime-probe-not-a-password")
console.log("login with a made-up password:", JSON.stringify(result))
console.log(result.ok === false && result.reason === "wrong" ? "OK: the store was asked the way a browser asks, and answered that the password is wrong." : "UNEXPECTED: see above.")
