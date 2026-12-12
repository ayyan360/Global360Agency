import { Op } from 'sequelize';
import {
  sequelize,
  InternshipProgram,
  InternshipApplication,
  InternshipEnrollment,
  CertificatePaymentRequest,
  User,
} from '../../models/index.js';
import { notFound, badRequest, conflict, forbidden } from '../../utils/errors.js';
import { toLimitOffset, pageMeta, likeTerm } from '../../utils/pagination.js';
import { notify } from '../notificationService.js';
import { audit } from '../auditService.js';
import { getPaymentReceiptForAdmin } from '../certificatePaymentService.js';
import { applicationWindow } from './programService.js';
import { enrollmentPeriod, hasProgramStarted } from './scheduleService.js';
import { hasInternshipAccess, hasSubscriptionAccess } from '../subscriptionService.js';

export const APPLICATION_TRANSITIONS = {
  pending: ['under_review', 'approved', 'rejected', 'waitlisted'],
  under_review: ['approved', 'rejected', 'waitlisted'],
  waitlisted: ['under_review', 'approved', 'rejected'],
  approved: [],
  rejected: [],
  withdrawn: [],
};
const ACTIVE_APPLICATION = ['pending', 'under_review', 'approved', 'waitlisted'];
const ACTIVE_ENROLLMENT = ['approved', 'in_progress', 'completed_qualified', 'completed_not_qualified'];

/**
 * Applications are always tied to the authenticated account. The contact email is the
 * account's email (never taken from the form), so applicants cannot apply on someone else's behalf.
 */
