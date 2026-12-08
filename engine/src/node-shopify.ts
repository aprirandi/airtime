/** Where Shopify sends the owner back after they approve (or refuse) the connection. A Vercel function: it answers with a redirect to Airtime's own page. */
import type { IncomingMessage, ServerResponse } from "node:http"
import { handleShopifyCallback, shopifyFromEnv } from "./shopify-connect"
import { storeFromEnv } from "./sites"

export function makeShopifyHandler(env: () => Record<string, string | undefined> = () => process.env) {
  return async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const go = (location: string) => {
      res.writeHead(302, { location, "cache-control": "no-store", "referrer-policy": "no-referrer" })
      res.end()
    }
    if (req.method !== "GET") {
      res.writeHead(405, { allow: "GET", "cache-control": "no-store" })
      return void res.end()
    }
    const config = shopifyFromEnv(env())
    const store = storeFromEnv(env())
    if (!config || !store) return go("/#/shopify?status=off")
    const query: Record<string, string> = {}
    for (const [k, v] of new URL(req.url ?? "/", "http://x").searchParams) query[k] = v
    try {
      go((await handleShopifyCallback(query, config, store)).location)
    } catch {
      go("/#/shopify?status=exchange")
    }
  }
}

export default makeShopifyHandler()
