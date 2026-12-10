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

Since 8 December 2026 Shopify rejects a deploy of an app that has a theme app extension, an app embed or `write_themes` unless
the app declares its network access. Airtime's blocks only print JSON-LD into the page and load nothing from outside, so the
declaration is an empty list. Add this to your local `shopify.app.toml` before `shopify app deploy`:

```toml
[network_access]
allowed_sources = []
```

This is what the red "Allowed sources required" banner in the Dev Dashboard asks for; it cannot be fixed in the dashboard itself.

## Blocks in this extension

- `airtime-business-card` ("Business card"): the Organization JSON-LD.
- `airtime-page-tags` ("Page details"): only the canonical, og:type, og:image and Product tags the store is missing.

After `shopify app deploy`, open the theme editor, App embeds, and switch both on. If the list is empty, the released
version has no extension: check that `shopify app deploy` printed the extension name, and that the newest version in the
Dev Dashboard (Versions) is Active.

## Permission for About and Contact pages

Airtime creates these pages with the Admin API, which needs `write_content`. Add `read_content,write_content` to the
`scopes` line of your local `shopify.app.toml`, run `shopify app deploy`, then approve the new permission for the store in
Shopify and reconnect the store on the Airtime page. A store that never grants it still connects; the job only shows
"needs one more permission".
