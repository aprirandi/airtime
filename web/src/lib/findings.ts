/** What the check found, in plain words for a store owner. Anything not listed falls back to the task's own title. */
const FINDINGS: Record<string, { en: string; id: string }> = {
  raw_html_content: { en: "AI assistants cannot read the text on your homepage yet", id: "Asisten AI belum bisa membaca tulisan di halaman utama toko Anda" },
  robots_txt: { en: "Your store has no clear rules for AI robots", id: "Toko Anda belum punya aturan yang jelas untuk robot AI" },
  sitemap: { en: "AI cannot easily find all your products: your page map is not listed", id: "AI sulit menemukan semua produk Anda: peta halaman toko belum didaftarkan" },
  jsonld_organization: { en: "Your store has not introduced itself to AI: who you are and what you sell", id: "Toko Anda belum memperkenalkan diri ke AI: siapa Anda dan apa yang dijual" },
  organization_completeness: { en: "Your contact details and address are missing for AI", id: "Kontak dan alamat toko Anda belum ada untuk AI" },
  trust_pages: { en: "Your About, Contact or Privacy page is missing", id: "Halaman Tentang, Kontak, atau Privasi belum ada" },
  metadata_complete: { en: "Your page titles and descriptions are incomplete", id: "Judul dan keterangan halaman Anda belum lengkap" },
  pricing_structured: { en: "AI cannot read your product prices clearly", id: "AI belum bisa membaca harga produk Anda dengan jelas" },
  content_signals: { en: "You have not said whether AI may use your content", id: "Anda belum menentukan apakah AI boleh memakai konten toko" },
  agents_md: { en: "There are no instructions for AI shopping assistants", id: "Belum ada petunjuk untuk asisten belanja AI" },
  llms_txt: { en: "There is no short guide to your store for AI", id: "Belum ada panduan singkat tentang toko Anda untuk AI" },
}

export const findingOf = (id: string, lang: "en" | "id", fallback: string) => FINDINGS[id]?.[lang] ?? fallback
