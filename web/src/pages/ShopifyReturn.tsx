import { useEffect } from "react"

import { useI18n } from "@/lib/i18n"

/** Where Shopify sends the owner back to. The page's private link was kept in this tab before leaving; it is used to go back to the page. */
export const PENDING_KEY = "airtime.shopify.pending"
export const FLASH_KEY = "airtime.shopify.flash"

export function ShopifyReturn({ status, go }: { status: string; go: (hash: string) => void }) {
  const { t } = useI18n()
  let token = ""
  try {
    token = sessionStorage.getItem(PENDING_KEY) ?? ""
  } catch {
    /* no storage: the owner is told to open their page again */
  }
  useEffect(() => {
    if (!token) return
    try {
      sessionStorage.setItem(FLASH_KEY, status)
      sessionStorage.removeItem(PENDING_KEY)
    } catch {
      /* the page opens without the message */
    }
    go(`#/s/${token}`)
  }, [token, status, go])
  if (token) return null
  return (
    <div className="mx-auto max-w-xl space-y-3 py-12 text-sm">
      <p>{t(`shopify.return.${status === "ok" ? "ok" : "lost"}`)}</p>
      <p className="text-muted-foreground">{t("shopify.return.open")}</p>
    </div>
  )
}
