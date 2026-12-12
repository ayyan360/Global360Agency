import { sequelize, CourseCompletionVoucher, CourseEnrollment, Course, InternshipEnrollment, InternshipCertificate, InternshipProgram, CertificatePaymentRequest } from '../models/index.js';
import { badRequest, conflict, forbidden, notFound } from '../utils/errors.js';
import { audit } from './auditService.js';

export async function redeemCourseCompletionVoucher(user, rawCode) {
  const code = String(rawCode || '').trim().toUpperCase();
  if (!/^G360-[A-F0-9]{16}$/.test(code)) throw badRequest('Enter a valid Global 360 Official (Private) Limited course-completion voucher.');

  return sequelize.transaction(async (transaction) => {
    const voucherOwner = await CourseCompletionVoucher.findOne({
      where: { code },
      transaction,
      attributes: ['userId'],
    });
    if (!voucherOwner) throw badRequest('This voucher code is invalid.');
    if (voucherOwner.userId !== user.id) throw forbidden('This voucher belongs to another learner.');

    const enrollment = await InternshipEnrollment.findOne({
      where: { userId: user.id },
      order: [['enrolledAt', 'DESC']],
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!enrollment) throw notFound('No internship enrollment found.');
    const certificate = await InternshipCertificate.findOne({
      where: { enrollmentId: enrollment.id },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!certificate || certificate.status !== 'valid') throw forbidden('A valid internship certificate is required before redeeming a voucher.');
    const program = await InternshipProgram.findByPk(enrollment.programId, {
      attributes: ['certificateFee'],
      transaction,
    });
    if (certificate.feeWaived || Number(program?.certificateFee || 0) <= 0) {
      throw conflict('This certificate does not need a payment. Save your voucher for an internship certificate with a fee.');
    }

    const payment = await CertificatePaymentRequest.findOne({
      where: { internshipCertificateId: certificate.id },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (payment?.status === 'approved') throw conflict('This internship certificate has already been paid for.');
    if (payment?.status === 'pending') throw conflict('Your certificate payment is already being reviewed. Wait for the review before using a voucher.');

    const voucher = await CourseCompletionVoucher.findOne({
      where: { code },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!voucher) throw badRequest('This voucher code is invalid.');
    if (voucher.userId !== user.id) throw forbidden('This voucher belongs to another learner.');
    if (voucher.redeemedAt) throw conflict('This voucher has already been used.');

    const source = await CourseEnrollment.findOne({
      where: { id: voucher.courseEnrollmentId, userId: user.id, status: 'completed', learningMode: 'live', paymentStatus: ['approved', 'not_required'] },
      include: [{ model: Course, as: 'course', attributes: ['id'] }],
      transaction,
    });
    if (!source) throw forbidden('This voucher is not eligible for internship certificate redemption.');

    await voucher.update({ redeemedAt: new Date(), internshipCertificateId: certificate.id }, { transaction });
    await audit({
      actorId: user.id,
      action: 'course_completion_voucher.redeemed',
      entityType: 'CourseCompletionVoucher',
      entityId: voucher.id,
      metadata: { internshipCertificateId: certificate.id, sourceCourseEnrollmentId: source.id },
      transaction,
    });
    return { applied: true, redeemedAt: voucher.redeemedAt, certificateId: certificate.id };
  });
}

export async function voucherRedemptionForCertificate(certificateId, userId) {
  return CourseCompletionVoucher.findOne({
    where: { internshipCertificateId: certificateId, userId },
    attributes: ['id', 'redeemedAt'],
  });
}

export async function availableCourseVouchers(userId) {
  return CourseCompletionVoucher.findAll({
    where: { userId, redeemedAt: null },
    include: [{
      model: CourseEnrollment,
      as: 'courseEnrollment',
      where: { status: 'completed', learningMode: 'live', paymentStatus: ['approved', 'not_required'] },
      attributes: ['id'],
      include: [{ model: Course, as: 'course', attributes: ['title'] }],
    }],
    attributes: ['id', 'code', 'createdAt'],
    order: [['createdAt', 'ASC']],
  });
}
