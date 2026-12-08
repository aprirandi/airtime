# Airtime theme app extension

Puts the business card (Organization JSON-LD) in the `<head>` of a store's theme as an **app embed**, so Airtime does not need
to write theme files (no `write_themes` exemption). Airtime writes the card into this app's own metafield
(`airtime.business_card`), the extension prints it, and the owner turns it on once in the theme editor.

## Deploy (once, from a computer with Shopify CLI)

The app already exists in the Dev Dashboard, so link to it instead of creating a new one:

```
cd shopify-app
shopify app config link        # choose the existing Airtime app; this creates shopify.app.toml
shopify app deploy             # releases the extension as a new app version
```

`config link` writes the app's current settings (scopes, redirect URL) into `shopify.app.toml`; check them before deploying,
because a deploy also releases that configuration. Do not commit `shopify.app.toml` or `.env`.
