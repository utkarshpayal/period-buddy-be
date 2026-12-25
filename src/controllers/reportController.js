import CycleLog from '../models/CycleLog.js';
import Document from '../models/Document.js';
import { syncPrescriptionDocuments } from '../utils/prescriptionDocumentStore.js';
import { sendResponse, sendError } from '../utils/sendResponse.js';
import { HTTP_STATUS } from '../constants/httpStatus.js';
import { createChatCompletion, isAiConfigured, getLanguageLabel } from '../utils/sarvamClient.js';
import { buildDocumentContext, buildCycleContext } from '../utils/reportContext.js';
import logger from '../utils/logger.js';
import { aiAllowed } from '../utils/privacy.js';
import { getSettings, getUsageTier, hasFeatureAccess } from '../utils/subscriptionAccess.js';
import { consumeQuota, releaseQuota } from '../utils/usageQuota.js';
import { limitFor } from '../utils/pricing.js';
import { buildReportCycle } from '../utils/reportStats.js';
import { ageOn } from '../templates/prescriptionTemplate.js';

const MAX_CONTEXT_DOCS = 20;

/** POST /api/reports/health-report — a single aggregated payload (cycle-log
 * stats + uploaded-document breakdown + an AI analysis of both) for the
 * frontend's downloadable PDF report, so it never has to stitch together
 * multiple month-by-month calls itself. */
export const getHealthReport = async (req, res, next) => {
  try {
    // `includeAnalysis: false` skips the AI summary (the free Graphs & Reports
    // and Symptom report screens don't show it). Builds before this flag
    // leave it out, so it defaults to on.
    const { startDate, endDate, language, includeAnalysis = true } = req.body;

    const start = startDate ? new Date(startDate) : null;
    const end = endDate ? new Date(endDate) : null;
    if (!start || Number.isNaN(start.getTime()) || !end || Number.isNaN(end.getTime())) {
      return sendError(res, HTTP_STATUS.BAD_REQUEST, 'A valid startDate and endDate are required');
    }
    end.setHours(23, 59, 59, 999);

    const startKey = String(startDate).slice(0, 10);
    const endKey = String(endDate).slice(0, 10);

    // Doctors' prescriptions are documents too: make sure they're saved first.
    await syncPrescriptionDocuments(req.userId);
    const [documents, logs] = await Promise.all([
      Document.find({ userId: req.userId, documentDate: { $gte: start, $lte: end } })
        .sort({ documentDate: 1 })
        .limit(MAX_CONTEXT_DOCS),
      CycleLog.find({ userId: req.userId, dateKey: { $gte: startKey, $lte: endKey } }).sort({
        dateKey: 1,
      }),
    ]);

    if (!documents.length && !logs.length) {
      return sendError(
        res,
        HTTP_STATUS.NOT_FOUND,
        'No cycle logs or documents found in that date range',
      );
    }

    const cycle = buildReportCycle(logs, {
      age: ageOn(req.user?.dateOfBirth, end),
      startKey,
      endKey,
    });

    // The AI summary is the paid, doctor-ready part: it needs `health_reports`
    // access and counts toward the monthly report allowance. The stats above
    // stay free for everyone.
    let analysis = null;
    let analysisLocked = false;
    let analysisLimit = null;
    let reportQuota = null;
    const wantsAnalysis =
      includeAnalysis !== false &&
      isAiConfigured() &&
      aiAllowed(req.user) &&
      (documents.length || cycle.daysLogged);
    if (wantsAnalysis && !(await hasFeatureAccess(req.userId, 'health_reports'))) {
      analysisLocked = true;
    } else if (wantsAnalysis) {
      const settings = await getSettings();
      const tier = await getUsageTier(req.userId, settings);
      reportQuota = await consumeQuota({
        userId: req.userId,
        quotaKey: 'doctor_report',
        limit: limitFor(settings.fairUse, 'doctor_report', tier),
      });
      if (!reportQuota.allowed) {
        analysisLimit = { limit: reportQuota.limit, resetsAt: reportQuota.resetsAt };
        reportQuota = null;
      }
    }
    if (reportQuota) {
      try {
        const sections = [];
        if (documents.length)
          sections.push(
            `Medical documents (uploads and doctors' prescriptions):\n\n${buildDocumentContext(documents)}`,
          );
        const cycleContext = buildCycleContext(cycle);
        if (cycleContext) sections.push(`Cycle tracker summary:\n\n${cycleContext}`);

        analysis = await createChatCompletion({
          messages: [
            {
              role: 'system',
              content:
                "You are a careful health assistant summarizing a patient's own uploaded medical reports and cycle-tracking data for their personal reference. Write a clear, plain-language analysis: call out abnormal lab values, medication changes, notable symptom patterns, and any follow-up actions. Never invent facts that are not present in the data. End with a short note that this is not medical advice." +
                (language && language !== 'en-IN'
                  ? ` Respond in ${getLanguageLabel(language)}, not English.`
                  : ''),
            },
            {
              role: 'user',
              content: `Analyze the following for the period ${startKey} to ${endKey}:\n\n${sections.join('\n\n---\n\n')}`,
            },
          ],
          maxTokens: 3000,
        });
      } catch (error) {
        logger.error('health_report_ai_error', { userId: req.userId, error: error.message });
        // Analysis is a bonus, not a hard requirement — a flaky AI call
        // shouldn't block the rest of the report.
      }
      // A failed summary doesn't use up the month's report.
      if (!analysis) {
        await releaseQuota({
          userId: req.userId,
          quotaKey: 'doctor_report',
          period: reportQuota.period,
        }).catch(() => {});
      }
    }

    logger.info('health_report_generated', {
      action: 'health_report_generated',
      userId: req.userId,
      documentCount: documents.length,
      logCount: logs.length,
    });

    return sendResponse(res, HTTP_STATUS.OK, 'Health report generated', {
      documentCount: documents.length,
      documents: documents.map((d) => ({
        id: d._id,
        title: d.title,
        docType: d.docType,
        documentDate: d.documentDate,
      })),
      cycle,
      analysis,
      // true: the summary needs `health_reports`; set: this month's reports are used up.
      analysisLocked,
      analysisLimit,
    });
  } catch (error) {
    logger.error('health_report_error', { userId: req.userId, error: error.message });
    next(error);
  }
};
