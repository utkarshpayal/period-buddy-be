import { isValidObjectId } from 'mongoose';
import User from '../models/User.js';
import Entitlement from '../models/Entitlement.js';
import SubscriptionPlan from '../models/SubscriptionPlan.js';
import AuditLog from '../models/AuditLog.js';
import { isStaffRole } from '../config/permissions.js';
import { userRoleEnum } from '../enums/enums.js';
import { HTTP_STATUS } from '../constants/httpStatus.js';
import { sendResponse, sendError } from '../utils/sendResponse.js';
import { recordAudit, AUDIT_ACTIONS } from '../utils/auditLog.js';
import { listSessions, revokeAllSessions } from '../utils/sessions.js';
import { getLiveEntitlements } from '../utils/subscriptionAccess.js';
import { accessStart, PREMIUM_FAMILY } from '../utils/pricing.js';
import { isDeletedAccount } from '../utils/accountStatus.js';
import {
  entitlementState,
  grantWindow,
  parseGrantInput,
  parseReason,
  revokeBlockReason,
} from '../utils/adminUserControls.js';
import logger from '../utils/logger.js';

// The admin panel's per-user controls, next to the existing suspend /
// reactivate (adminController.setUserStatus): what the account is signed in
// on, its plan history, what the team has done to it, sign out everywhere,
// and give or take back Premium. Every change needs a reason and is
// audit-logged against the user, so the account's history shows it.

const HISTORY_LIMIT = 25;

/**
 * Loads the target account, or sends the error and returns null. Staff
 * accounts (and removed staff) are managed from Team & Access, so only a
 * Super Admin acts on them here, as in setUserStatus.
 */
const loadTarget = async (req, res, { forChange = true } = {}) => {
  if (!isValidObjectId(req.params.id)) {
    sendError(res, HTTP_STATUS.BAD_REQUEST, 'Invalid user id');
    return null;
  }
  const user = await User.findById(req.params.id)
    .select('firstName lastName email role deletedAt staffRemovedAt isActive')
    .lean();
  if (!user) {
    sendError(res, HTTP_STATUS.NOT_FOUND, 'User not found');
    return null;
  }
  if (!forChange) return user;
  if ((isStaffRole(user.role) || user.staffRemovedAt) && req.user.role !== userRoleEnum.ADMIN) {
    sendError(res, HTTP_STATUS.FORBIDDEN, 'Staff accounts are managed from Team & Access');
    return null;
  }
  if (isDeletedAccount(user)) {
    sendError(res, HTTP_STATUS.CONFLICT, 'This account was deleted by its owner');
    return null;
  }
  return user;
};

const entitlementView = (e, now) => ({
  id: String(e._id),
  source: e.source,
  plan: e.plan
    ? { id: String(e.plan._id), name: e.plan.name, billingCycle: e.plan.billingCycle }
    : null,
  featureKey: e.featureKey ?? null,
  status: e.status,
  state: entitlementState(e, now),
  startedAt: e.startedAt ?? null,
  expiresAt: e.expiresAt ?? null,
  amount: e.amount,
  currency: e.currency,
  couponCode: e.couponCode ?? null,
  grantedByAdmin: Boolean(e.grantedByAdmin),
  createdAt: e.createdAt,
});

/**
 * GET /api/admin/users/:id/controls — devices signed in, plan history (paid
 * and granted, newest first) and the team's actions on this account (views
 * left out: they're in the Audit log).
 */
export const getUserControls = async (req, res, next) => {
  try {
    const user = await loadTarget(req, res, { forChange: false });
    if (!user) return undefined;
    const now = new Date();

    const [sessions, entitlements, history] = await Promise.all([
      listSessions(user._id),
      Entitlement.find({ user: user._id, status: { $ne: 'pending' } })
        .sort({ createdAt: -1 })
        .limit(HISTORY_LIMIT)
        .populate('plan', 'name billingCycle')
        .lean(),
      AuditLog.find({
        resourceType: 'user',
        resourceId: String(user._id),
        action: { $ne: AUDIT_ACTIONS.USER_VIEWED },
      })
        .sort({ createdAt: -1 })
        .limit(HISTORY_LIMIT)
        .lean(),
    ]);

    const actorIds = [...new Set(history.map((h) => String(h.actorId || '')).filter(Boolean))];
    const actors = actorIds.length
      ? await User.find({ _id: { $in: actorIds } })
          .select('firstName lastName email')
          .lean()
      : [];
    const actorName = new Map(
      actors.map((a) => [
        String(a._id),
        [a.firstName, a.lastName].filter(Boolean).join(' ') || a.email,
      ]),
    );

    return sendResponse(res, HTTP_STATUS.OK, 'User controls fetched', {
      sessions: sessions.map(({ current: _current, ...s }) => s),
      entitlements: entitlements.map((e) => entitlementView(e, now)),
      history: history.map((h) => ({
        id: String(h._id),
        action: h.action,
        actor: h.actorId ? actorName.get(String(h.actorId)) || 'Removed staff member' : 'System',
        reason: h.metadata?.reason ?? null,
        metadata: h.metadata ?? null,
        createdAt: h.createdAt,
      })),
    });
  } catch (error) {
    next(error);
  }
};

