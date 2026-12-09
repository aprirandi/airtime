# Draft: request for Shopify theme-write exemption

Fill in every `[BRACKET]` before sending. Where to send it: the Partner Dashboard, the app's API access or
"request access" area, or Shopify Partner support if you cannot find it. I could not check the current form from here,
so open it first and paste the sections below into its fields. Send it in English, Shopify reviews in English.

---

## Subject

Request for exemption: write access to theme files (`themeFilesUpsert`) for [APP NAME]

## App

- App name: Airtime [confirm the exact name shown in the Dev Dashboard]
- Client ID: [CLIENT ID]
- Partner organization: [ORG NAME]
- Contact: [NAME], [EMAIL]
- Website / privacy policy: [URL]
- Scopes in use today: `read_themes`, `write_themes` (requested at install), `read_content`, `write_content` (for the About, Contact and Privacy pages) [confirm against shopify.app.toml]
- Theme app extension already released: `airtime-business-card`, with the blocks Business card and Page details

## What the app does

Airtime audits a merchant's store for how well AI assistants and AI search can read it, gives a score, and fixes
what it can. Most fixes are done without touching theme code: a theme app extension for the business card and page
tags, metafields, and Online Store pages. This request is only for the few fixes that exist only in theme code.

## Why we need to write theme files

Two examples we hit on real stores:

1. **Heading structure on the homepage.** Some themes mark up section headings with the wrong tags, so assistants that
   read the raw HTML cannot tell what the page is about. The fix is an edit to the section's `.liquid` file.
2. **`robots.txt.liquid`.** Merchants choose whether AI companies may train on, index, or answer from their content
   (the `Content-Signal` line). Shopify only allows this through the `robots.txt.liquid` template, which an app cannot
   create without theme-write access.

A theme app extension cannot change either of these.

## How we keep it safe

- **Never the live theme.** The app refuses to write when the target theme's role is `MAIN`. It writes only to an
  unpublished duplicate of the theme, which the merchant previews and publishes themselves.
- **The merchant approves the exact change.** The app shows the diff and its checks first. Approval is tied to a hash
  of the proposed files, so a different change cannot be applied under the same approval.
- **Narrow scope.** Only `.liquid` files, at most 10 files and 400 changed lines per change.
- **Automatic checks before anything is written.** Rejects added `<script>`, `<iframe>`, and inline event handlers,
  rejects unbalanced Liquid tags, and flags any new web address.
- **Verified after writing.** The app reads each file back and compares it to what was approved. A mismatch is reported
  as a failure, not as success.
- **Reversible.** The merchant can delete the duplicate theme, and nothing changes on the live store until they publish.
- **No silent writes.** There is no background or scheduled editing. Every write follows a merchant click.
- **Data handling.** Theme content is processed to prepare the fix and is not stored beyond the job record needed to
  show the merchant the diff [confirm retention before sending].

## What happens without the exemption

Today the app prepares the fix and the merchant pastes it in by hand through Online Store, Themes, Edit code, or sends
it to a developer. That works, but most of our merchants are not technical and drop out at this step.

## What we are asking for

Permission for [APP NAME] to call `themeFilesUpsert` on unpublished themes of merchants who install the app and approve
a specific change.

## Evidence we can provide

- A screen recording of the full flow on a development store: start, review the diff, approve, preview the copy, publish.
- The list of files the app is able to change and the checks above.
- [LINK TO PRIVACY POLICY] and [LINK TO SUPPORT PAGE]

---

## Ringkasan (Bahasa Indonesia, tidak untuk dikirim)

Isi di atas menjelaskan bahwa Airtime hanya butuh izin tulis tema untuk beberapa perbaikan yang memang hanya bisa
dilakukan lewat kode tema (heading beranda dan `robots.txt.liquid`), dan bahwa kami tidak pernah menyentuh tema yang tayang,
hanya salinan yang belum diterbitkan, dengan persetujuan pemilik toko atas perubahan yang persis, plus verifikasi setelah
menulis.

Sebelum mengirim, cek tiga hal:

1. **Isi semua `[KURUNG SIKU]`**, terutama nama app, client ID, kontak, dan tautan kebijakan privasi.
2. **Pastikan klaim di bagian keamanan benar** untuk versi yang sedang berjalan. Semuanya berasal dari kode saat ini
   (`engine/src/fixer-ports.ts` dan `engine/src/fixer-jobs.ts`), tetapi bagian retensi data belum saya verifikasi.
3. **Siapkan rekaman layar** alur lengkap di toko dev (mode produksi sungguhan, bukan mock). Shopify biasanya minta
   bukti, dan rekaman yang jelas mempercepat peninjauan.

Catatan jujur: saya tidak bisa menjamin Shopify akan menyetujui, dan saya tidak tahu lama prosesnya. Aplikasi yang
mengubah tema sering diminta menjelaskan kenapa theme app extension tidak cukup, jadi dua contoh di atas sengaja saya taruh
paling depan.


---

## Before you submit: things I could not check

- **Where the app is registered.** The repo says the app lives in the Shopify Dev Dashboard. Shopify's exemption for theme
  writes is aimed at apps that are distributed to merchants. If the app is a custom or development app, Shopify may answer
  that an exemption does not apply, or ask you to publish it first. Open the app in the Dev Dashboard and check its
  distribution setting before writing to Shopify.
- **The exact form.** I could not open Shopify's request form from here. Use the one linked from the app's API access
  area, or ask Partner support for the right channel, and paste the sections above into its fields.
- **Evidence.** Record the screen video in production mode on a development store (not the mock), because Shopify may
  ask for it.
