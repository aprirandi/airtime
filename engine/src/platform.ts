/**
 * Which platform a site runs on, read from its homepage, for a client who did not say. Only platforms with clear
 * marks in the page are recognised; anything else is "" (unknown), never a guess. WooCommerce sites are WordPress sites.
 */
export function detectPlatform(html: string): "wordpress" | "shopify" | "wix" | "squarespace" | "" {
  const page = html.slice(0, 400_000)
  if (/<meta[^>]+name=["']generator["'][^>]+content=["']WordPress/i.test(page) || /\/wp-(?:content|includes)\//i.test(page)) return "wordpress"
  if (/cdn\.shopify\.com|Shopify\.theme|myshopify\.com/i.test(page)) return "shopify"
  if (/<meta[^>]+name=["']generator["'][^>]+content=["']Wix\.com|static\.wixstatic\.com|static\.parastorage\.com/i.test(page)) return "wix"
  if (/<meta[^>]+name=["']generator["'][^>]+content=["']Squarespace|static1\.squarespace\.com|assets\.squarespace\.com/i.test(page)) return "squarespace"
  return ""
}

/**
 * The store's own myshopify.com address, when the page it was asked for is on it or says so: the address itself, or the one
 * Shopify's scripts put in the page. Empty when neither tells. Only a well-formed myshopify.com address is ever returned.
 */
export function shopifyDomainOf(host: string, html: string): string {
  const own = host.toLowerCase()
  if (/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(own)) return own
  const page = html.slice(0, 400_000)
  const m =
    /Shopify\.shop\s*=\s*["']([a-z0-9][a-z0-9-]*\.myshopify\.com)["']/i.exec(page) ??
    /["']myshopify_domain["']\s*:\s*["']([a-z0-9][a-z0-9-]*\.myshopify\.com)["']/i.exec(page) ??
    /["']shop["']\s*:\s*["']([a-z0-9][a-z0-9-]*\.myshopify\.com)["']/i.exec(page)
  return m ? (m[1] as string).toLowerCase() : ""
}
