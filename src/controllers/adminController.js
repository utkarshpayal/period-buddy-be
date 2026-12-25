import { isStaffRole } from '../config/permissions.js';
import User from '../models/User.js';
import Doctor from '../models/Doctor.js';
import Consultation from '../models/Consultation.js';
import GovernmentBenefit from '../models/GovernmentBenefit.js';
import Blog from '../models/Blog.js';
import Reel from '../models/Reel.js';
import Document from '../models/Document.js';
import CycleLog from '../models/CycleLog.js';
import { sendResponse, sendError } from '../utils/sendResponse.js';
import { HTTP_STATUS } from '../constants/httpStatus.js';
import {
  getPagination,
  buildPagination,
  escapeRegex,
  isValidObjectId,
} from '../utils/apiHelpers.js';
import { recordAudit, AUDIT_ACTIONS } from '../utils/auditLog.js';
import { userRoleEnum } from '../enums/enums.js';
import logger from '../utils/logger.js';
import { accountStateOf, isDeletedAccount } from '../utils/accountStatus.js';
import { suspendAccount } from '../utils/accountLifecycle.js';
import {
  analyticsWindow,
  buildTrend,
  dailyPipeline,
  parseAnalyticsDays,
} from '../utils/analyticsTrends.js';

// Safe, non-sensitive projection for user listings/detail. Sensitive fields
// (password, OTP hashes, invite tokens) are already `select: false` on the
// schema; we additionally omit push tokens and other noise.
const USER_LIST_FIELDS =
  'firstName lastName email phone role isActive isEmailVerified authProvider ' +
  'subscriptionPlan country state language lastLogin createdAt deletedAt profilePicture ' +
  'staffRemovedAt';

const withAccountState = (user) => ({ ...user, accountStatus: accountStateOf(user) });

// Deleted accounts carry `deletedAt` (older ones only the renamed email).
const DELETED_FILTER = { $or: [{ deletedAt: { $ne: null } }, { email: /^deleted_/ }] };
const NOT_DELETED_FILTER = { deletedAt: null, email: { $not: /^deleted_/ } };

/**
 * GET /api/admin/users — Super Admin: paginated, searchable, filterable user
 * directory. Never returns health data — only account metadata.
 * Query: ?search= &role= &status=active|suspended|deleted &page= &limit=
 * Each row carries `accountStatus` ('active' | 'suspended' | 'deleted').
 */
// ?sort= for the Users list; anything else falls back to newest first.
export const USER_SORTS = {
  newest: { createdAt: -1 },
  oldest: { createdAt: 1 },
  last_login: { lastLogin: -1, createdAt: -1 },
  name: { firstName: 1, lastName: 1, createdAt: -1 },
};