/** POST /api/admin/users/:id/sign-out — end every session, with a reason. */
export const signOutEverywhere = async (req, res, next) => {
  try {
    const { reason, error } = parseReason(req.body?.reason);
    if (error) return sendError(res, HTTP_STATUS.BAD_REQUEST, error);
    const user = await loadTarget(req, res);
    if (!user) return undefined;
    if (String(user._id) === String(req.userId)) {
      return sendError(res, HTTP_STATUS.BAD_REQUEST, 'Use Account & Settings to sign yourself out');
    }

    const signedIn = (await listSessions(user._id)).length;
    await revokeAllSessions(user._id, 'admin_sign_out');
    await recordAudit({
      req,
      action: AUDIT_ACTIONS.USER_SIGNED_OUT_EVERYWHERE,
      resourceType: 'user',
      resourceId: user._id,
      metadata: { reason, email: user.email, sessions: signedIn },
    });
    return sendResponse(res, HTTP_STATUS.OK, 'Signed out on every device', { sessions: signedIn });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/admin/users/:id/premium — give Premium for `days` (1–365). It
 * starts when any Premium they already have ends, so it extends rather than
 * overlaps. Free (amount 0) and marked grantedByAdmin.
 */
export const grantPremium = async (req, res, next) => {
  try {
    const { days, reason, error } = parseGrantInput(req.body);
    if (error) return sendError(res, HTTP_STATUS.BAD_REQUEST, error);
    const user = await loadTarget(req, res);
    if (!user) return undefined;

    const plan = await SubscriptionPlan.findOne({ family: PREMIUM_FAMILY, isActive: true })
      .sort({ sortOrder: 1 })
      .lean();
    if (!plan) {
      return sendError(res, HTTP_STATUS.CONFLICT, 'No active Premium plan is set up to grant');
    }

    const now = new Date();
    const live = await getLiveEntitlements(user._id, now);
    const { startedAt, expiresAt } = grantWindow(
      accessStart(live, { family: PREMIUM_FAMILY }, now),
      days,
    );
    const grant = await Entitlement.create({
      user: user._id,
      source: 'plan',
      plan: plan._id,
      status: 'active',
      startedAt,
      expiresAt,
      amount: 0,
      billingCycle: 'one_time',
      grantedByAdmin: true,
    });

    await recordAudit({
      req,
      action: AUDIT_ACTIONS.USER_PREMIUM_GRANTED,
      resourceType: 'user',
      resourceId: user._id,
      metadata: {
        reason,
        days,
        email: user.email,
        entitlementId: String(grant._id),
        startedAt,
        expiresAt,
      },
    });
    logger.info('admin_premium_granted', {
      action: 'admin_premium_granted',
      adminId: req.userId,
      targetUserId: user._id,
      days,
    });

    const populated = await Entitlement.findById(grant._id)
      .populate('plan', 'name billingCycle')
      .lean();
    return sendResponse(res, HTTP_STATUS.CREATED, `Premium given for ${days} days`, {
      entitlement: entitlementView(populated, now),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/admin/users/:id/premium/:entitlementId/revoke — take back a
 * grant the team made. Paid plans are refunded through payments instead.
 */
export const revokePremiumGrant = async (req, res, next) => {
  try {
    const { reason, error } = parseReason(req.body?.reason);
    if (error) return sendError(res, HTTP_STATUS.BAD_REQUEST, error);
    if (!isValidObjectId(req.params.entitlementId)) {
      return sendError(res, HTTP_STATUS.BAD_REQUEST, 'Invalid grant id');
    }
    const user = await loadTarget(req, res);
    if (!user) return undefined;

    const grant = await Entitlement.findOne({
      _id: req.params.entitlementId,
      user: user._id,
    }).lean();
    const blocked = revokeBlockReason(grant);
    if (blocked) {
      return sendError(res, grant ? HTTP_STATUS.CONFLICT : HTTP_STATUS.NOT_FOUND, blocked);
    }
    const updated = await Entitlement.findOneAndUpdate(
      { _id: grant._id, status: 'active' },
      { $set: { status: 'cancelled' } },
      { new: true },
    )
      .populate('plan', 'name billingCycle')
      .lean();
    if (!updated) return sendError(res, HTTP_STATUS.CONFLICT, 'This grant is no longer active');

    await recordAudit({
      req,
      action: AUDIT_ACTIONS.USER_PREMIUM_REVOKED,
      resourceType: 'user',
      resourceId: user._id,
      metadata: { reason, email: user.email, entitlementId: String(grant._id) },
    });
    return sendResponse(res, HTTP_STATUS.OK, 'Premium grant taken back', {
      entitlement: entitlementView(updated, new Date()),
    });
  } catch (error) {
    next(error);
  }
};
