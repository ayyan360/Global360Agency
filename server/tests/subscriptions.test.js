import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DateTime } from 'luxon';
import { resetDatabase, createUser, agentFor, createCourse, createProgram, closeDb, PNG_BYTES } from './helpers.js';
import { InternshipEnrollment, Subscription } from '../src/models/index.js';
import { createSubscriptionPurchase, hasInternshipAccess, hasSubscriptionAccess } from '../src/services/subscriptionService.js';

describe('Six-month subscriptions and standalone access', () => {
  before(resetDatabase);
  after(closeDb);

  it('activates only after admin approval, expires subscription access, and preserves purchased course access', async () => {
    const { course, lessons } = await createCourse({ lessons: 1, preview: 0 });
    await course.update({ videoCourseFee: 1800, curriculumLocked: true, certificateFee: 1200 });
    const student = await createUser('student', { withSubscription: false });
    const learner = await agentFor(student);
    const admin = await agentFor(await createUser('admin'));

    const enrollment = await learner.post(`/api/courses/${course.id}/enroll`).send({ learningMode: 'video' });
    assert.equal(enrollment.status, 201);
    assert.equal(enrollment.body.data.paymentStatus, 'pending');
    const plans = await learner.get('/api/student/subscription');
    assert.equal(plans.status, 200);
    assert.equal(plans.body.data.plans.basic.fee, 15000);
    assert.equal(plans.body.data.plans.standard.fee, 30000);
    assert.equal(plans.body.data.plans.premium.fee, 50000);

    const purchase = await learner.post('/api/student/subscriptions').send({ plan: 'basic' });
    assert.equal(purchase.status, 201);
    assert.equal(purchase.body.data.status, 'pending');
    assert.equal(purchase.body.data.feeAmount, 15000);
    assert.equal((await learner.get(`/api/lessons/${lessons[0].id}`)).status, 403, 'a pending subscription does not unlock the paid course');

    const submitted = await learner
      .post(`/api/student/subscriptions/${purchase.body.data.id}/payment-receipt`)
      .attach('receipt', PNG_BYTES, { filename: 'subscription.png', contentType: 'image/png' });
    assert.equal(submitted.status, 201);
    const receipt = await admin.get('/api/admin/certificate-payments?paymentPurpose=subscription&status=pending');
    assert.equal(receipt.status, 200);
    assert.equal(receipt.body.data[0].certificate.title, 'Basic subscription');
    assert.equal((await admin.post(`/api/admin/certificate-payments/${submitted.body.data.id}/review`).send({ decision: 'approve' })).status, 200);

    assert.equal((await learner.get(`/api/courses/${course.slug}`)).body.data.viewer.enrollment.accessActive, true);
    assert.equal((await learner.get(`/api/lessons/${lessons[0].id}`)).status, 200);
    assert.equal((await learner.post(`/api/lessons/${lessons[0].id}/complete`).send({ completed: true })).status, 200);
    const certificate = (await learner.get('/api/student/courses')).body.data.find((entry) => entry.course.id === course.id).certificate;
    assert.equal(certificate.feeWaived, true);
    assert.equal((await learner.get(`/api/student/courses/${course.id}/certificate/download`)).status, 200);

    const subscription = await Subscription.findByPk(purchase.body.data.id);
    await subscription.update({ endsAt: DateTime.utc().minus({ day: 1 }).toJSDate() });
    assert.equal((await learner.get(`/api/lessons/${lessons[0].id}`)).status, 403);
    assert.equal((await learner.get(`/api/student/courses/${course.id}/certificate/download`)).status, 200);

    const standaloneReceipt = await learner
      .post(`/api/student/course-enrollments/${enrollment.body.data.enrollmentId}/payment-receipt`)
      .attach('receipt', PNG_BYTES, { filename: 'course.png', contentType: 'image/png' });
    assert.equal(standaloneReceipt.status, 201);
    assert.equal((await admin.post(`/api/admin/certificate-payments/${standaloneReceipt.body.data.id}/review`).send({ decision: 'approve' })).status, 200);
    assert.equal((await learner.get(`/api/lessons/${lessons[0].id}`)).status, 200);
  });

  it('allows non-subscribers to use free courses and internships', async () => {
    const { course: videoCourse, lessons: videoLessons } = await createCourse({ lessons: 1, preview: 0 });
    await videoCourse.update({ curriculumLocked: true });
    const { course: liveCourse } = await createCourse({ lessons: 1, preview: 0 });
    await liveCourse.update({ curriculumLocked: true });
    const student = await createUser('student', { withSubscription: false });
    const learner = await agentFor(student);
    const admin = await agentFor(await createUser('admin'));

    const videoEnrollment = await learner.post(`/api/courses/${videoCourse.id}/enroll`).send({ learningMode: 'video' });
    assert.equal(videoEnrollment.status, 201);
    assert.equal(videoEnrollment.body.data.paymentStatus, 'not_required');
    assert.equal((await learner.get(`/api/lessons/${videoLessons[0].id}`)).status, 200);
    assert.equal((await learner.post(`/api/lessons/${videoLessons[0].id}/complete`).send({ completed: true })).status, 200);
    assert.equal((await learner.get(`/api/courses/${videoCourse.slug}`)).body.data.viewer.enrollment.accessActive, true);

    const liveEnrollment = await learner.post(`/api/courses/${liveCourse.id}/enroll`).send({ learningMode: 'live' });
    assert.equal(liveEnrollment.status, 201);
    assert.equal(liveEnrollment.body.data.paymentStatus, 'not_required');
    assert.equal((await learner.get('/api/student/courses')).body.data.find((item) => item.course.id === liveCourse.id).accessActive, true);

    const completion = await admin.post(`/api/admin/courses/${liveCourse.id}/enrollments/${liveEnrollment.body.data.enrollmentId}/complete`);
    assert.equal(completion.status, 200);
    assert.match(completion.body.data.completionVoucher.code, /^G360-[A-F0-9]{16}$/);

    const program = await createProgram({ accessFee: 0 });
    const access = await learner.get(`/api/student/internships/${program.id}/access`);
    assert.equal(access.body.data.entitled, true);
    assert.equal(access.body.data.accessSource, 'free');
    assert.equal(access.body.data.payment.required, false);
    const application = await learner.post(`/api/internships/${program.id}/applications`).send({
      fullName: student.name,
      motivation: 'I want to gain practical experience with real projects and feedback.',
    });
    assert.equal(application.status, 201);
  });

  it('lets an active subscription unlock a course enrollment with a pending standalone receipt', async () => {
    const { course, lessons } = await createCourse({ lessons: 1, preview: 0 });
    await course.update({ videoCourseFee: 1800, certificateFee: 1200, curriculumLocked: true });
    const student = await createUser('student', { withSubscription: false });
    const learner = await agentFor(student);
    const admin = await agentFor(await createUser('admin'));

    const enrollment = await learner.post(`/api/courses/${course.id}/enroll`).send({ learningMode: 'video' });
    assert.equal(enrollment.status, 201);
    assert.equal(enrollment.body.data.paymentStatus, 'pending');
    assert.equal((await learner.post(`/api/student/course-enrollments/${enrollment.body.data.enrollmentId}/payment-receipt`)
      .attach('receipt', PNG_BYTES, { filename: 'course.png', contentType: 'image/png' })).status, 201);

    const purchase = await learner.post('/api/student/subscriptions').send({ plan: 'basic' });
    assert.equal(purchase.status, 201);
    const receipt = await learner
      .post(`/api/student/subscriptions/${purchase.body.data.id}/payment-receipt`)
      .attach('receipt', PNG_BYTES, { filename: 'subscription.png', contentType: 'image/png' });
    assert.equal(receipt.status, 201);
    assert.equal((await admin.post(`/api/admin/certificate-payments/${receipt.body.data.id}/review`).send({ decision: 'approve' })).status, 200);

    const detail = await learner.get(`/api/courses/${course.slug}`);
    assert.equal(detail.body.data.viewer.enrollment.accessActive, true);
    const listed = (await learner.get('/api/student/courses')).body.data.find((item) => item.course.id === course.id);
    assert.equal(listed.paymentStatus, 'pending');
    assert.equal(listed.accessActive, true);
    assert.equal(listed.liveCoursePayment, null);
    assert.equal((await learner.get(`/api/lessons/${lessons[0].id}`)).status, 200);
    assert.equal((await learner.post(`/api/lessons/${lessons[0].id}/complete`).send({ completed: true })).status, 200);

    const completed = (await learner.get('/api/student/courses')).body.data.find((item) => item.course.id === course.id);
    assert.equal(completed.certificate.feeWaived, true);
    const unnecessaryPayment = await learner
      .post(`/api/student/certificate-payments/course/${completed.certificate.id}/receipt`)
      .attach('receipt', PNG_BYTES, { filename: 'certificate.png', contentType: 'image/png' });
    assert.equal(unnecessaryPayment.status, 400);
  });

  it('exposes and enforces the correct course access for each active subscription tier', async () => {
    const { course: videoCourse } = await createCourse({ lessons: 1, preview: 0 });
    const { course: liveCourse } = await createCourse({ lessons: 1, preview: 0 });
    await videoCourse.update({ videoCourseFee: 1800 });
    await liveCourse.update({ liveCourseFee: 2600 });

    for (const plan of ['basic', 'standard', 'premium']) {
      const student = await createUser('student', { subscriptionPlan: plan });
      const learner = await agentFor(student);
      const detail = await learner.get(`/api/courses/${liveCourse.slug}`);

      assert.equal(detail.status, 200);
      assert.equal(detail.body.data.viewer.enrollment, null);
      assert.equal(detail.body.data.viewer.videoSubscriptionAccess, true, `${plan} includes video access`);
      assert.equal(detail.body.data.viewer.liveSubscriptionAccess, plan === 'premium', `${plan} live access entitlement`);

      const video = await learner.post(`/api/courses/${videoCourse.id}/enroll`).send({ learningMode: 'video' });
      assert.equal(video.status, 201);
      assert.equal(video.body.data.paymentStatus, 'not_required', `${plan} video enrollment is free`);

      const live = await learner.post(`/api/courses/${liveCourse.id}/enroll`).send({ learningMode: 'live' });
      assert.equal(live.status, 201);
      assert.equal(live.body.data.paymentStatus, plan === 'premium' ? 'not_required' : 'pending',
        `${plan} live enrollment follows its subscription entitlement`);
    }
  });

  it('serializes simultaneous subscription purchases for the same learner', async () => {
    const student = await createUser('student', { withSubscription: false });
    const results = await Promise.allSettled([
      createSubscriptionPurchase(student.id, 'basic'),
      createSubscriptionPurchase(student.id, 'premium'),
    ]);
    assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
    assert.equal(await Subscription.count({ where: { userId: student.id, status: 'pending' } }), 1);
  });

  it('reviews a pending internship pass together with its application', async () => {
    const program = await createProgram({ accessFee: 2200 });
    const basic = await createUser('student', { subscriptionPlan: 'basic' });
    const basicAgent = await agentFor(basic);
    const standard = await createUser('student', { subscriptionPlan: 'standard' });
    const premium = await createUser('student', { subscriptionPlan: 'premium' });
    assert.equal(await hasSubscriptionAccess(basic.id, 'basic'), true);
    assert.equal(await hasSubscriptionAccess(standard.id, 'premium'), false);
    assert.equal(await hasSubscriptionAccess(premium.id, 'premium'), true);
    assert.equal(await hasInternshipAccess(basic.id, program.id), false);
    assert.equal(await hasInternshipAccess(standard.id, program.id), true);
    assert.equal(await hasInternshipAccess(premium.id, program.id), true);

    const access = await basicAgent.get(`/api/student/internships/${program.id}/access`);
    assert.equal(access.status, 200);
    assert.equal(access.body.data.entitled, false);
    assert.equal(access.body.data.payment.required, true);
    assert.equal(access.body.data.payment.amount, 2200);

    const response = await basicAgent.post(`/api/internships/${program.id}/applications`).send({
      fullName: basic.name,
      motivation: 'I want to gain practical experience with real projects and feedback.',
    });
    assert.equal(response.status, 403);

    const admin = await agentFor(await createUser('admin'));
    const receipt = await basicAgent
      .post(`/api/student/internships/${program.id}/access/payment-receipt`)
      .attach('receipt', PNG_BYTES, { filename: 'internship-pass.png', contentType: 'image/png' });
    assert.equal(receipt.status, 201);
    const application = await basicAgent.post(`/api/internships/${program.id}/applications`).send({
      fullName: basic.name,
      motivation: 'I want to gain practical experience with real projects and feedback.',
    });
    assert.equal(application.status, 201);
    assert.equal(application.body.data.status, 'pending');

    const requests = await admin.get('/api/admin/certificate-payments?paymentPurpose=internship_access&status=pending');
    assert.equal(requests.status, 200);
    assert.equal(requests.body.data[0].certificate.title, program.title);
    assert.equal(requests.body.data[0].applicationReviewUrl, `/admin/internship-applications/${application.body.data.id}`);
    assert.equal((await admin.post(`/api/admin/certificate-payments/${receipt.body.data.id}/review`).send({ decision: 'approve' })).status, 409);

    const detail = await admin.get(`/api/admin/internship-applications/${application.body.data.id}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.data.passPayment.status, 'pending');
    assert.equal((await admin.get(`/api${detail.body.data.passPayment.receiptUrl}`)).status, 200);

    const decision = await admin.post(`/api/admin/internship-applications/${application.body.data.id}/decision`).send({ status: 'approved' });
    assert.equal(decision.status, 200);
    assert.equal(decision.body.data.application.status, 'approved');
    assert.ok(decision.body.data.enrollment);
    const approvedPayment = await admin.get('/api/admin/certificate-payments?paymentPurpose=internship_access&status=approved');
    assert.equal(approvedPayment.body.data[0].id, receipt.body.data.id);
    assert.equal((await basicAgent.get(`/api/student/internships/${program.id}/access`)).body.data.entitled, true);
  });

  it('auto-approves an application when its standalone pass was approved earlier', async () => {
    const program = await createProgram({ accessFee: 2200 });
    const student = await createUser('student', { withSubscription: false });
    const learner = await agentFor(student);
    const admin = await agentFor(await createUser('admin'));
    const receipt = await learner
      .post(`/api/student/internships/${program.id}/access/payment-receipt`)
      .attach('receipt', PNG_BYTES, { filename: 'internship-pass.png', contentType: 'image/png' });
    assert.equal(receipt.status, 201);
    assert.equal((await admin.post(`/api/admin/certificate-payments/${receipt.body.data.id}/review`).send({ decision: 'approve' })).status, 200);

    const application = await learner.post(`/api/internships/${program.id}/applications`).send({
      fullName: student.name,
      motivation: 'I want to gain practical experience with real projects and feedback.',
    });
    assert.equal(application.status, 201);
    assert.equal(application.body.data.status, 'approved');
    assert.equal(await InternshipEnrollment.count({ where: { userId: student.id, programId: program.id } }), 1);
  });
});
