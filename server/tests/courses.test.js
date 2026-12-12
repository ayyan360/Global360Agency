import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import sharp from 'sharp';
import { nextCourseBatchStartDate } from '../src/utils/courseBatches.js';
import { app, resetDatabase, createUser, agentFor, createCourse, closeDb, PNG_BYTES } from './helpers.js';
import { LessonProgress, CourseEnrollment, CourseCertificate, CourseCompletionVoucher } from '../src/models/index.js';

describe('Courses and learning', () => {
  let web;
  let draft;
  before(async () => {
    await resetDatabase();
    web = await createCourse({ title: 'Searchable Web Basics', lessons: 3, preview: 1 });
    await createCourse({ title: 'Python Things', lessons: 2 });
    draft = await createCourse({ title: 'Secret Draft Course', status: 'draft' });
  });
  after(closeDb);

  it('lists only published courses with database-derived lesson counts', async () => {
    const res = await request(app).get('/api/courses');
    assert.equal(res.status, 200);
    assert.equal(res.body.meta.total, 2);
    const item = res.body.data.find((c) => c.id === web.course.id);
    assert.equal(item.lessonCount, 3);
    assert.equal(item.rating, null, 'no invented rating without reviews');
    assert.ok(!res.body.data.some((c) => c.title === 'Secret Draft Course'));
  });

  it('supports search, filtering and sorting', async () => {
    const res = await request(app).get('/api/courses').query({ search: 'searchable', level: 'beginner', sort: 'title' });
    assert.equal(res.body.meta.total, 1);
    assert.equal(res.body.data[0].id, web.course.id);
    const none = await request(app).get('/api/courses').query({ level: 'advanced' });
    assert.equal(none.body.meta.total, 0);
    const bad = await request(app).get('/api/courses').query({ sort: 'drop table' });
    assert.equal(bad.status, 422);
  });

  it('returns course details with curriculum but hides drafts from the public', async () => {
    const res = await request(app).get(`/api/courses/${web.course.slug}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.data.modules[0].lessons.length, 3);
    assert.equal(res.body.data.modules[0].lessons[0].videoUrl, undefined, 'video URLs are not exposed in the outline');
    assert.equal(res.body.data.hasVideoLessons, true);
    assert.equal(res.body.data.nextLiveBatchStartDate, nextCourseBatchStartDate());
    assert.equal((await request(app).get(`/api/courses/${draft.course.slug}`)).status, 404);
  });

  it('previews the next batch schedule publicly without exposing live meeting links', async () => {
    const { course } = await createCourse({ lessons: 1 });
    const batchStartDate = nextCourseBatchStartDate();
    const admin = await agentFor(await createUser('admin'));
    const scheduled = await admin.post(`/api/admin/courses/${course.id}/live-sessions`).send({
      title: 'Live class 1',
      startsAt: new Date(`${batchStartDate}T07:00:00.000Z`).toISOString(),
      batchStartDate,
      durationMinutes: 60,
      meetingUrl: 'https://meet.google.com/private-meeting',
    });
    assert.equal(scheduled.status, 201);

    const detail = await request(app).get(`/api/courses/${course.slug}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.data.nextLiveBatchStartDate, batchStartDate);
    assert.equal(detail.body.data.nextLiveBatchSessions.length, 1);
    assert.equal(detail.body.data.nextLiveBatchSessions[0].title, 'Live class 1');
    assert.equal(detail.body.data.nextLiveBatchSessions[0].durationMinutes, 60);
    assert.equal(detail.body.data.nextLiveBatchSessions[0].meetingUrl, undefined);
  });

  it('assigns the next live batch using the Karachi calendar boundaries', () => {
    assert.equal(nextCourseBatchStartDate(new Date('2026-01-15T18:59:00.000Z')), '2026-01-16');
    assert.equal(nextCourseBatchStartDate(new Date('2026-01-15T19:00:00.000Z')), '2026-02-01');
    assert.equal(nextCourseBatchStartDate(new Date('2026-01-31T18:59:00.000Z')), '2026-02-01');
  });

  it('blocks video enrollment without uploaded lessons but still permits live enrollment', async () => {
    const { course } = await createCourse({ lessons: 1, withVideos: false });
    const student = await createUser('student', { withSubscription: false });
    const learner = await agentFor(student);
    const detail = await request(app).get(`/api/courses/${course.slug}`);
    assert.equal(detail.body.data.hasVideoLessons, false);

    const video = await learner.post(`/api/courses/${course.id}/enroll`).send({ learningMode: 'video' });
    assert.equal(video.status, 409);
    assert.match(video.body.error.message, /no uploaded video lessons/i);
    assert.equal(await CourseEnrollment.count({ where: { userId: student.id, courseId: course.id } }), 0);

    const live = await learner.post(`/api/courses/${course.id}/enroll`).send({ learningMode: 'live' });
    assert.equal(live.status, 201);
    assert.equal(live.body.data.learningMode, 'live');
    assert.equal(live.body.data.batchStartDate, nextCourseBatchStartDate());
  });

  it('resizes uploaded course thumbnails to WebP and serves only the current version', async () => {
    const { course } = await createCourse({ lessons: 1 });
    const admin = await agentFor(await createUser('admin'));
    const original = await sharp({
      create: { width: 1800, height: 1200, channels: 3, background: '#6633cc' },
    }).png().toBuffer();

    const uploaded = await admin
      .post(`/api/admin/courses/${course.id}/thumbnail`)
      .attach('file', original, { filename: 'cover.png', contentType: 'image/png' });
    assert.equal(uploaded.status, 200, JSON.stringify(uploaded.body));
    assert.equal(uploaded.body.data.mimeType, 'image/webp');
    assert.ok(uploaded.body.data.sizeBytes < original.length);

    const imageResponse = await request(app).get(`/api${uploaded.body.data.thumbnailUrl}`).buffer(true).parse((res, callback) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => callback(null, Buffer.concat(chunks)));
    });
    assert.equal(imageResponse.status, 200);
    assert.equal(imageResponse.headers['content-type'], 'image/webp');
    const metadata = await sharp(imageResponse.body).metadata();
    assert.equal(metadata.format, 'webp');
    assert.ok(metadata.width <= 1600 && metadata.height <= 1000);

    const replacement = await admin
      .post(`/api/admin/courses/${course.id}/thumbnail`)
      .attach('file', original, { filename: 'replacement.png', contentType: 'image/png' });
    assert.equal(replacement.status, 200);
    assert.equal((await request(app).get(`/api${uploaded.body.data.thumbnailUrl}`)).status, 404);
  });

  it('enrolls a student once and rejects duplicate enrollment', async () => {
    const student = await createUser('student', { withSubscription: false });
    const a = await agentFor(student);
    const first = await a.post(`/api/courses/${web.course.id}/enroll`).send({ learningMode: 'live' });
    assert.equal(first.status, 201);
    assert.equal(first.body.data.paymentStatus, 'not_required');
    const second = await a.post(`/api/courses/${web.course.id}/enroll`).send({ learningMode: 'live' });
    assert.equal(second.status, 409);
    assert.equal(await CourseEnrollment.count({ where: { userId: student.id, courseId: web.course.id } }), 1);
    assert.equal((await a.post(`/api/courses/${draft.course.id}/enroll`)).status, 404, 'cannot enroll in drafts');
  });

  it('keeps live course access and meeting links locked until admin payment approval, then issues a voucher on completion', async () => {
    const { course, lessons } = await createCourse({ lessons: 1, preview: 0 });
    await course.update({ liveCourseFee: 2500 });
    const learner = await createUser('student');
    const learnerAgent = await agentFor(learner);
    const admin = await agentFor(await createUser('admin'));
    const batchStartDate = nextCourseBatchStartDate();
    const startsAt = new Date(`${batchStartDate}T07:00:00.000Z`).toISOString();
    const invalidFirstClass = await admin.post(`/api/admin/courses/${course.id}/live-sessions`).send({
      title: 'Too late for first class',
      startsAt: new Date(new Date(startsAt).getTime() + 86400000).toISOString(),
      batchStartDate,
      durationMinutes: 60,
      meetingUrl: 'https://meet.google.com/abc-defg-hij',
    });
    assert.equal(invalidFirstClass.status, 400);
    const session = await admin.post(`/api/admin/courses/${course.id}/live-sessions`).send({
      title: 'Tutor session 1',
      startsAt,
      batchStartDate,
      durationMinutes: 60,
      meetingUrl: 'https://meet.google.com/abc-defg-hij',
    });
    assert.equal(session.status, 201);
    const otherBatchSession = await admin.post(`/api/admin/courses/${course.id}/live-sessions`).send({
      title: 'Other cohort session',
      startsAt: '2099-01-16T07:00:00.000Z',
      batchStartDate: '2099-01-16',
      durationMinutes: 60,
      meetingUrl: 'https://meet.google.com/abc-defg-hij',
    });
    assert.equal(otherBatchSession.status, 201);

    const enrolled = await learnerAgent.post(`/api/courses/${course.id}/enroll`).send({ learningMode: 'live' });
    assert.equal(enrolled.status, 201);
    assert.equal(enrolled.body.data.paymentStatus, 'pending');
    assert.equal(enrolled.body.data.batchStartDate, batchStartDate);
    assert.equal((await learnerAgent.get(`/api/lessons/${lessons[0].id}`)).status, 403);
    let item = (await learnerAgent.get('/api/student/courses')).body.data.find((entry) => entry.course.id === course.id);
    assert.equal(item.liveCoursePayment.required, true);
    assert.equal(item.liveSessions.length, 0, 'meeting links stay private until payment approval');

    const receipt = await learnerAgent
      .post(`/api/student/course-enrollments/${enrolled.body.data.enrollmentId}/payment-receipt`)
      .attach('receipt', PNG_BYTES, { filename: 'course-receipt.png', contentType: 'image/png' });
    assert.equal(receipt.status, 201);
    const pending = await admin.get('/api/admin/certificate-payments?paymentPurpose=course_enrollment&status=pending');
    assert.equal(pending.status, 200);
    assert.equal(pending.body.data[0].certificate.title, course.title);
    await CourseEnrollment.update(
      { batchStartDate: '2000-01-16' },
      { where: { id: enrolled.body.data.enrollmentId } }
    );
    assert.equal((await admin.post(`/api/admin/certificate-payments/${receipt.body.data.id}/review`).send({ decision: 'approve' })).status, 200);

    item = (await learnerAgent.get('/api/student/courses')).body.data.find((entry) => entry.course.id === course.id);
    assert.equal(item.paymentStatus, 'approved');
    assert.equal(item.batchStartDate, batchStartDate, 'late payment approval moves the learner to the next upcoming batch');
    assert.equal(item.liveSessions.length, 1, 'learners only see their assigned batch sessions');
    assert.equal(item.liveSessions[0].meetingUrl, 'https://meet.google.com/abc-defg-hij');
    assert.equal((await admin.post(`/api/admin/courses/${course.id}/enrollments/${enrolled.body.data.enrollmentId}/complete`)).status, 200);
    const completed = (await learnerAgent.get('/api/student/courses')).body.data.find((entry) => entry.course.id === course.id);
    assert.equal(completed.status, 'completed');
    assert.match(completed.completionVoucher.code, /^G360-[A-F0-9]{16}$/);
    assert.equal(await CourseCompletionVoucher.count({ where: { courseEnrollmentId: enrolled.body.data.enrollmentId } }), 1);
    const notifications = (await learnerAgent.get('/api/notifications')).body.data;
    const completionNotifications = notifications.filter((notification) => notification.type === 'live_course_completed');
    assert.equal(completionNotifications.length, 1);
    assert.equal(completionNotifications[0].link, '/student/courses');
    assert.ok(completionNotifications[0].message.includes(completed.completionVoucher.code));
  });

  it('enforces lesson access: previews are public, other lessons need enrollment', async () => {
    const [preview, locked] = web.lessons;
    assert.equal((await request(app).get(`/api/lessons/${preview.id}`)).status, 200);
    assert.equal((await request(app).get(`/api/lessons/${locked.id}`)).status, 401);
    const outsider = await agentFor(await createUser('student'));
    assert.equal((await outsider.get(`/api/lessons/${locked.id}`)).status, 403);
    const learner = await createUser('student');
    const a = await agentFor(learner);
    await a.post(`/api/courses/${web.course.id}/enroll`);
    const ok = await a.get(`/api/lessons/${locked.id}`);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.data.navigation.previousLessonId, preview.id);
  });

  it('issues a certificate only after a locked course is fully completed', async () => {
    const learner = await createUser('student');
    const a = await agentFor(learner);
    await a.post(`/api/courses/${web.course.id}/enroll`);
    for (const l of web.lessons) {
      const r1 = await a.post(`/api/lessons/${l.id}/complete`).send({ completed: true });
      assert.equal(r1.status, 200);
      await a.post(`/api/lessons/${l.id}/complete`).send({ completed: true }); // repeat is idempotent
    }
    assert.equal(await LessonProgress.count({ where: { userId: learner.id } }), 3);
    const enrollment = await CourseEnrollment.findOne({ where: { userId: learner.id, courseId: web.course.id } });
    assert.equal(enrollment.status, 'completed');
    assert.equal(await CourseCertificate.count({ where: { enrollmentId: enrollment.id } }), 0, 'unlocked courses do not issue certificates');
    assert.equal((await a.get(`/api/student/courses/${web.course.id}/certificate/download`)).status, 403);

    const admin = await agentFor(await createUser('admin'));
    const locked = await admin.post(`/api/admin/courses/${web.course.id}/lock-curriculum`);
    assert.equal(locked.status, 200);
    assert.equal(locked.body.data.certificatesIssued, 1);
    assert.equal(await CourseCertificate.count({ where: { enrollmentId: enrollment.id } }), 1);
    const cannotUnlock = await admin.post(`/api/admin/courses/${web.course.id}/unlock-curriculum`);
    assert.equal(cannotUnlock.status, 409, 'a course cannot be unlocked after issuing a certificate');
    const download = await a.get(`/api/student/courses/${web.course.id}/certificate/download`).buffer(true).parse((res, cb) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    assert.equal(download.status, 200);
    assert.equal(download.headers['content-type'], 'application/pdf');
    assert.equal(download.body.subarray(0, 4).toString(), '%PDF');
    const outsider = await agentFor(await createUser('student'));
    assert.equal((await outsider.get(`/api/student/courses/${web.course.id}/certificate/download`)).status, 404);
    const dash = await a.get('/api/student/dashboard');
    assert.equal(dash.body.data.stats.completedLessons, 3);
    assert.equal(dash.body.data.stats.overallProgress, 100);
  });

  it('does not issue or allow downloading a certificate for a locked course below 100%', async () => {
    const { course, lessons } = await createCourse({ lessons: 3 });
    const learner = await createUser('student');
    const learnerAgent = await agentFor(learner);
    await learnerAgent.post(`/api/courses/${course.id}/enroll`);
    for (const lesson of lessons.slice(0, 2)) {
      assert.equal((await learnerAgent.post(`/api/lessons/${lesson.id}/complete`).send({ completed: true })).status, 200);
    }

    const enrollment = await CourseEnrollment.findOne({ where: { userId: learner.id, courseId: course.id } });
    await enrollment.update({ status: 'completed', completedAt: new Date() });
    const admin = await agentFor(await createUser('admin'));
    const locked = await admin.post(`/api/admin/courses/${course.id}/lock-curriculum`);
    assert.equal(locked.status, 200);
    assert.equal(locked.body.data.certificatesIssued, 0);
    assert.equal(await CourseCertificate.count({ where: { enrollmentId: enrollment.id } }), 0);
    assert.equal((await learnerAgent.get(`/api/student/courses/${course.id}/certificate/download`)).status, 403);
  });

  it('allows unlocking a course curriculum before any certificate is issued', async () => {
    const { course } = await createCourse({ title: 'Reversible Curriculum', lessons: 1 });
    const admin = await agentFor(await createUser('admin'));
    assert.equal((await admin.post(`/api/admin/courses/${course.id}/lock-curriculum`)).status, 200);
    const unlocked = await admin.post(`/api/admin/courses/${course.id}/unlock-curriculum`);
    assert.equal(unlocked.status, 200);
    assert.equal(unlocked.body.data.course.curriculumLocked, false);
    const module = await admin.post(`/api/admin/courses/${course.id}/modules`).send({ title: 'New module after unlock' });
    assert.equal(module.status, 201);
  });

  it('lets course managers complete an enrollment and issue a certificate', async () => {
    const learner = await createUser('student');
    const learnerAgent = await agentFor(learner);
    await learnerAgent.post(`/api/courses/${web.course.id}/enroll`);
    const admin = await agentFor(await createUser('admin'));

    const completed = await admin.post(`/api/admin/courses/${web.course.id}/enrollments/${(await CourseEnrollment.findOne({ where: { userId: learner.id, courseId: web.course.id } })).id}/complete`);
    assert.equal(completed.status, 200);
    assert.equal(completed.body.data.enrollment.status, 'completed');
    assert.ok(completed.body.data.certificate.certificateNumber);
    assert.equal(await LessonProgress.count({ where: { userId: learner.id, courseId: web.course.id, isCompleted: true } }), 3);

    const cannotReopen = await learnerAgent.post(`/api/lessons/${web.lessons[0].id}/complete`).send({ completed: false });
    assert.equal(cannotReopen.status, 409);

    const download = await learnerAgent.get(`/api/student/courses/${web.course.id}/certificate/download`).buffer(true).parse((res, cb) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    assert.equal(download.status, 200);
    assert.equal(download.body.subarray(0, 4).toString(), '%PDF');
  });

  it('rejects completion tracking for students who are not enrolled', async () => {
    const outsider = await agentFor(await createUser('student'));
    const res = await outsider.post(`/api/lessons/${web.lessons[0].id}/complete`).send({ completed: true });
    assert.equal(res.status, 403);
  });

  it('stores contact messages and only admins can read them', async () => {
    const a = await agentFor();
    const res = await a.post('/api/contact').send({ name: 'Visitor', email: 'visitor@example.com', subject: 'Question', message: 'Hello, I have a question about courses.' });
    assert.equal(res.status, 201);
    const invalid = await a.post('/api/contact').send({ name: 'V', email: 'bad', subject: '', message: 'short' });
    assert.equal(invalid.status, 422);
    const student = await agentFor(await createUser('student'));
    assert.equal((await student.get('/api/admin/messages')).status, 403);
    const admin = await agentFor(await createUser('admin'));
    const list = await admin.get('/api/admin/messages');
    assert.equal(list.status, 200);
    assert.equal(list.body.data[0].subject, 'Question');
  });

  it('lets admins create courses with modules and lessons, and blocks instructors from others\' courses', async () => {
    const admin = await agentFor(await createUser('admin'));
    const created = await admin.post('/api/admin/courses').send({
      title: 'Admin Created Course',
      shortDescription: 'Created through the admin API.',
      description: 'A full description that is longer than twenty characters.',
      category: 'Testing',
      level: 'beginner',
      status: 'published',
    });
    assert.equal(created.status, 201);
    const mod = await admin.post(`/api/admin/courses/${created.body.data.id}/modules`).send({ title: 'Intro' });
    assert.equal(mod.status, 201);
    const lesson = await admin.post(`/api/admin/modules/${mod.body.data.id}/lessons`).send({ title: 'Welcome', videoUrl: 'javascript:alert(1)' });
    assert.equal(lesson.status, 422, 'non-http video URLs are rejected');
    const lesson2 = await admin.post(`/api/admin/modules/${mod.body.data.id}/lessons`).send({ title: 'Welcome', videoUrl: 'https://www.youtube.com/watch?v=abc' });
    assert.equal(lesson2.status, 201);
    // PATCH must not reset omitted fields
    await admin.patch(`/api/admin/courses/${created.body.data.id}`).send({ outcomes: ['One', 'Two'] });
    await admin.patch(`/api/admin/courses/${created.body.data.id}`).send({ title: 'Renamed Admin Course' });
    const detail = await admin.get(`/api/admin/courses/${created.body.data.id}`);
    assert.deepEqual(detail.body.data.outcomes, ['One', 'Two']);

    const instructor = await agentFor(await createUser('instructor'));
    assert.equal((await instructor.patch(`/api/admin/courses/${created.body.data.id}`).send({ title: 'Hijack attempt' })).status, 404);
  });
});
