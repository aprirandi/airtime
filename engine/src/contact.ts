/**
 * The contact details and address the owner gives for the business card. They are published to AI assistants, so they are
 * checked and cleaned here, and only what the owner typed is ever used: nothing is guessed.
 */
export interface Contact {
  phone: string
  email: string
  street: string
  locality: string
  region: string
  postcode: string
  country: string
}

export class ContactError extends Error {}

const clean = (v: unknown, max: number) =>
  typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f<>{}%&"\\]/g, " ").replace(/\s+/g, " ").trim().slice(0, max) : ""

export function validateContact(raw: unknown): Contact {
  const r = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>
  const c: Contact = {
    phone: clean(r["phone"], 24),
    email: clean(r["email"], 120).toLowerCase(),
    street: clean(r["street"], 120),
    locality: clean(r["locality"], 60),
    region: clean(r["region"], 60),
    postcode: clean(r["postcode"], 16),
    country: clean(r["country"], 60),
  }
  if (c.phone && (!/^[+\d][\d ().-]*$/.test(c.phone) || c.phone.replace(/\D/g, "").length < 6)) throw new ContactError("Enter a phone number with at least 6 digits, like +62 21 555 0123.")
  if (c.email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(c.email)) throw new ContactError("Enter a valid email address.")
  const anyAddress = c.street || c.locality || c.region || c.postcode || c.country
  if (anyAddress && !(c.street && c.locality && c.country)) throw new ContactError("For the address, enter the street, the city or town, and the country.")
  if (!c.phone && !c.email && !anyAddress) throw new ContactError("Enter a phone number, an email address or an address.")
  return c
}

/** The card with the owner's details in it. What the owner typed replaces what was found. */
export function withContact(card: Record<string, unknown>, c: Contact | null): Record<string, unknown> {
  if (!c) return card
  const out = { ...card }
  if (c.phone || c.email) {
    const point: Record<string, unknown> = { "@type": "ContactPoint", contactType: "customer service" }
    if (c.phone) point["telephone"] = c.phone
    if (c.email) point["email"] = c.email
    out["contactPoint"] = point
  }
  if (c.street) {
    const a: Record<string, unknown> = { "@type": "PostalAddress", streetAddress: c.street, addressLocality: c.locality, addressCountry: c.country }
    if (c.region) a["addressRegion"] = c.region
    if (c.postcode) a["postalCode"] = c.postcode
    out["address"] = a
  }
  return out
}