export async function submitApplication(user, programId, data) {
  if (user.role !== 'student') throw forbidden('Only student accounts can apply for internships.');
  const program = await InternshipProgram.findByPk(programId);
  if (!program || program.status !== 'published') throw notFound('Internship program not found.');
  const window = applicationWindow(program);
  if (!window.isOpen) {
    throw badRequest(window.state === 'not_yet_open' ? 'Applications for this program are not open yet.' : 'Applications for this program are closed.', { code: 'APPLICATIONS_CLOSED' });
  }
  const enrollment = await InternshipEnrollment.findOne({ where: { userId: user.id, programId } });
  if (enrollment) throw conflict('You are already enrolled in this internship.', { code: 'ALREADY_ENROLLED' });
  const active = await InternshipApplication.findOne({ where: { userId: user.id, programId, status: ACTIVE_APPLICATION } });
  if (active) throw conflict('You already have an active application for this program.', { code: 'DUPLICATE_APPLICATION' });

  try {
    return await sequelize.transaction(async (transaction) => {
      const lockedProgram = await InternshipProgram.findByPk(programId, {
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!lockedProgram || lockedProgram.status !== 'published') throw notFound('Internship program not found.');
      const lockedWindow = applicationWindow(lockedProgram);
      if (!lockedWindow.isOpen) {
        throw badRequest(lockedWindow.state === 'not_yet_open' ? 'Applications for this program are not open yet.' : 'Applications for this program are closed.', { code: 'APPLICATIONS_CLOSED' });
      }

      const passPayment = await CertificatePaymentRequest.findOne({
        where: { userId: user.id, internshipProgramId: programId, paymentPurpose: 'internship_access' },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      const accessAvailable = await hasInternshipAccess(user.id, programId, { transaction });
      if (!accessAvailable && passPayment?.status !== 'pending') {
        throw forbidden('Use Standard/Premium access, an approved standalone pass, or choose a program with no access fee.');
      }
      const subscriptionAccess = await hasSubscriptionAccess(user.id, 'standard', { transaction });
      const autoApproved = subscriptionAccess || passPayment?.status === 'approved';
      const autoApprovalReason = subscriptionAccess
        ? 'active_standard_or_premium_subscription'
        : 'approved_standalone_internship_pass';
      const now = new Date();
      const application = await InternshipApplication.create(
        {
          userId: user.id,
          programId,
          fullName: data.fullName,
          email: user.email,
          phone: data.phone || null,
          education: data.education || null,
          experience: data.experience || null,
          skills: data.skills || null,
          motivation: data.motivation,
          portfolioUrl: data.portfolioUrl || null,
          status: autoApproved ? 'approved' : 'pending',
          ...(autoApproved ? { reviewedAt: now } : {}),
        },
        { transaction }
      );

      if (autoApproved) {
        if (lockedProgram.capacity) {
          const taken = await InternshipEnrollment.count({
            where: { programId: lockedProgram.id, status: ACTIVE_ENROLLMENT },
            transaction,
          });
          if (taken >= lockedProgram.capacity) {
            throw conflict('The program is at capacity.', { code: 'AT_CAPACITY' });
          }
        }
        const period = enrollmentPeriod(lockedProgram, now);
        const enrollmentProgram = { ...lockedProgram.get({ plain: true }), ...period };
        const enrollment = await InternshipEnrollment.create(
          {
            userId: user.id,
            programId: lockedProgram.id,
            applicationId: application.id,
            ...period,
            status: hasProgramStarted(enrollmentProgram, now) ? 'in_progress' : 'approved',
            enrolledAt: now,
          },
          { transaction }
        );
        await audit({
          action: 'application.auto_approved',
          entityType: 'InternshipApplication',
          entityId: application.id,
          metadata: { programId: lockedProgram.id, enrollmentId: enrollment.id, reason: autoApprovalReason },
          transaction,
        });
        await notify(
          {
            userId: user.id,
            type: 'application_approved',
            title: 'Internship application approved',
            message: subscriptionAccess
              ? `Your active Standard/Premium subscription includes ${lockedProgram.title}. You are enrolled and can open your internship dashboard.`
              : `Your approved internship pass covers ${lockedProgram.title}. You are enrolled and can open your internship dashboard.`,
            resourceType: 'InternshipApplication',
            resourceId: application.id,
            link: '/student/internship',
            dedupeKey: `application-approved:${application.id}`,
          },
          { transaction }
        );
        await notify(
          {
            userId: user.id,
            type: 'enrollment_activated',
            title: 'Internship enrollment activated',
            message: `Your internship dashboard for ${lockedProgram.title} is now available. Your schedule runs from ${period.startDate} through ${period.endDate}.`,
            resourceType: 'InternshipEnrollment',
            resourceId: enrollment.id,
            link: '/student/internship',
            dedupeKey: `enrollment-activated:${enrollment.id}`,
          },
          { transaction }
        );
      } else {
        await notify(
          {
            userId: user.id,
            type: 'application_received',
            title: 'Application received',
            message: passPayment?.status === 'pending'
              ? `We received your application and internship pass receipt for ${lockedProgram.title}. An admin will review both together.`
              : `We received your application for ${lockedProgram.title}. We'll notify you when it has been reviewed.`,
            resourceType: 'InternshipApplication',
            resourceId: application.id,
            link: '/student/internship',
            dedupeKey: `application-received:${application.id}`,
          },
          { transaction }
        );
        const admins = await User.findAll({ where: { role: 'admin', accountStatus: 'active' }, attributes: ['id'], transaction });
        for (const a of admins) {
          await notify(
            {
              userId: a.id,
              type: 'application_submitted',
              title: 'New internship application',
              message: passPayment?.status === 'pending'
                ? `${data.fullName} applied for ${lockedProgram.title} with a pending internship pass receipt. Review both in the application.`
                : `${data.fullName} applied for ${lockedProgram.title}.`,
              resourceType: 'InternshipApplication',
              resourceId: application.id,
              link: `/admin/internship-applications/${application.id}`,
              dedupeKey: `application-submitted:${application.id}`,
            },
            { transaction }
          );
        }
      }
      return application;
    });
  } catch (err) {
    if (err.name === 'SequelizeUniqueConstraintError') throw conflict('You already have an active application for this program.', { code: 'DUPLICATE_APPLICATION' });
    throw err;
  }
}

export async function listMyApplications(user) {
  const rows = await InternshipApplication.findAll({
    where: { userId: user.id },
    include: [{ model: InternshipProgram, as: 'program', attributes: ['id', 'title', 'slug', 'track', 'startDate', 'endDate'] }],
    order: [['createdAt', 'DESC']],
  });
  return rows.map((a) => ({ ...a.toApplicantJSON(), program: a.program }));
}

export async function autoApproveSubscriberApplications(user) {
  if (user.role !== 'student' || !(await hasSubscriptionAccess(user.id, 'standard'))) return;
  const applications = await InternshipApplication.findAll({
    where: { userId: user.id, status: ['pending', 'under_review', 'waitlisted'] },
    attributes: ['id', 'programId'],
    order: [['createdAt', 'ASC']],
  });
  for (const application of applications) {
    const program = await InternshipProgram.findByPk(application.programId, { attributes: ['status'] });
    if (!program || program.status !== 'published') continue;
    try {
      await decideApplication(null, application.id, { status: 'approved' }, { autoApproved: true });
    } catch (error) {
      if (error.code === 'AT_CAPACITY' || error.code === 'INVALID_TRANSITION') continue;
      throw error;
    }
  }
}

export async function withdrawApplication(user, applicationId) {
  const app = await InternshipApplication.findOne({ where: { id: applicationId, userId: user.id } });
  if (!app) throw notFound('Application not found.');
  if (!['pending', 'under_review', 'waitlisted'].includes(app.status)) throw badRequest('This application can no longer be withdrawn.');
  await app.update({ status: 'withdrawn' });
  return app.toApplicantJSON();
}

// ---------------- Admin ----------------

export async function adminListApplications({ programId, status, search, page = 1, pageSize = 20 }) {
  const where = {};
  if (programId) where.programId = programId;
  if (status) where.status = status;
  if (search) where[Op.or] = [{ fullName: { [Op.iLike]: likeTerm(search) } }, { email: { [Op.iLike]: likeTerm(search) } }];
  const { rows, count } = await InternshipApplication.findAndCountAll({
    where,
    include: [{ model: InternshipProgram, as: 'program', attributes: ['id', 'title', 'track'] }],
    order: [['createdAt', 'DESC']],
    ...toLimitOffset({ page, pageSize }),
  });
  return { items: rows, meta: pageMeta({ page, pageSize }, count) };
}

export async function adminGetApplication(id) {
  const app = await InternshipApplication.findByPk(id, {
    include: [
      { model: InternshipProgram, as: 'program' },
      { model: User, as: 'applicant', attributes: ['id', 'name', 'email', 'createdAt'] },
      { model: User, as: 'reviewer', attributes: ['id', 'name'] },
    ],
  });
  if (!app) throw notFound('Application not found.');
  const enrollment = await InternshipEnrollment.findOne({ where: { applicationId: id } });
  const passPayment = await CertificatePaymentRequest.findOne({
    where: { userId: app.userId, internshipProgramId: app.programId, paymentPurpose: 'internship_access' },
    attributes: ['id', 'status', 'feeAmount', 'reviewNote', 'receiptMimeType', 'receiptSizeBytes', 'createdAt', 'reviewedAt'],
  });
  return {
    ...app.get({ plain: true }),
    enrollment,
    passPayment: passPayment ? {
      id: passPayment.id,
      status: passPayment.status,
      amount: passPayment.feeAmount,
      reviewNote: passPayment.reviewNote,
      receiptMimeType: passPayment.receiptMimeType,
      receiptSizeBytes: passPayment.receiptSizeBytes,
      submittedAt: passPayment.createdAt,
      reviewedAt: passPayment.reviewedAt,
      receiptUrl: `/admin/internship-applications/${id}/pass-receipt`,
    } : null,
  };
}

export async function getApplicationPassReceipt(id) {
  const app = await InternshipApplication.findByPk(id, { attributes: ['id', 'userId', 'programId'] });
  if (!app) throw notFound('Application not found.');
  const payment = await CertificatePaymentRequest.findOne({
    where: { userId: app.userId, internshipProgramId: app.programId, paymentPurpose: 'internship_access' },
    attributes: ['id'],
  });
  if (!payment) throw notFound('Internship pass receipt not found.');
  return getPaymentReceiptForAdmin(payment.id);
}

/**
 * Validated status transition. Approval creates the internship enrollment in the same
 * transaction, locking the program row so capacity can't be exceeded by concurrent approvals.
 */
export async function decideApplication(admin, id, { status, publicFeedback, internalNotes }, { ip, autoApproved = false } = {}) {
  const result = await sequelize.transaction(async (transaction) => {
    const app = await InternshipApplication.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!app) throw notFound('Application not found.');
    const allowed = APPLICATION_TRANSITIONS[app.status] || [];
    if (!allowed.includes(status)) {
      throw badRequest(`An application cannot move from "${app.status.replace(/_/g, ' ')}" to "${status.replace(/_/g, ' ')}".`, { code: 'INVALID_TRANSITION' });
    }
    const program = await InternshipProgram.findByPk(app.programId, { transaction, lock: transaction.LOCK.UPDATE });
    let enrollment = null;
    let passApprovedWithApplication = false;

    if (status === 'approved') {
      if (program.status === 'archived') throw badRequest('This program is archived.');
      if (autoApproved && !(await hasSubscriptionAccess(app.userId, 'standard', { transaction }))) {
        throw forbidden('An active Standard or Premium subscription is required for automatic approval.');
      }
      const hasAccess = await hasInternshipAccess(app.userId, app.programId, { transaction });
      const passPayment = await CertificatePaymentRequest.findOne({
        where: {
          userId: app.userId,
          internshipProgramId: app.programId,
          paymentPurpose: 'internship_access',
          status: 'pending',
        },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!hasAccess && (!passPayment || autoApproved)) {
        throw forbidden('An approved internship pass, Standard/Premium access, or a program with no access fee is required to approve this application.');
      }
      if (passPayment && !autoApproved) {
        await passPayment.update({ status: 'approved', reviewedBy: admin.id, reviewedAt: new Date(), reviewNote: null }, { transaction });
        passApprovedWithApplication = true;
        await audit({
          actorId: admin.id,
          action: 'internship_access_payment.approved_with_application',
          entityType: 'CertificatePaymentRequest',
          entityId: passPayment.id,
          metadata: { programId: app.programId, applicationId: app.id },
          ip,
          transaction,
        });
      }
      const existing = await InternshipEnrollment.findOne({ where: { userId: app.userId, programId: app.programId }, transaction });
      if (existing) throw conflict('This applicant is already enrolled in the program.', { code: 'ALREADY_ENROLLED' });
      if (program.capacity) {
        const taken = await InternshipEnrollment.count({ where: { programId: program.id, status: ACTIVE_ENROLLMENT }, transaction });
        if (taken >= program.capacity) throw conflict('The program is at capacity. Waitlist the applicant instead.', { code: 'AT_CAPACITY' });
      }
      const enrolledAt = new Date();
      const period = enrollmentPeriod(program, enrolledAt);
      const enrollmentProgram = { ...program.get({ plain: true }), ...period };
      enrollment = await InternshipEnrollment.create(
        {
          userId: app.userId,
          programId: app.programId,
          applicationId: app.id,
          ...period,
          status: hasProgramStarted(enrollmentProgram, enrolledAt) ? 'in_progress' : 'approved',
          enrolledAt,
        },
        { transaction }
      );
    }

    const previous = app.status;
    await app.update(
      {
        status,
        publicFeedback: publicFeedback ?? app.publicFeedback,
        internalNotes: internalNotes ?? app.internalNotes,
        reviewedBy: autoApproved ? null : admin.id,
        reviewedAt: new Date(),
      },
      { transaction }
    );

    await audit({
      actorId: autoApproved ? null : admin.id,
      action: autoApproved ? 'application.auto_approved' : `application.${status}`,
      entityType: 'InternshipApplication',
      entityId: app.id,
      metadata: {
        from: previous,
        to: status,
        programId: app.programId,
        enrollmentId: enrollment?.id,
        ...(autoApproved ? { reason: 'active_standard_or_premium_subscription' } : {}),
      },
      ip,
      transaction,
    });

    const messages = {
      approved: [
        'application_approved',
        autoApproved ? 'Automatically enrolled' : passApprovedWithApplication ? 'Application and pass approved' : 'Application approved',
        autoApproved
          ? `Your active Standard/Premium subscription includes ${program.title}. You are enrolled and can open your internship dashboard.`
          : passApprovedWithApplication
            ? `Your application and internship pass payment for ${program.title} have been approved. You are enrolled and can open your internship dashboard.`
            : `Congratulations! You've been accepted into ${program.title}.`,
      ],
      rejected: ['application_rejected', 'Application update', `Your application for ${program.title} was not successful this time.`],
      waitlisted: ['application_waitlisted', 'Application waitlisted', `Your application for ${program.title} has been placed on the waitlist.`],
      under_review: ['application_under_review', 'Application under review', `Your application for ${program.title} is being reviewed.`],
    };
    const [type, title, message] = messages[status];
    await notify(
      { userId: app.userId, type, title, message, resourceType: 'InternshipApplication', resourceId: app.id, link: '/student/internship', dedupeKey: `application-${status}:${app.id}` },
      { transaction }
    );
    if (enrollment) {
      await notify(
        {
          userId: app.userId,
          type: 'enrollment_activated',
          title: 'Internship enrollment activated',
          message: `Your internship dashboard for ${program.title} is now available. Your schedule runs from ${enrollment.startDate} through ${enrollment.endDate}.`,
          resourceType: 'InternshipEnrollment',
          resourceId: enrollment.id,
          link: '/student/internship',
          dedupeKey: `enrollment-activated:${enrollment.id}`,
        },
        { transaction }
      );
    }
    return { application: app, enrollment };
  });
  return result;
}
