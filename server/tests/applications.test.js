import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DateTime } from 'luxon';
import { resetDatabase, createUser, agentFor, createProgram, closeDb } from './helpers.js';
import { InternshipEnrollment, InternshipApplication, AuditLog, Subscription } from '../src/models/index.js';

const validApplication = { fullName: 'Applicant Person', phone: '+92 300 1234567', education: 'BS CS', skills: 'HTML, CSS', motivation: 'I want to gain practical experience with real projects and feedback.' };

describe('Internship applications', () => {
  let program;
  let admin;
  before(async () => {
    await resetDatabase();
    program = await createProgram();
    admin = await agentFor(await createUser('admin'));
  });
  after(closeDb);

  it('accepts a valid application as Pending, using the account email', async () => {
    const student = await createUser('student', { withSubscription: false });
    const a = await agentFor(student);
    const res = await a.post(`/api/internships/${program.id}/applications`).send({ ...validApplication, email: 'spoof@example.com' });
    assert.equal(res.status, 201);
    assert.equal(res.body.data.status, 'pending');
    assert.equal(res.body.data.email, student.email);
    assert.equal(res.body.data.internalNotes, undefined);
  });

  it('rejects invalid applications', async () => {
    const a = await agentFor(await createUser('student'));
    const res = await a.post(`/api/internships/${program.id}/applications`).send({ fullName: '', motivation: 'too short', portfolioUrl: 'ftp://x' });
    assert.equal(res.status, 422);
    const fields = res.body.error.details.map((d) => d.field);
    assert.ok(fields.includes('fullName') && fields.includes('motivation') && fields.includes('portfolioUrl'));
  });

  it('prevents duplicate active applications', async () => {
    const a = await agentFor(await createUser('student', { withSubscription: false }));
    assert.equal((await a.post(`/api/internships/${program.id}/applications`).send(validApplication)).status, 201);
    const dup = await a.post(`/api/internships/${program.id}/applications`).send(validApplication);
    assert.equal(dup.status, 409);
    assert.equal(dup.body.error.code, 'DUPLICATE_APPLICATION');
  });

  it('keeps applications open for published programs regardless of legacy application dates', async () => {
    const alwaysOpen = await createProgram({ applicationOpenAt: new Date(Date.now() + 86400000), applicationCloseAt: new Date(Date.now() - 1000) });
    const a = await agentFor(await createUser('student', { withSubscription: false }));
    const publicProgram = await a.get(`/api/internships/${alwaysOpen.slug}`);
    assert.equal(publicProgram.body.data.applicationWindow.isOpen, true);
    assert.equal(publicProgram.body.data.applicationWindow.closesAt, null);
    const res = await a.post(`/api/internships/${alwaysOpen.id}/applications`).send(validApplication);
    assert.equal(res.status, 201);
  });

  it('exposes the actual internship length to public program pages', async () => {
    const shortProgram = await createProgram({ startDate: '2026-01-01', endDate: '2026-02-14' });
    const learner = await agentFor(await createUser('student', { withSubscription: false }));
    const response = await learner.get(`/api/internships/${shortProgram.slug}`);

    assert.equal(response.status, 200);
    assert.equal(response.body.data.durationDays, 45);
    assert.equal(response.body.data.durationMonths, 1.5);
    assert.equal(response.body.data.durationLabel, '45 days (about 1.5 months)');
    assert.equal(response.body.data.startDate, null, 'template dates remain hidden from public program pages');
  });

  it('approves an application and creates exactly one enrollment, transactionally', async () => {
    const student = await createUser('student', { withSubscription: false });
    const s = await agentFor(student);
    const app = (await s.post(`/api/internships/${program.id}/applications`).send(validApplication)).body.data;
    const res = await admin.post(`/api/admin/internship-applications/${app.id}/decision`).send({ status: 'approved', internalNotes: 'Strong motivation' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.enrollment.status, 'in_progress', 'the enrollment timeline starts on approval');
    const again = await admin.post(`/api/admin/internship-applications/${app.id}/decision`).send({ status: 'approved' });
    assert.equal(again.status, 400, 'approved is a final state');
    assert.equal(await InternshipEnrollment.count({ where: { userId: student.id, programId: program.id } }), 1);
    assert.ok(await AuditLog.findOne({ where: { action: 'application.approved', entityId: app.id } }));
    const mine = await s.get('/api/student/internship/applications');
    assert.equal(mine.body.data[0].internalNotes, undefined, 'internal notes stay private');
    const dash = await s.get('/api/student/internship');
    assert.equal(dash.body.data.enrollment.program.id, program.id);
  });

  it('rejects an application with feedback and blocks invalid transitions', async () => {
    const s = await agentFor(await createUser('student', { withSubscription: false }));
    const app = (await s.post(`/api/internships/${program.id}/applications`).send(validApplication)).body.data;
    const res = await admin.post(`/api/admin/internship-applications/${app.id}/decision`).send({ status: 'rejected', publicFeedback: 'Please gain basic HTML skills first.' });
    assert.equal(res.status, 200);
    const back = await admin.post(`/api/admin/internship-applications/${app.id}/decision`).send({ status: 'approved' });
    assert.equal(back.status, 400);
    assert.equal(back.body.error.code, 'INVALID_TRANSITION');
    const mine = await s.get('/api/student/internship/applications');
    assert.equal(mine.body.data[0].publicFeedback, 'Please gain basic HTML skills first.');
  });

  it('enforces capacity when approving', async () => {
    const small = await createProgram({ capacity: 1 });
    const apps = [];
    for (let i = 0; i < 2; i += 1) {
      const s = await agentFor(await createUser('student', { withSubscription: false }));
      apps.push((await s.post(`/api/internships/${small.id}/applications`).send(validApplication)).body.data);
    }
    assert.equal((await admin.post(`/api/admin/internship-applications/${apps[0].id}/decision`).send({ status: 'approved' })).status, 200);
    const full = await admin.post(`/api/admin/internship-applications/${apps[1].id}/decision`).send({ status: 'approved' });
    assert.equal(full.status, 409);
    assert.equal(full.body.error.code, 'AT_CAPACITY');
    assert.equal((await admin.post(`/api/admin/internship-applications/${apps[1].id}/decision`).send({ status: 'waitlisted' })).status, 200);
  });

  it('automatically approves and enrolls active Standard and Premium subscribers', async () => {
    for (const plan of ['standard', 'premium']) {
      const student = await createUser('student', { subscriptionPlan: plan });
      const learner = await agentFor(student);
      const response = await learner.post(`/api/internships/${program.id}/applications`).send(validApplication);

      assert.equal(response.status, 201);
      assert.equal(response.body.data.status, 'approved');
      const enrollment = await InternshipEnrollment.findOne({
        where: { userId: student.id, programId: program.id, applicationId: response.body.data.id },
      });
      assert.ok(enrollment, `${plan} subscribers are enrolled without staff review`);
      const expectedStart = DateTime.fromJSDate(enrollment.enrolledAt, { zone: program.timezone }).startOf('day');
      assert.equal(enrollment.startDate, expectedStart.toISODate());
      const durationDays = Math.floor(
        (Date.parse(`${program.endDate}T00:00:00Z`) - Date.parse(`${program.startDate}T00:00:00Z`)) / 86400000
      ) + 1;
      assert.equal(enrollment.endDate, expectedStart.plus({ days: durationDays - 1 }).toISODate());
      const dashboard = await learner.get('/api/student/internship');
      assert.equal(dashboard.body.data.enrollment.program.id, program.id);
    }
  });

  it('enforces program capacity for automatic subscriber enrollment', async () => {
    const small = await createProgram({ capacity: 1 });
    const first = await agentFor(await createUser('student', { subscriptionPlan: 'standard' }));
    const second = await agentFor(await createUser('student', { subscriptionPlan: 'premium' }));

    assert.equal((await first.post(`/api/internships/${small.id}/applications`).send(validApplication)).status, 201);
    const full = await second.post(`/api/internships/${small.id}/applications`).send(validApplication);
    assert.equal(full.status, 409);
    assert.equal(full.body.error.code, 'AT_CAPACITY');
    assert.equal(await InternshipEnrollment.count({ where: { programId: small.id } }), 1);
  });

  it('automatically enrolls an existing applicant after their subscription becomes active', async () => {
    const student = await createUser('student', { withSubscription: false });
    const learner = await agentFor(student);
    const application = await learner.post(`/api/internships/${program.id}/applications`).send(validApplication);
    assert.equal(application.body.data.status, 'pending');

    await Subscription.create({
      userId: student.id,
      plan: 'standard',
      status: 'active',
      feeAmount: 30000,
      startsAt: new Date(Date.now() - 1000),
      endsAt: new Date(Date.now() + 180 * 24 * 60 * 60 * 1000),
    });

    const listed = await learner.get('/api/student/internship/applications');
    assert.equal(listed.status, 200);
    assert.equal(listed.body.data[0].status, 'approved');
    assert.ok(await InternshipEnrollment.findOne({
      where: { userId: student.id, programId: program.id, applicationId: application.body.data.id },
    }));
  });

  it('restricts application access to admins', async () => {
    const student = await agentFor(await createUser('student'));
    const reviewer = await agentFor(await createUser('reviewer'));
    const app = await InternshipApplication.findOne();
    assert.equal((await student.get('/api/admin/internship-applications')).status, 403);
    assert.equal((await reviewer.get(`/api/admin/internship-applications/${app.id}`)).status, 403);
    assert.equal((await student.post(`/api/admin/internship-applications/${app.id}/decision`).send({ status: 'approved' })).status, 403);
  });

  it('only students can apply, and staff cannot self-enroll', async () => {
    const reviewer = await agentFor(await createUser('reviewer'));
    assert.equal((await reviewer.post(`/api/internships/${program.id}/applications`).send(validApplication)).status, 403);
  });
});
