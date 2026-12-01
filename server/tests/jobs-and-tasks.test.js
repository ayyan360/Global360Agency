import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { resetDatabase, createUser, agentFor, createProgram, createTask, enroll, addAssessed, closeDb, PDF_BYTES, isoDay } from './helpers.js';
import { Notification, InternshipTask, InternshipTaskAttachment, AuditLog, InternshipCertificate } from '../src/models/index.js';
import { runAllJobs } from '../src/jobs/index.js';

describe('Admin task scheduling API and background jobs', () => {
  let admin;
  let program;
  before(async () => {
    await resetDatabase();
    admin = await agentFor(await createUser('admin'));
    // Mon 2 Nov 2026 – Fri 22 Jan 2027
    program = await createProgram({ startDate: '2026-11-02', endDate: '2027-01-22', timezone: 'Asia/Karachi' });
  });
  after(closeDb);

  it('creates tasks on working days and rejects weekends and holidays unless an exception is allowed', async () => {
    const body = { title: 'Weekday task', description: 'Description text here', instructions: 'Instructions text here', status: 'published' };
    const ok = await admin.post(`/api/admin/internships/${program.id}/tasks`).send({ ...body, scheduledDate: '2026-11-03' });
    assert.equal(ok.status, 201);
    assert.equal(ok.body.data.availableAt, '2026-11-03T04:00:00.000Z', '09:00 Asia/Karachi');
    const sat = await admin.post(`/api/admin/internships/${program.id}/tasks`).send({ ...body, scheduledDate: '2026-11-07' });
    assert.equal(sat.status, 400);
    assert.equal(sat.body.error.code, 'NON_WORKING_DAY');
    await admin.post(`/api/admin/internships/${program.id}/holidays`).send({ date: '2026-11-10', name: 'Test holiday' });
    const hol = await admin.post(`/api/admin/internships/${program.id}/tasks`).send({ ...body, scheduledDate: '2026-11-10' });
    assert.equal(hol.status, 400);
    const exception = await admin.post(`/api/admin/internships/${program.id}/tasks`).send({ ...body, scheduledDate: '2026-11-07', allowNonWorkingDay: true });
    assert.equal(exception.status, 201);
    const outside = await admin.post(`/api/admin/internships/${program.id}/tasks`).send({ ...body, scheduledDate: '2027-02-01' });
    assert.equal(outside.status, 400);
  });

  it('bulk generation skips non-working days and reports them instead of silently moving tasks', async () => {
    const plan = [1, 2, 3, 4, 5, 6, 7].map((d) => ({ weekNumber: 2, scheduledDay: d, title: `W2 day ${d}`, description: 'Generated task description', instructions: 'Generated task instructions' }));
    const res = await admin.post(`/api/admin/internships/${program.id}/tasks/generate`).send({ plan });
    assert.equal(res.status, 201);
    assert.equal(res.body.data.created.length, 4, 'Mon, Wed, Thu, Fri (Tue 10 Nov is a holiday)');
    assert.deepEqual(res.body.data.skipped.map((s) => s.reason).sort(), ['day_off', 'day_off', 'holiday']);
  });

  it('requires a reason to change the deadline of a released task and audits it', async () => {
    const released = await createTask(program, { availableAt: new Date(Date.now() - 3600000) });
    await released.update({ scheduledDate: '2026-11-04' });
    const noReason = await admin.patch(`/api/admin/internship-tasks/${released.id}`).send({ scheduledDate: '2026-11-05' });
    assert.equal(noReason.status, 400);
    assert.equal(noReason.body.error.code, 'CHANGE_REASON_REQUIRED');
    const withReason = await admin.patch(`/api/admin/internship-tasks/${released.id}`).send({ scheduledDate: '2026-11-05', changeReason: 'Mentor unavailable on the original day' });
    assert.equal(withReason.status, 200);
    const log = await AuditLog.findOne({ where: { action: 'task.updated', entityId: released.id } });
    assert.equal(log.metadata.reason, 'Mentor unavailable on the original day');
  });

  it('lets admins attach a PDF task brief and restricts downloads to enrolled participants', async () => {
    const task = await createTask(program, { availableAt: new Date(Date.now() - 86400000) });
    const invalid = await admin
      .post(`/api/admin/internship-tasks/${task.id}/attachment`)
      .attach('file', Buffer.from('not a PDF'), { filename: 'brief.pdf', contentType: 'application/pdf' });
    assert.equal(invalid.status, 422);

    const uploaded = await admin
      .post(`/api/admin/internship-tasks/${task.id}/attachment`)
      .attach('file', PDF_BYTES, { filename: 'task-brief.pdf', contentType: 'application/pdf' });
    assert.equal(uploaded.status, 201, JSON.stringify(uploaded.body));
    assert.equal(uploaded.body.data.originalFileName, 'task-brief.pdf');
    const attachment = await InternshipTaskAttachment.findOne({ where: { taskId: task.id } });
    assert.ok(attachment);
    assert.ok(!attachment.storageKey.includes('task-brief.pdf'));

    const student = await createUser('student');
    await enroll(student, program);
    const participant = await agentFor(student);
    const detail = await participant.get(`/api/student/internship/tasks/${task.id}`);
    assert.equal(detail.body.data.task.attachment.originalFileName, 'task-brief.pdf');
    const download = await participant.get(`/api/student/internship/tasks/${task.id}/attachment`);
    assert.equal(download.status, 200);
    assert.equal(download.headers['content-type'], 'application/pdf');
    assert.match(download.headers['content-disposition'], /^inline/);

    const outsider = await agentFor(await createUser('student'));
    assert.equal((await outsider.get(`/api/student/internship/tasks/${task.id}/attachment`)).status, 404);
    assert.equal((await admin.get(`/api/admin/internship-tasks/${task.id}/attachment`)).status, 200);
    assert.equal((await admin.delete(`/api/admin/internship-tasks/${task.id}`)).status, 204);
    assert.equal(await InternshipTaskAttachment.count({ where: { taskId: task.id } }), 0);
  });

  it('refuses to delete tasks that have submissions', async () => {
    const t = await InternshipTask.findOne({ where: { title: 'Weekday task' } });
    const student = await createUser('student');
    const e = await enroll(student, program);
    const { TaskSubmission } = await import('../src/models/index.js');
    await TaskSubmission.create({ taskId: t.id, enrollmentId: e.id, version: 1, submissionText: 'x', status: 'submitted' });
    assert.equal((await admin.delete(`/api/admin/internship-tasks/${t.id}`)).status, 409);
  });

  it('scheduled jobs can run repeatedly without duplicating notifications', async () => {
    const running = await createProgram();
    const t = await createTask(running, { availableAt: new Date(Date.now() - 3600000), dueAt: new Date(Date.now() + 3 * 3600000) });
    const student = await createUser('student');
    await enroll(student, running, 'approved'); // program already started → job activates it
    const first = await runAllJobs();
    assert.equal(first.activated >= 1, true);
    await runAllJobs();
    await runAllJobs();
    const available = await Notification.count({ where: { userId: student.id, type: 'task_available', resourceId: t.id } });
    const reminders = await Notification.count({ where: { userId: student.id, type: 'deadline_reminder', resourceId: t.id } });
    assert.equal(available, 1);
    assert.equal(reminders, 1);
  });

  it('automatically issues qualified internship certificates after the program ends while keeping payment required for download', async () => {
    const ended = await createProgram({
      startDate: isoDay(-90),
      endDate: isoDay(-1),
      certificateFee: 1500,
    });
    const learner = await createUser('student', { withSubscription: false });
    const enrollment = await enroll(learner, ended);
    const reviewer = await createUser('reviewer');
    for (let index = 0; index < 5; index += 1) {
      const availableAt = new Date(Date.now() - (60 - index) * 86400000);
      const task = await createTask(ended, {
        availableAt,
        dueAt: new Date(availableAt.getTime() + 86400000),
      });
      await addAssessed(task, enrollment, reviewer, { marks: 10 });
    }

    const summary = await runAllJobs(new Date());
    assert.ok(summary.evaluation.qualified >= 1);
    assert.ok(await InternshipCertificate.findOne({ where: { enrollmentId: enrollment.id } }));
    const learnerAgent = await agentFor(learner);
    assert.equal((await learnerAgent.get('/api/student/internship/certificate/download')).status, 403);
  });
});
