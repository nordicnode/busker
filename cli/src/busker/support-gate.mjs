// Support gate: sharing is the user's explicit act, or nothing.
//
// Selective repo-native landing of nordicnode008@gmail.com's
// support module (2026-12-23, reported 12,923 B sha256
// bec79c44..., ok52; exact paste not received HAL-side, so this
// implements the reported intent, not verbatim bytes —
// precedent PR #34/#37/#53). The local support bundle builder
// (support-bundle.mjs, PR #77) is reused, not duplicated; this
// gate covers the step after building: whether a reviewed
// bundle plus a user message may be shared, with whom, and on
// what retention terms.
//
// Rules: building sends nothing and this module has no sender.
// Sharing needs explicit consent for this specific bundle, a
// review attestation, a named non-reserved recipient the user
// approved, a bundle that still validates, and a message that
// survives redaction unchanged (secrets, emails, paths refuse
// the whole request rather than being silently edited). No
// auto-send, no sponsor/advertiser recipient, retention bounded
// with deletion on request, and no response-time or resolution
// guarantee is representable. Support is available on every
// tier; paid priority claims are not. Policy enforcement only,
// not legal clearance; no licence assumed or granted, ship
// NO-GO, support destination remains Mikey's decision.

import { redactString } from "./log-redaction.mjs";
import { validateSupportBundle } from "./support-bundle.mjs";

export const SUPPORT_CATEGORIES = Object.freeze([
  "bug", "account", "billing", "privacy", "accessibility", "other",
]);
export const SUPPORT_RETENTION_DAYS = 90;
export const MAX_SUPPORT_MESSAGE_CHARS = 4000;

const RESERVED_HOST =
  /(^|\.)example(\.|$)|\.(invalid|localhost|test|internal|local)$/i;
const PATH_LIKE =
  /(?:^|[\s"'(=:])\/(?:[A-Za-z0-9._-]+\/)+[A-Za-z0-9._-]*/;
const WINDOWS_PATH = /[A-Za-z]:\\/;

const refuse = (reason) => Object.freeze({
  ok: false, reason, sendAuthorized: false,
});

function snapshot(input, fields) {
  const out = {};
  for (const field of fields) out[field] = input[field];
  return out;
}

/**
 * Assess a support-sharing request. Pure: sends nothing, stores
 * nothing, and never echoes the message or recipient back.
 */
export function assessSupportShare(input) {
  try {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      return refuse("not_an_object");
    }
    const i = snapshot(input, [
      "consent", "reviewed", "autoSend", "category", "message",
      "bundle", "recipient", "recipientApproved", "recipientKind",
      "retentionDays", "deletionOnRequest", "guaranteeClaim",
      "paidPriorityClaim",
    ]);
    if (i.autoSend !== false) return refuse("auto_send_refused");
    if (i.consent !== true) return refuse("consent_missing");
    if (i.reviewed !== true) return refuse("not_reviewed");
    if (!SUPPORT_CATEGORIES.includes(i.category)) {
      return refuse("category_invalid");
    }
    if (i.recipientKind !== "support") {
      return refuse("recipient_kind_refused");
    }
    if (i.recipientApproved !== true) return refuse("recipient_not_approved");
    let recipient;
    try {
      recipient = new URL(i.recipient);
    } catch {
      return refuse("recipient_invalid");
    }
    if (
      recipient.protocol !== "https:" || recipient.username ||
      recipient.password || RESERVED_HOST.test(recipient.hostname) ||
      /^\d+\.\d+\.\d+\.\d+$/.test(recipient.hostname) ||
      recipient.hostname.includes(":")
    ) {
      return refuse("recipient_not_allowed");
    }
    if (!validateSupportBundle(i.bundle).ok) return refuse("bundle_invalid");
    if (
      typeof i.message !== "string" || i.message.length === 0 ||
      i.message.length > MAX_SUPPORT_MESSAGE_CHARS ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(i.message)
    ) {
      return refuse("message_invalid");
    }
    // A message needing redaction is refused whole: the user
    // rewrites it, support never receives a silently edited or
    // secret-bearing original.
    if (
      redactString(i.message) !== i.message ||
      PATH_LIKE.test(i.message) || WINDOWS_PATH.test(i.message)
    ) {
      return refuse("message_contains_sensitive");
    }
    if (
      !Number.isSafeInteger(i.retentionDays) ||
      i.retentionDays <= 0 || i.retentionDays > SUPPORT_RETENTION_DAYS
    ) {
      return refuse("retention_invalid");
    }
    if (i.deletionOnRequest !== true) {
      return refuse("deletion_on_request_missing");
    }
    if (i.guaranteeClaim !== false) return refuse("guarantee_claim_refused");
    if (i.paidPriorityClaim !== false) {
      return refuse("paid_priority_claim_refused");
    }
    return Object.freeze({
      ok: true,
      sendAuthorized: true,
      category: i.category,
      retentionDays: i.retentionDays,
      deletionOnRequest: true,
    });
  } catch {
    return refuse("invalid_input");
  }
}