export const listUsers = async (req, res, next) => {
  try {
    const { page, limit, skip } = getPagination(req.query, { limit: 20, maxLimit: 100 });
    const filter = {};

    const { search, role, status } = req.query;

    if (search) {
      const rx = new RegExp(escapeRegex(String(search).trim()), 'i');
      filter.$or = [{ firstName: rx }, { lastName: rx }, { email: rx }, { phone: rx }];
    }
    if (role && Object.values(userRoleEnum).includes(role)) {
      filter.role = role;
    }
    // `suspended` means an admin locked the account; `deleted` means the
    // owner deleted it — those used to show up as "suspended" too.
    if (status === 'active') Object.assign(filter, { isActive: true, ...NOT_DELETED_FILTER });
    else if (status === 'suspended')
      Object.assign(filter, { isActive: false, ...NOT_DELETED_FILTER });
    else if (status === 'deleted') {
      filter.$and = [DELETED_FILTER, ...(filter.$or ? [{ $or: filter.$or }] : [])];
      delete filter.$or;
    }

    const [users, total] = await Promise.all([
      User.find(filter)
        .select(USER_LIST_FIELDS)
        .sort(USER_SORTS[req.query.sort] ?? USER_SORTS.newest)
        .skip(skip)
        .limit(limit)
        .lean(),
      User.countDocuments(filter),
    ]);

    return sendResponse(res, HTTP_STATUS.OK, 'Users fetched', {
      users: users.map(withAccountState),
      pagination: buildPagination({ page, limit, total }),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/admin/users/:id — Super Admin: a single user's account profile plus
 * coarse *activity counts* only. Deliberately never returns the contents of
 * cycle logs, documents, or consultations — just how many exist — so admin
 * oversight doesn't become a health-data leak.
 */
export const getUser = async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return sendError(res, HTTP_STATUS.BAD_REQUEST, 'Invalid user id');
    }

    const user = await User.findById(req.params.id).select(USER_LIST_FIELDS).lean();
    if (!user) return sendError(res, HTTP_STATUS.NOT_FOUND, 'User not found');

    const [cycleLogs, documents, consultations] = await Promise.all([
      CycleLog.countDocuments({ userId: user._id }),
      Document.countDocuments({ userId: user._id }),
      Consultation.countDocuments({ userId: user._id }),
    ]);
    // Who looked at whose personal details, for the audit log.
    recordAudit({
      req,
      action: AUDIT_ACTIONS.USER_VIEWED,
      resourceType: 'user',
      resourceId: user._id,
    });

    return sendResponse(res, HTTP_STATUS.OK, 'User fetched', {
      user: withAccountState(user),
      activity: { cycleLogs, documents, consultations },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * PATCH /api/admin/users/:id/status — Super Admin: activate or suspend an
 * account. Suspending flips isActive=false, which the auth middleware already
 * treats as "no access" on the next request. Audit-logged.
 */
export const setUserStatus = async (req, res, next) => {
  try {
    if (!isValidObjectId(req.params.id)) {
      return sendError(res, HTTP_STATUS.BAD_REQUEST, 'Invalid user id');
    }
    const { isActive } = req.body;
    if (typeof isActive !== 'boolean') {
      return sendError(res, HTTP_STATUS.BAD_REQUEST, 'isActive (boolean) is required');
    }

    // Staff accounts are managed from Team & Access (staffController), where
    // the role hierarchy is enforced — never from the app-users screen.
    // Removed staff (demoted to `user` by removeStaff) stay staff-managed too,
    // so a lower-tier admin can't quietly reactivate someone who was offboarded.
    const target = await User.findById(req.params.id)
      .select('role email deletedAt staffRemovedAt')
      .lean();
    if (
      target &&
      (isStaffRole(target.role) || target.staffRemovedAt) &&
      req.user.role !== userRoleEnum.ADMIN
    ) {
      return sendError(res, HTTP_STATUS.FORBIDDEN, 'Staff accounts are managed from Team & Access');
    }

    // The owner deleted it: their content and links are already torn down and
    // the email is released, so it can't come back.
    if (target && isDeletedAccount(target)) {
      return sendError(
        res,
        HTTP_STATUS.CONFLICT,
        'This account was deleted by its owner and cannot be reactivated',
      );
    }

    // An admin can't suspend their own account (would lock themselves out).
    if (String(req.params.id) === String(req.userId) && isActive === false) {
      return sendError(res, HTTP_STATUS.BAD_REQUEST, 'You cannot suspend your own account');
    }

    const user = await User.findByIdAndUpdate(
      req.params.id,
      { isActive },
      { new: true, runValidators: true },
    ).select(USER_LIST_FIELDS);

    if (!user) return sendError(res, HTTP_STATUS.NOT_FOUND, 'User not found');

    if (!isActive) await suspendAccount(user);

    await recordAudit({
      req,
      action: AUDIT_ACTIONS.USER_STATUS_CHANGED,
      resourceType: 'user',
      resourceId: user._id,
      // Optional here so older admin panels keep working; the panel asks for one.
      metadata: {
        isActive,
        email: user.email,
        role: user.role,
        reason:
          typeof req.body.reason === 'string' && req.body.reason.trim()
            ? req.body.reason.trim().slice(0, 300)
            : undefined,
      },
    });

    logger.info('admin_user_status_changed', {
      action: 'admin_user_status_changed',
      adminId: req.userId,
      targetUserId: user._id,
      isActive,
    });

    return sendResponse(res, HTTP_STATUS.OK, isActive ? 'User activated' : 'User suspended', {
      user,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/admin/analytics — Super Admin: platform-wide operational metrics.
 * Aggregate counts only — no personally identifying or health data.
 * ?days=7|30|90 (default 30) sets the window of `trends`: daily sign-ups,
 * bookings and paid consultation revenue, with the total of the window before.
 */
export const getAnalytics = async (req, res, next) => {
  try {
    const now = Date.now();
    const last7 = new Date(now - 7 * 24 * 60 * 60 * 1000);
    const last30 = new Date(now - 30 * 24 * 60 * 60 * 1000);
    const days = parseAnalyticsDays(req.query.days);
    const { previousFrom } = analyticsWindow(days, now);

    const [
      totalUsers,
      activeUsers,
      usersByRole,
      deletedUsers,
      newUsers7,
      newUsers30,
      totalDoctors,
      activeDoctors,
      consultationsByStatus,
      revenueAgg,
      totalSchemes,
      activeSchemes,
      totalBlogs,
      totalReels,
      signupRows,
      bookingRows,
      revenueRows,
    ] = await Promise.all([
      User.countDocuments(NOT_DELETED_FILTER),
      User.countDocuments({ isActive: true, ...NOT_DELETED_FILTER }),
      User.aggregate([
        { $match: NOT_DELETED_FILTER },
        { $group: { _id: '$role', count: { $sum: 1 } } },
      ]),
      User.countDocuments(DELETED_FILTER),
      User.countDocuments({ createdAt: { $gte: last7 } }),
      User.countDocuments({ createdAt: { $gte: last30 } }),
      Doctor.countDocuments({}),
      Doctor.countDocuments({ isAvailable: true }),
      Consultation.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
      Consultation.aggregate([
        { $match: { paymentStatus: 'paid' } },
        { $group: { _id: null, total: { $sum: '$amountPaid' } } },
      ]),
      GovernmentBenefit.countDocuments({}),
      GovernmentBenefit.countDocuments({ isActive: true }),
      Blog.countDocuments({}),
      Reel.countDocuments({}),
      User.aggregate(dailyPipeline({}, previousFrom)),
      Consultation.aggregate(dailyPipeline({}, previousFrom)),
      Consultation.aggregate(dailyPipeline({ paymentStatus: 'paid' }, previousFrom, '$amountPaid')),
    ]);

    const roleMap = usersByRole.reduce((acc, r) => ({ ...acc, [r._id || 'unknown']: r.count }), {});
    const consultationMap = consultationsByStatus.reduce(
      (acc, r) => ({ ...acc, [r._id || 'unknown']: r.count }),
      {},
    );

    return sendResponse(res, HTTP_STATUS.OK, 'Analytics fetched', {
      users: {
        total: totalUsers,
        active: activeUsers,
        suspended: totalUsers - activeUsers,
        deleted: deletedUsers,
        byRole: roleMap,
        newLast7Days: newUsers7,
        newLast30Days: newUsers30,
      },
      doctors: { total: totalDoctors, active: activeDoctors },
      consultations: {
        byStatus: consultationMap,
        revenue: revenueAgg[0]?.total || 0,
      },
      schemes: { total: totalSchemes, active: activeSchemes },
      content: { blogs: totalBlogs, reels: totalReels },
      trends: {
        days,
        signups: buildTrend(signupRows, days, now),
        bookings: buildTrend(bookingRows, days, now),
        revenue: buildTrend(revenueRows, days, now),
      },
      generatedAt: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
};
