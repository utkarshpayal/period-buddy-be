// Rules for the admin panel's per-user controls (sign out everywhere, give
// or take back Premium, a reason on every action). Pure, so they're
// unit-tested (utils/__tests__/adminUserControls.test.js); the controller is
// controllers/adminUserControlsController.js.

/** Shortest and longest Premium grant an admin can give, in days. */
export const GRANT_DAYS_MIN = 1;
export const GRANT_DAYS_MAX = 365;
export const REASON_MIN = 5;
export const REASON_MAX = 300;

/**
 * Every account action needs a short reason, kept in the audit log so the
 * next person can see why. Returns the trimmed reason, or an error message.
 */
export const parseReason = (value) => {
  const reason = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  if (reason.length < REASON_MIN) {
    return { error: `Add a reason (at least ${REASON_MIN} characters)` };
  }
  if (reason.length > REASON_MAX) {
    return { error: `Keep the reason under ${REASON_MAX} characters` };
  }
  return { reason };
};

/** `{ days, reason }` for a Premium grant, or `{ error }`. */
export const parseGrantInput = (body = {}) => {
  const days = Number(body.days);
  if (!Number.isInteger(days) || days < GRANT_DAYS_MIN || days > GRANT_DAYS_MAX) {
    return { error: `days must be a whole number from ${GRANT_DAYS_MIN} to ${GRANT_DAYS_MAX}` };
  }
  const { reason, error } = parseReason(body.reason);
  if (error) return { error };
  return { days, reason };
};

/**
 * When a grant of `days` runs: from `start` (the end of any Premium they
 * already have, utils/pricing.js#accessStart, so a grant extends rather than
 * overlaps) to `days` later.
 */
export const grantWindow = (start, days) => {
  const startedAt = new Date(start);
  const expiresAt = new Date(startedAt);
  expiresAt.setDate(expiresAt.getDate() + days);
  return { startedAt, expiresAt };
};

/**
 * Only a grant an admin made can be taken back from here; a paid plan is
 * refunded through the payment provider instead. Returns an error message or
 * null.
 */
export const revokeBlockReason = (entitlement) => {
  if (!entitlement) return 'Grant not found';
  if (!entitlement.grantedByAdmin) return 'Only Premium given by the team can be taken back here';
  if (entitlement.status !== 'active') return 'This grant is no longer active';
  return null;
};

/** 'active' | 'scheduled' | 'ended' for one entitlement, for the admin list. */
export const entitlementState = (e, now = new Date()) => {
  if (e.status !== 'active') return 'ended';
  if (e.startedAt && new Date(e.startedAt) > now) return 'scheduled';
  if (e.expiresAt && new Date(e.expiresAt) <= now) return 'ended';
  return 'active';
};
