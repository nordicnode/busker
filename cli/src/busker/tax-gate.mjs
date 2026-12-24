// Tax gate for any future paid sale (Plus / sponsorship):
// no sale without a recorded tax determination, and this gate
// never authorises one.
//
// Selective repo-native landing of nordicnode008@gmail.com's tax
// module (2026-12-23, reported 11,605 B, ok48; exact paste not
// received HAL-side, so this implements the reported intent, not
// verbatim bytes — precedent PR #34/#37/#53).
//
// Contract: jurisdiction and treatment must be explicit
// (vat/gst/sales_tax/reverse_charge/exempt), reverse charge
// requires a well-formed VAT id plus evidence on file, exempt
// requires a recorded basis, prices must state whether tax is
// included, amounts are integer minor units with exact BigInt
// tax arithmetic (rate in basis points, half-up), and the
// result is only ever ready-for-review: saleAuthorized is always
// false until Mikey's entity/tax setup exists. Credits and pool
// money are never a tax payment route. Policy enforcement only,
// not tax advice or legal clearance; ship stays NO-GO.

export const TAX_TREATMENTS = Object.freeze([
  "vat", "gst", "sales_tax", "reverse_charge", "exempt",
]);
export const MAX_TAX_RATE_BPS = 4000; // 40% ceiling sanity bound

const refuse = (reason) =>
  Object.freeze({ ok: false, reason, saleAuthorized: false });
const JURISDICTION = /^[A-Z]{2}(-[A-Z0-9]{1,3})?$/;
const VAT_ID = /^[A-Z]{2}[A-Z0-9]{2,12}$/;

/**
 * Exact tax on an integer minor-unit amount at a basis-point
 * rate, rounded half-up. Returns null on junk.
 */
export function taxOnMinor(amountMinor, rateBps) {
  if (!Number.isSafeInteger(amountMinor) || amountMinor < 0) return null;
  if (!Number.isSafeInteger(rateBps) || rateBps < 0 || rateBps > MAX_TAX_RATE_BPS)
    return null;
  const tax = (BigInt(amountMinor) * BigInt(rateBps) + 5000n) / 10000n;
  return Number(tax);
}

/**
 * Assess whether a sale's tax treatment is determined well
 * enough to record. Never authorises the sale itself.
 */
export function assessTaxDetermination(input) {
  try {
    if (!input || typeof input !== "object" || Array.isArray(input))
      return refuse("not_an_object");
    const i = {
      jurisdiction: input.jurisdiction,
      treatment: input.treatment,
      rateBps: input.rateBps,
      amountMinor: input.amountMinor,
      taxIncludedInPrice: input.taxIncludedInPrice,
      vatId: input.vatId,
      vatEvidenceOnFile: input.vatEvidenceOnFile,
      exemptBasis: input.exemptBasis,
      determinationRecorded: input.determinationRecorded,
    };
    if (typeof i.jurisdiction !== "string" || !JURISDICTION.test(i.jurisdiction))
      return refuse("jurisdiction_unknown");
    if (!TAX_TREATMENTS.includes(i.treatment))
      return refuse("treatment_unknown");
    if (i.determinationRecorded !== true)
      return refuse("determination_not_recorded");
    if (typeof i.taxIncludedInPrice !== "boolean")
      return refuse("price_tax_basis_unstated");
    if (!Number.isSafeInteger(i.amountMinor) || i.amountMinor <= 0)
      return refuse("amount_invalid");
    if (i.treatment === "reverse_charge") {
      if (typeof i.vatId !== "string" || !VAT_ID.test(i.vatId))
        return refuse("vat_id_invalid");
      if (i.vatEvidenceOnFile !== true) return refuse("vat_evidence_missing");
    }
    if (i.treatment === "exempt") {
      if (typeof i.exemptBasis !== "string" || i.exemptBasis.trim().length < 8)
        return refuse("exempt_basis_missing");
    }
    let taxMinor = 0;
    if (i.treatment !== "reverse_charge" && i.treatment !== "exempt") {
      taxMinor = taxOnMinor(i.amountMinor, i.rateBps);
      if (taxMinor === null) return refuse("rate_invalid");
    }
    return Object.freeze({
      ok: true,
      jurisdiction: i.jurisdiction,
      treatment: i.treatment,
      amountMinor: i.amountMinor,
      taxMinor,
      totalMinor: i.taxIncludedInPrice ? i.amountMinor : i.amountMinor + taxMinor,
      saleAuthorized: false,
      requiresReview: true,
    });
  } catch {
    return refuse("unreadable_input");
  }
}
