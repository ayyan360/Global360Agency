import { fileTypeFromBuffer } from 'file-type';
import {
  sequelize,
  CertificatePaymentRequest,
  CourseCertificate,
  CourseEnrollment,
  CourseCompletionVoucher,
  Course,
  InternshipCertificate,
  InternshipEnrollment,
  InternshipProgram,
  InternshipApplication,
  Subscription,
  User,
} from '../models/index.js';
import { getSetting } from './settingsService.js';
import { audit } from './auditService.js';
import { notify } from './notificationService.js';
import { generateStorageKey, getStorage, requireStorage } from './storage/index.js';
import { toLimitOffset, pageMeta } from '../utils/pagination.js';
import { badRequest, conflict, forbidden, notFound, unprocessable } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import { nextCourseBatchStartDate, todayInCourseBatchTimezone } from '../utils/courseBatches.js';
import { activateSubscription, hasInternshipAccess, SUBSCRIPTION_PLANS } from './subscriptionService.js';

const RECEIPT_LIMIT = 5 * 1024 * 1024;
const RECEIPT_TYPES = {
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

function requestWhere(certificateType, certificateId) {
  return certificateType === 'course' ? { courseCertificateId: certificateId } : { internshipCertificateId: certificateId };
}

export async function courseEnrollmentPaymentSummary(enrollment, userId, fee) {
  const amount = Number(fee || 0);
  const request = amount > 0
    ? await CertificatePaymentRequest.findOne({
        where: { courseEnrollmentId: enrollment.id, userId, paymentPurpose: 'course_enrollment' },
        attributes: ['id', 'status', 'reviewNote', 'createdAt', 'reviewedAt', 'feeAmount'],
      })
    : null;
  return {
    required: amount > 0,
    amount: request && request.status !== 'rejected' ? request.feeAmount : amount,
    currency: 'PKR',
    status: request?.status || null,
    reviewNote: request?.reviewNote || null,
    submittedAt: request?.createdAt || null,
    instructions: amount > 0 ? await getSetting('certificatePayments') : null,
  };
}

export async function certificatePaymentSummary({ certificateType, certificate, userId, fee }) {
  const amount = Number(fee || 0);
  const request = amount > 0
    ? await CertificatePaymentRequest.findOne({
        where: { ...requestWhere(certificateType, certificate.id), userId },
        attributes: ['id', 'status', 'reviewNote', 'createdAt', 'reviewedAt', 'feeAmount'],
      })
    : null;
  return {
    required: amount > 0,
    amount: request && request.status !== 'rejected' ? request.feeAmount : amount,
    currency: 'PKR',
    status: request?.status || null,
    reviewNote: request?.reviewNote || null,
    submittedAt: request?.createdAt || null,
    instructions: amount > 0 ? await getSetting('certificatePayments') : null,
  };
}

export async function assertCertificatePaymentApproved({ certificateType, certificate, userId, fee }) {
  if (Number(fee || 0) <= 0) return;
  const request = await CertificatePaymentRequest.findOne({
    where: { ...requestWhere(certificateType, certificate.id), userId },
    attributes: ['status'],
  });
  if (request?.status === 'approved') return;
  if (request?.status === 'pending') throw forbidden('Your payment receipt is being reviewed. Your certificate will be available after approval.');
  if (request?.status === 'rejected') throw forbidden('Your payment was not approved. Review the feedback and upload a new receipt.');
  throw forbidden('Submit the certificate fee payment receipt before downloading your certificate.');
}

async function ownedCertificate(certificateType, certificateId, userId) {
  if (certificateType === 'course') {
    const certificate = await CourseCertificate.findOne({
      where: { id: certificateId },
      include: [{
        model: CourseEnrollment,
        as: 'enrollment',
        where: { userId },
        include: [{ model: Course, as: 'course', attributes: ['id', 'title', 'certificateFee'] }],
      }],
    });
    if (!certificate) throw notFound('Certificate not found.');
    const fee = certificate.feeWaived || certificate.enrollment.learningMode === 'live'
      ? 0
      : certificate.enrollment.course.certificateFee;
    return { certificate, fee };
  }
  const certificate = await InternshipCertificate.findOne({
    where: { id: certificateId },
    include: [{
      model: InternshipEnrollment,
      as: 'enrollment',
      where: { userId },
      include: [{ model: InternshipProgram, as: 'program', attributes: ['id', 'title', 'certificateFee'] }],
    }],
  });
  if (!certificate || certificate.status !== 'valid') throw notFound('Certificate not found.');
  return { certificate, fee: certificate.feeWaived ? 0 : certificate.enrollment.program.certificateFee };
}

async function validReceipt(file) {
  if (!file || !Buffer.isBuffer(file.buffer)) throw badRequest('Choose a payment receipt image to upload.');
  if (!file.size || file.size > RECEIPT_LIMIT) throw unprocessable('Payment receipt images must be no larger than 5 MB.');
  const detected = await fileTypeFromBuffer(file.buffer);
  if (!detected || !Object.values(RECEIPT_TYPES).includes(detected.mime)) {
    throw unprocessable('Upload a valid JPG, PNG, or WEBP payment receipt image.');
  }
  const ext = Object.keys(RECEIPT_TYPES).find((key) => RECEIPT_TYPES[key] === detected.mime);
  return { ext, mimeType: detected.mime };
}

export async function submitPaymentReceipt(user, certificateType, certificateId, file, paymentPurpose = 'certificate') {
  let certificate;
  let enrollment;
  let subscription;
  let internshipProgram;
  let fee;
  if (paymentPurpose === 'course_enrollment') {
    enrollment = await CourseEnrollment.findOne({
      where: { id: certificateId, userId: user.id },
      include: [{ model: Course, as: 'course', attributes: ['id', 'title'] }],
    });
    if (!enrollment) throw notFound('Course enrollment not found.');
    certificate = { id: enrollment.id, courseTitle: enrollment.course.title };
    fee = enrollment.courseFeeAmount;
  } else if (paymentPurpose === 'subscription') {
    subscription = await Subscription.findOne({ where: { id: certificateId, userId: user.id, status: 'pending' } });
    if (!subscription) throw notFound('Pending subscription not found.');
    certificate = { id: subscription.id, courseTitle: `${SUBSCRIPTION_PLANS[subscription.plan].name} subscription` };
    fee = subscription.feeAmount;
  } else if (paymentPurpose === 'internship_access') {
    internshipProgram = await InternshipProgram.findOne({ where: { id: certificateId, status: 'published' } });
    if (!internshipProgram) throw notFound('Internship program not found.');
    if (await hasInternshipAccess(user.id, internshipProgram.id)) throw conflict('You already have access to this internship.');
    certificate = { id: internshipProgram.id, programTitle: internshipProgram.title };
    fee = internshipProgram.accessFee;
  } else {
    ({ certificate, fee } = await ownedCertificate(certificateType, certificateId, user.id));
  }
  if (Number(fee) <= 0) throw badRequest(paymentPurpose === 'course_enrollment'
    ? 'This course does not require an enrollment payment.'
    : paymentPurpose === 'subscription'
      ? 'This subscription does not require a payment.'
      : paymentPurpose === 'internship_access'
        ? 'This internship does not have a standalone access fee configured.'
        : 'This certificate does not require a payment.');
  const where = paymentPurpose === 'course_enrollment'
    ? { courseEnrollmentId: enrollment.id, userId: user.id, paymentPurpose }
    : paymentPurpose === 'subscription'
      ? { subscriptionId: subscription.id, userId: user.id, paymentPurpose }
      : paymentPurpose === 'internship_access'
        ? { internshipProgramId: internshipProgram.id, userId: user.id, paymentPurpose }
        : { ...requestWhere(certificateType, certificate.id), userId: user.id, paymentPurpose };
  const existing = await CertificatePaymentRequest.findOne({ where });
  if (existing?.status === 'approved') throw conflict('This payment has already been approved.');
  if (existing?.status === 'pending') throw conflict('Your payment receipt is already awaiting review.');

  const { ext, mimeType } = await validReceipt(file);
  const storage = requireStorage();
  const storageKey = generateStorageKey(`certificate-payments/${user.id}`, ext);
  await storage.put(storageKey, file.buffer, mimeType);

  let oldStorageKey = null;
  try {
    const result = await sequelize.transaction(async (transaction) => {
      if (paymentPurpose === 'certificate' && certificateType === 'internship') {
        const lockedCertificate = await InternshipCertificate.findByPk(certificate.id, { transaction, lock: transaction.LOCK.UPDATE });
        if (!lockedCertificate) throw notFound('Certificate not found.');
        const redeemedVoucher = await CourseCompletionVoucher.findOne({
          where: { internshipCertificateId: certificate.id },
          transaction,
          lock: transaction.LOCK.UPDATE,
        });
        if (redeemedVoucher) throw conflict('A course-completion voucher has already covered this certificate.');
      }
      const current = await CertificatePaymentRequest.findOne({ where, transaction, lock: transaction.LOCK.UPDATE });
      if (current?.status === 'approved') throw conflict('This certificate payment has already been approved.');
      if (current?.status === 'pending') throw conflict('Your payment receipt is already awaiting review.');

      let request;
      if (current) {
        oldStorageKey = current.receiptStorageKey;
        request = await current.update({
          receiptStorageKey: storageKey,
          receiptMimeType: mimeType,
          receiptSizeBytes: file.size,
          feeAmount: Number(fee),
          status: 'pending',
          reviewedBy: null,
          reviewedAt: null,
          reviewNote: null,
        }, { transaction });
      } else {
        request = await CertificatePaymentRequest.create({
          ...where,
          userId: user.id,
          certificateType,
          paymentPurpose,
          receiptStorageKey: storageKey,
          receiptMimeType: mimeType,
          receiptSizeBytes: file.size,
          feeAmount: Number(fee),
          status: 'pending',
        }, { transaction });
      }

      const submittedTitle = paymentPurpose === 'subscription'
        ? 'Subscription payment receipt submitted'
        : paymentPurpose === 'internship_access'
          ? 'Internship access payment receipt submitted'
          : 'Payment receipt submitted';
      const studentLink = paymentPurpose === 'course_enrollment'
        ? '/student/courses'
        : paymentPurpose === 'subscription'
          ? '/student/subscription'
          : paymentPurpose === 'internship_access'
            ? '/internship'
            : '/student/certificates';
      const itemTitle = paymentPurpose === 'subscription'
        ? certificate.courseTitle
        : paymentPurpose === 'internship_access'
          ? certificate.programTitle
          : certificateType === 'course' ? certificate.courseTitle : certificate.programTitle;
      const adminLink = `/admin/payments?paymentPurpose=${paymentPurpose}`;
      await notify({
        userId: user.id,
        type: paymentPurpose === 'course_enrollment' ? 'course_payment_submitted' : 'certificate_payment_submitted',
        title: submittedTitle,
        message: paymentPurpose === 'course_enrollment'
          ? 'Our team will review your course payment within 24 hours. Course access will unlock after approval.'
          : paymentPurpose === 'subscription'
            ? 'Our team will review your subscription payment within 24 hours. Your six-month access will begin after approval.'
            : paymentPurpose === 'internship_access'
              ? 'Our team will review your internship access payment within 24 hours. You can apply after approval.'
              : 'Our team will review your certificate payment within 24 hours. Your certificate will be available after approval.',
        resourceType: 'CertificatePaymentRequest',
        resourceId: request.id,
        link: studentLink,
        dedupeKey: `certificate-payment-submitted:${request.id}:${request.updatedAt?.getTime() || Date.now()}`,
      }, { transaction });

      const admins = await User.findAll({
        where: { role: 'admin', accountStatus: 'active' },
        attributes: ['id'],
        transaction,
      });
      for (const admin of admins) {
        await notify({
          userId: admin.id,
          type: paymentPurpose === 'course_enrollment' ? 'course_payment_submitted' : 'certificate_payment_submitted',
          title: paymentPurpose === 'course_enrollment'
            ? 'Course payment receipt received'
            : paymentPurpose === 'subscription'
              ? 'Subscription payment receipt received'
              : paymentPurpose === 'internship_access'
                ? 'Internship access payment receipt received'
                : 'Certificate payment receipt received',
          message: `${user.name} submitted a ${paymentPurpose === 'certificate' ? `${certificateType} certificate` : paymentPurpose.replace(/_/g, ' ')} payment receipt for ${itemTitle}. Review the receipt and payment details.`,
          resourceType: 'CertificatePaymentRequest',
          resourceId: request.id,
          link: adminLink,
          dedupeKey: `certificate-payment-receipt:${request.id}:${request.updatedAt?.getTime() || Date.now()}`,
        }, { transaction });
      }

      return { id: request.id, status: request.status, submittedAt: request.createdAt, reviewNote: request.reviewNote };
    });
    if (oldStorageKey) await storage.remove(oldStorageKey).catch((err) => logger.error({ err }, 'Previous certificate receipt cleanup failed'));
    return result;
  } catch (error) {
    await storage.remove(storageKey).catch((cleanupError) => logger.error({ err: cleanupError }, 'Uncommitted certificate receipt cleanup failed'));
    if (error.name === 'SequelizeUniqueConstraintError') throw conflict('A payment receipt has already been submitted for this certificate.');
    throw error;
  }
}

export async function listPaymentRequests({ status, certificateType, paymentPurpose, page = 1, pageSize = 20 }) {
  const where = {};
  if (status) where.status = status;
  if (certificateType) where.certificateType = certificateType;
  if (paymentPurpose) where.paymentPurpose = paymentPurpose;
  const { rows, count } = await CertificatePaymentRequest.findAndCountAll({
    where,
    include: [
      { model: User, as: 'user', attributes: ['id', 'name', 'email'] },
      {
        model: CourseCertificate,
        as: 'courseCertificate',
        attributes: ['id', 'certificateNumber', 'courseTitle'],
        include: [{ model: CourseEnrollment, as: 'enrollment', attributes: ['id'], include: [{ model: Course, as: 'course', attributes: ['id', 'certificateFee'] }] }],
      },
      {
        model: InternshipCertificate,
        as: 'internshipCertificate',
        attributes: ['id', 'certificateNumber', 'programTitle', 'status'],
        include: [{ model: InternshipEnrollment, as: 'enrollment', attributes: ['id'], include: [{ model: InternshipProgram, as: 'program', attributes: ['id', 'certificateFee'] }] }],
      },
      {
        model: CourseEnrollment,
        as: 'courseEnrollment',
        attributes: ['id', 'learningMode'],
        include: [{ model: Course, as: 'course', attributes: ['id', 'title', 'videoCourseFee', 'liveCourseFee'] }],
      },
      { model: Subscription, as: 'subscription', attributes: ['id', 'plan'] },
      { model: InternshipProgram, as: 'internshipProgram', attributes: ['id', 'title'] },
    ],
    order: [['createdAt', 'DESC']],
    distinct: true,
    ...toLimitOffset({ page, pageSize }),
  });
  const items = await Promise.all(rows.map(async (row) => {
    const linkedApplication = row.paymentPurpose === 'internship_access' && row.status === 'pending'
      ? await InternshipApplication.findOne({
          where: {
            userId: row.userId,
            programId: row.internshipProgramId,
            status: ['pending', 'under_review', 'waitlisted'],
          },
          attributes: ['id'],
        })
      : null;
    return {
      id: row.id,
      certificateType: row.certificateType,
      status: row.status,
      reviewNote: row.reviewNote,
      submittedAt: row.createdAt,
      reviewedAt: row.reviewedAt,
      receiptMimeType: row.receiptMimeType,
      receiptSizeBytes: row.receiptSizeBytes,
      feeAmount: row.feeAmount,
      paymentPurpose: row.paymentPurpose,
      receiptUrl: `/api/admin/certificate-payments/${row.id}/receipt`,
      applicationReviewUrl: linkedApplication ? `/admin/internship-applications/${linkedApplication.id}` : null,
      user: row.user,
      certificate: row.paymentPurpose === 'course_enrollment'
        ? { id: row.courseEnrollment.id, number: null, title: row.courseEnrollment.course.title, fee: row.feeAmount }
        : row.paymentPurpose === 'subscription'
          ? { id: row.subscription.id, number: null, title: `${row.subscription.plan[0].toUpperCase()}${row.subscription.plan.slice(1)} subscription`, fee: row.feeAmount }
          : row.paymentPurpose === 'internship_access'
            ? { id: row.internshipProgram.id, number: null, title: row.internshipProgram.title, fee: row.feeAmount }
            : row.certificateType === 'course'
              ? { id: row.courseCertificate.id, number: row.courseCertificate.certificateNumber, title: row.courseCertificate.courseTitle, fee: row.feeAmount }
              : { id: row.internshipCertificate.id, number: row.internshipCertificate.certificateNumber, title: row.internshipCertificate.programTitle, fee: row.feeAmount },
    };
  }));
  return {
    items,
    meta: pageMeta({ page, pageSize }, count),
  };
}

export async function getPaymentReceiptForAdmin(requestId) {
  const request = await CertificatePaymentRequest.findByPk(requestId);
  if (!request) throw notFound('Payment receipt not found.');
  const storage = getStorage();
  if (!storage) throw notFound('Payment receipt file is unavailable.');
  return {
    stream: await storage.getStream(request.receiptStorageKey),
    mimeType: request.receiptMimeType,
    sizeBytes: request.receiptSizeBytes,
  };
}

export async function reviewPaymentRequest(admin, requestId, { decision, note }, { ip } = {}) {
  return sequelize.transaction(async (transaction) => {
    const request = await CertificatePaymentRequest.findByPk(requestId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!request) throw notFound('Payment request not found.');
    if (request.status !== 'pending') throw conflict('This payment request has already been reviewed.');
    if (request.paymentPurpose === 'internship_access') {
      const application = await InternshipApplication.findOne({
        where: {
          userId: request.userId,
          programId: request.internshipProgramId,
          status: ['pending', 'under_review', 'waitlisted'],
        },
        attributes: ['id'],
        transaction,
      });
      if (application) {
        throw conflict('Review this internship pass receipt from the linked application. Approving the application will approve both.');
      }
    }

    await request.update({
      status: decision === 'approve' ? 'approved' : 'rejected',
      reviewedBy: admin.id,
      reviewedAt: new Date(),
      reviewNote: note?.trim() || null,
    }, { transaction });

    const approved = decision === 'approve';
    let approvedCourseBatchStartDate = null;
    if (request.paymentPurpose === 'course_enrollment' && approved) {
      const enrollment = await CourseEnrollment.findOne({
        where: { id: request.courseEnrollmentId, userId: request.userId },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!enrollment) throw notFound('Course enrollment not found.');
      const update = { paymentStatus: 'approved' };
      if (enrollment.learningMode === 'live') {
        const today = todayInCourseBatchTimezone();
        if (!enrollment.batchStartDate || enrollment.batchStartDate <= today) {
          update.batchStartDate = nextCourseBatchStartDate();
        }
        approvedCourseBatchStartDate = update.batchStartDate || enrollment.batchStartDate;
      }
      await enrollment.update(update, { transaction });
    }
    if (request.paymentPurpose === 'subscription' && approved) {
      await activateSubscription(request.subscriptionId, transaction);
    }
    const paymentLabel = request.paymentPurpose === 'course_enrollment'
      ? 'course'
      : request.paymentPurpose === 'subscription'
        ? 'subscription'
        : request.paymentPurpose === 'internship_access'
          ? 'internship access'
          : 'certificate';
    const studentLink = request.paymentPurpose === 'course_enrollment'
      ? '/student/courses'
      : request.paymentPurpose === 'subscription'
        ? '/student/subscription'
        : request.paymentPurpose === 'internship_access'
          ? '/internship'
          : '/student/certificates';
    await notify({
      userId: request.userId,
      type: request.paymentPurpose === 'course_enrollment'
        ? (approved ? 'course_payment_approved' : 'course_payment_rejected')
        : (approved ? 'certificate_payment_approved' : 'certificate_payment_rejected'),
      title: approved
        ? `${paymentLabel[0].toUpperCase()}${paymentLabel.slice(1)} payment approved`
        : `${paymentLabel[0].toUpperCase()}${paymentLabel.slice(1)} payment needs attention`,
      message: approved
        ? request.paymentPurpose === 'course_enrollment'
          ? approvedCourseBatchStartDate
            ? `Your course payment is approved. Your live batch begins on ${approvedCourseBatchStartDate}; your course schedule is available in My Courses.`
            : 'Your course payment has been approved. Your course access is now available in My Courses.'
          : request.paymentPurpose === 'subscription'
            ? 'Your subscription payment has been approved. Your six-month access period has started.'
            : request.paymentPurpose === 'internship_access'
              ? 'Your internship access payment has been approved. You can now submit your application.'
              : 'Your certificate payment has been approved. Your certificate is now ready to view and download.'
        : `Your payment was not approved. ${note.trim()} Please submit a new receipt after correcting it.`,
      resourceType: 'CertificatePaymentRequest',
      resourceId: request.id,
      link: studentLink,
    }, { transaction });
    await audit({
      actorId: admin.id,
      action: `${request.paymentPurpose === 'certificate' ? 'certificate_payment' : `${request.paymentPurpose}_payment`}.${approved ? 'approved' : 'rejected'}`,
      entityType: 'CertificatePaymentRequest',
      entityId: request.id,
      metadata: {
        certificateType: request.certificateType,
        paymentPurpose: request.paymentPurpose,
        decision,
        ...(approvedCourseBatchStartDate ? { batchStartDate: approvedCourseBatchStartDate } : {}),
      },
      ip,
      transaction,
    });

    return { id: request.id, status: request.status, reviewedAt: request.reviewedAt, reviewNote: request.reviewNote };
  });
}
