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

  it('creates weekly slots and rejects legacy date placements on weekends and holidays', async () => {
    const body = { title: 'Weekday task', description: 'Description text here', instructions: 'Instructions text here', status: 'published' };
    const ok = await admin.post(`/api/admin/internships/${program.id}/tasks`).send({ ...body, scheduledDate: '2026-11-03' });
    assert.equal(ok.status, 201);
    assert.equal(ok.body.data.availableAt, '2026-11-02T04:00:00.000Z', 'slot 1 releases on the first working day at 09:00 Asia/Karachi');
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

  it('bulk generation requires one to three consecutive slots in every program week', async () => {
    const plannedProgram = await createProgram({ startDate: '2026-11-02', endDate: '2027-01-22', status: 'draft' });
    const plan = Array.from({ length: 12 }, (_, index) => ({
      weekNumber: index + 1,
      slotNumber: 1,
      title: `Week ${index + 1} task`,
      description: 'Generated task description',
      instructions: 'Generated task instructions',
    }));
    const incomplete = await admin.post(`/api/admin/internships/${plannedProgram.id}/tasks/generate`).send({ plan: plan.slice(1) });
    assert.equal(incomplete.status, 400);
    const prematurePublish = await admin.patch(`/api/admin/internships/${plannedProgram.id}`).send({ status: 'published' });
    assert.equal(prematurePublish.status, 400);
    const res = await admin.post(`/api/admin/internships/${plannedProgram.id}/tasks/generate`).send({ plan, publish: true });
    assert.equal(res.status, 201);
    assert.equal(res.body.data.created.length, 12);
    assert.deepEqual(res.body.data.skipped, []);
    assert.equal((await admin.patch(`/api/admin/internships/${plannedProgram.id}`).send({ status: 'published' })).status, 200);
  });

  it('limits each week to three unique task slots', async () => {
    const slotProgram = await createProgram({ startDate: '2026-11-02', endDate: '2027-01-22' });
    const body = { title: 'Weekly slot task', description: 'Description text here', instructions: 'Instructions text here' };
    for (const slotNumber of [1, 2, 3]) {
      const created = await admin.post(`/api/admin/internships/${slotProgram.id}/tasks`).send({ ...body, weekNumber: 1, slotNumber });
      assert.equal(created.status, 201);
    }
    const duplicate = await admin.post(`/api/admin/internships/${slotProgram.id}/tasks`).send({ ...body, weekNumber: 1, slotNumber: 1 });
    assert.equal(duplicate.status, 409);
    const overflow = await admin.post(`/api/admin/internships/${slotProgram.id}/tasks`).send({ ...body, weekNumber: 1 });
    assert.equal(overflow.status, 409);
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

  it('returns participant-specific task dates in the enrollment week calendar', async () => {
    const template = await createProgram({
      startDate: '2026-11-02',
      endDate: '2027-01-22',
      timezone: 'Asia/Karachi',
    });
    const learner = await createUser('student');
    const enrollment = await enroll(learner, template);
    await enrollment.update({ startDate: '2027-02-10', endDate: '2027-05-09' });
    const task = await createTask(template, {
      weekNumber: 2,
      slotNumber: 1,
      availableAt: new Date('2026-11-13T04:00:00Z'),
      dueAt: new Date('2026-11-13T18:59:59Z'),
    });
    const participant = await agentFor(learner);

    const calendar = await participant.get('/api/student/internship/tasks?week=2');
    assert.equal(calendar.status, 200);
    const scheduledDay = calendar.body.data.days.find((day) => day.date === '2027-02-17');
    assert.ok(scheduledDay);
    assert.equal(scheduledDay.tasks[0].id, task.id);
    assert.equal(scheduledDay.tasks[0].scheduledDay, 3);
    assert.equal(scheduledDay.tasks[0].dueAt, '2027-02-23T18:59:59.000Z');
    assert.equal(calendar.body.data.tasks[0].slotNumber, 1);
    assert.equal(calendar.body.data.tasks[0].scheduledDate, '2027-02-17');
    assert.equal(task.scheduledDate, '2026-11-13', 'the shared task template remains unchanged');
  });

  it('refuses to delete tasks that have submissions', async () => {
    const t = await InternshipTask.findOne({ where: { title: 'Weekday task' } });
    const student = await createUser('student');
    const e = await enroll(student, program);
    const { TaskSubmission } = await import('../src/models/index.js');
    await TaskSubmission.create({ taskId: t.id, enrollmentId: e.id, version: 1, submissionText: 'x', status: 'submitted' });
    assert.equal((await admin.delete(`/api/admin/internship-tasks/${t.id}`)).status, 409);
  });

  it('retains archived task rows and their submissions', async () => {
    const task = await createTask(program);
    const learner = await createUser('student');
    const enrollment = await enroll(learner, program);
    const { TaskSubmission } = await import('../src/models/index.js');
    const submission = await TaskSubmission.create({
      taskId: task.id,
      enrollmentId: enrollment.id,
      version: 1,
      submissionText: 'Historical work',
      status: 'submitted',
    });

    assert.equal((await admin.post(`/api/admin/internship-tasks/${task.id}/status`).send({ status: 'archived' })).status, 200);
    assert.equal((await admin.delete(`/api/admin/internship-tasks/${task.id}`)).status, 409);
    assert.equal(await InternshipTask.count({ where: { id: task.id, status: 'archived' } }), 1);
    assert.equal(await TaskSubmission.count({ where: { id: submission.id } }), 1);
  });

  it('scheduled jobs can run repeatedly without duplicating notifications', async () => {
    const todayWeekday = new Date().getUTCDay() || 7;
    const running = await createProgram({
      startDate: isoDay(-6),
      endDate: isoDay(90),
      workingDays: [todayWeekday],
      scheduleConfig: { releaseTime: '09:00', dueTime: '13:00', deadlineReminderHours: 12 },
    });
    const t = await createTask(running);
    const student = await createUser('student');
    await enroll(student, running, 'approved'); // program already started → job activates it
    const now = new Date();
    now.setUTCHours(12, 0, 0, 0);
    const first = await runAllJobs(now);
    assert.equal(first.activated >= 1, true);
    await runAllJobs(now);
    await runAllJobs(now);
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
