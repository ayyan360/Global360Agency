import { Op } from 'sequelize';
import {
  sequelize,
  InternshipProgram,
  InternshipTask,
  InternshipTaskAttachment,
  InternshipEnrollment,
  TaskSubmission,
} from '../../models/index.js';
import { notFound, badRequest, conflict, forbidden } from '../../utils/errors.js';
import { toLimitOffset, pageMeta, likeTerm } from '../../utils/pagination.js';
import { audit } from '../auditService.js';
import { notify } from '../notificationService.js';
import { programPolicy } from './policy.js';
import { hasInternshipAccess } from '../subscriptionService.js';
import {
  programDays,
  computeTaskTimes,
  dateForWeekDay,
  dateForWeekSlot,
  weekCalendar,
  currentWeekNumber,
  totalWeeks,
  hasProgramStarted,
  hasProgramEnded,
  programBounds,
  programForEnrollment,
  taskScheduleForEnrollment,
  holidaysForEnrollment,
  todayInProgram,
} from './scheduleService.js';
import { loadHolidays, participantTaskState } from './scoringService.js';
import { getStoredTaskPdf, removeStoredTaskPdfs, serializeTaskAttachment } from './taskAttachmentService.js';

const TASK_FIELDS = ['title', 'description', 'instructions', 'requirements', 'acceptanceCriteria', 'skills', 'resources', 'submissionTypes', 'maxMarks', 'isRequired'];

/**
 * Resolves a task's week and slot. The stored date is only a representative template date;
 * participant release and deadline dates are calculated from each enrollment.
 */
async function resolveSchedule(
  program,
  { scheduledDate, weekNumber, slotNumber, scheduledDay, allowNonWorkingDay, availableAt, dueAt },
  transaction,
  excludeTaskId
) {
  const holidays = await loadHolidays(program.id, transaction);
  let requestedDay;
  if (scheduledDate) {
    requestedDay = programDays(program, holidays).find((d) => d.date === scheduledDate);
  } else if (weekNumber && scheduledDay) {
    requestedDay = dateForWeekDay(program, weekNumber, scheduledDay, holidays);
  }
  if (scheduledDate && !requestedDay) throw badRequest('The scheduled date is outside the program dates.');
  if (requestedDay && !requestedDay.isWorkingDay && !allowNonWorkingDay) {
    throw badRequest(
      requestedDay.dayType === 'holiday'
        ? `${requestedDay.date} is a program holiday (${requestedDay.holidayName}). Choose a working day or explicitly allow an exception.`
        : `${requestedDay.date} is a ${requestedDay.weekdayName}, which is a day off for this program. Choose a working day or explicitly allow an exception.`,
      { code: 'NON_WORKING_DAY' }
    );
  }
  const week = Number(requestedDay?.weekNumber || weekNumber);
  if (!Number.isInteger(week) || week < 1 || week > totalWeeks(program)) {
    throw badRequest('Choose a week within the program schedule.');
  }
  const existing = await InternshipTask.findAll({
    where: { programId: program.id, weekNumber: week, status: { [Op.ne]: 'archived' } },
    attributes: ['id', 'slotNumber'],
    transaction,
    lock: transaction?.LOCK.UPDATE,
  });
  const occupied = existing.filter((task) => task.id !== excludeTaskId).map((task) => task.slotNumber);
  const slot = slotNumber === undefined
    ? [1, 2, 3].find((candidate) => !occupied.includes(candidate))
    : Number(slotNumber);
  if (!slot) throw conflict(`Week ${week} already has the maximum of 3 tasks.`);
  if (occupied.includes(slot)) throw conflict(`Week ${week}, slot ${slot} is already occupied.`);

  const day = dateForWeekSlot(program, week, slot, holidays);
  if (!day) throw badRequest('The selected week is outside the program dates.');
  const weekDays = programDays(program, holidays).filter((item) => item.weekNumber === week);
  const endDate = weekDays.at(-1)?.date;
  const policy = programPolicy(program);
  const defaultDueAt = `${endDate}T${policy.schedule.dueTime}:59`;
  const times = computeTaskTimes(program, day.date, {
    availableAt,
    dueAt: dueAt || defaultDueAt,
  });
  if (times.dueAt <= times.availableAt) throw badRequest('The due time must be after the release time.');
  return { weekNumber: week, slotNumber: slot, scheduledDay: day.weekday, scheduledDate: day.date, ...times };
}

export function serializeTask(task) {
  const t = task.get ? task.get({ plain: true }) : task;
  return {
    id: t.id,
    programId: t.programId,
    title: t.title,
    description: t.description,
    instructions: t.instructions,
    requirements: t.requirements,
    acceptanceCriteria: t.acceptanceCriteria,
    skills: t.skills,
    resources: t.resources,
    attachment: serializeTaskAttachment(t.attachment),
    submissionTypes: t.submissionTypes,
    weekNumber: t.weekNumber,
    slotNumber: t.slotNumber,
    scheduledDay: t.scheduledDay,
    scheduledDate: t.scheduledDate,
    availableAt: t.availableAt,
    dueAt: t.dueAt,
    maxMarks: t.maxMarks,
    isRequired: t.isRequired,
    status: t.status,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
  };
}

// ---------------- Admin ----------------

export async function adminListTasks({ programId, status, week, search, page = 1, pageSize = 50 }) {
  const where = {};
  if (programId) where.programId = programId;
  if (status) where.status = status;
  if (week) where.weekNumber = week;
  if (search) where.title = { [Op.iLike]: likeTerm(search) };
  const { rows, count } = await InternshipTask.findAndCountAll({
    where,
    attributes: {
      include: [[sequelize.literal(`(SELECT COUNT(DISTINCT s."enrollmentId")::int FROM task_submissions s WHERE s."taskId" = "InternshipTask"."id")`), 'submissionCount']],
    },
    include: [
      { model: InternshipProgram, as: 'program', attributes: ['id', 'title', 'track', 'timezone'] },
      { model: InternshipTaskAttachment, as: 'attachment', attributes: ['id', 'originalFileName', 'mimeType', 'sizeBytes', 'createdAt', 'updatedAt'] },
    ],
    order: [['scheduledDate', 'ASC'], ['availableAt', 'ASC']],
    ...toLimitOffset({ page, pageSize }),
  });
  return {
    items: rows.map((t) => ({ ...serializeTask(t), program: t.program, submissionCount: t.get('submissionCount') })),
    meta: pageMeta({ page, pageSize }, count),
  };
}

export async function adminGetTask(id) {
  const task = await InternshipTask.findByPk(id, {
    include: [
      { model: InternshipProgram, as: 'program', attributes: ['id', 'title', 'track', 'timezone', 'startDate', 'endDate'] },
      { model: InternshipTaskAttachment, as: 'attachment', attributes: ['id', 'originalFileName', 'mimeType', 'sizeBytes', 'createdAt', 'updatedAt'] },
    ],
  });
  if (!task) throw notFound('Task not found.');
  return { ...serializeTask(task), program: task.program };
}

export async function createTask(admin, programId, data, { ip } = {}) {
  const task = await sequelize.transaction(async (transaction) => {
    const program = await InternshipProgram.findByPk(programId, { transaction, lock: transaction.LOCK.UPDATE });
    if (!program) throw notFound('Internship program not found.');
    const schedule = await resolveSchedule(program, data, transaction);
    const created = await InternshipTask.create({
      ...Object.fromEntries(TASK_FIELDS.filter((f) => data[f] !== undefined).map((f) => [f, data[f]])),
      programId,
      ...schedule,
      status: data.status === 'published' ? 'published' : 'draft',
      createdBy: admin.id,
    }, { transaction });
    await audit({ actorId: admin.id, action: 'task.created', entityType: 'InternshipTask', entityId: created.id, metadata: { programId, weekNumber: schedule.weekNumber, slotNumber: schedule.slotNumber, status: created.status }, ip, transaction });
    return created;
  });
  return serializeTask(task);
}

/**
 * Historical deadlines are never changed silently: once a published task has been released,
 * changing its schedule or marks requires a reason, is audited, and participants are notified.
 */
export async function updateTask(admin, id, data, { ip } = {}) {
  const taskInfo = await InternshipTask.findByPk(id, { attributes: ['programId'] });
  if (!taskInfo) throw notFound('Task not found.');
  const result = await sequelize.transaction(async (transaction) => {
    const program = await InternshipProgram.findByPk(taskInfo.programId, { transaction, lock: transaction.LOCK.UPDATE });
    const task = await InternshipTask.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!task) throw notFound('Task not found.');
    if (task.status === 'archived') throw conflict('Archived tasks are historical records and cannot be changed.');
    const updates = Object.fromEntries(TASK_FIELDS.filter((f) => data[f] !== undefined).map((f) => [f, data[f]]));
    const scheduleTouched = ['scheduledDate', 'weekNumber', 'slotNumber', 'scheduledDay', 'availableAt', 'dueAt'].some((k) => data[k] !== undefined);
    if (scheduleTouched) {
      const schedule = await resolveSchedule(program, {
        scheduledDate: data.scheduledDate,
        weekNumber: data.weekNumber ?? task.weekNumber,
        slotNumber: data.slotNumber ?? task.slotNumber,
        scheduledDay: data.scheduledDay,
        allowNonWorkingDay: data.allowNonWorkingDay,
        availableAt: data.availableAt,
        dueAt: data.dueAt,
      }, transaction, task.id);
      Object.assign(updates, schedule);
    }

    const released = task.status === 'published' && new Date(task.availableAt) <= new Date();
    const deadlineChanged = updates.dueAt && new Date(updates.dueAt).getTime() !== new Date(task.dueAt).getTime();
    const marksChanged = updates.maxMarks !== undefined && updates.maxMarks !== task.maxMarks;
    const requiredChanged = updates.isRequired !== undefined && updates.isRequired !== task.isRequired;
    if (released && (deadlineChanged || marksChanged || requiredChanged || updates.availableAt)) {
      if (!data.changeReason || data.changeReason.trim().length < 5) {
        throw badRequest('This task has already been released. Provide a reason for changing its schedule, marks or required status.', { code: 'CHANGE_REASON_REQUIRED' });
      }
      if (marksChanged) {
        const [{ maxAwarded }] = await sequelize.query(
          `SELECT COALESCE(MAX(a."marksAwarded"),0)::float AS "maxAwarded" FROM task_assessments a JOIN task_submissions s ON s.id = a."submissionId" WHERE s."taskId" = :id AND a."supersededAt" IS NULL`,
          { replacements: { id }, type: sequelize.QueryTypes.SELECT, transaction }
        );
        if (updates.maxMarks < maxAwarded) throw badRequest(`Maximum marks cannot be lower than marks already awarded (${maxAwarded}).`);
      }
    }

    const before = { weekNumber: task.weekNumber, slotNumber: task.slotNumber, scheduledDate: task.scheduledDate, availableAt: task.availableAt, dueAt: task.dueAt, maxMarks: task.maxMarks, isRequired: task.isRequired };
    await task.update(updates, { transaction });
    await audit({
      actorId: admin.id,
      action: 'task.updated',
      entityType: 'InternshipTask',
      entityId: id,
      metadata: { fields: Object.keys(updates), before, reason: data.changeReason || null },
      ip,
      transaction,
    });
    return { task, released, deadlineChanged };
  });

  if (result.released && result.deadlineChanged) {
    const enrollments = await InternshipEnrollment.findAll({ where: { programId: result.task.programId, status: ['approved', 'in_progress'] }, attributes: ['id', 'userId'] });
    for (const e of enrollments) {
      await notify({
        userId: e.userId,
        type: 'task_deadline_changed',
        title: 'Task deadline changed',
        message: `The deadline for "${result.task.title}" has changed. Reason: ${data.changeReason}`,
        resourceType: 'InternshipTask',
        resourceId: result.task.id,
        link: `/student/internship/tasks/${result.task.id}`,
      });
    }
  }
  return serializeTask(result.task);
}

export async function setTaskStatus(admin, id, status, { ip } = {}) {
  const task = await InternshipTask.findByPk(id);
  if (!task) throw notFound('Task not found.');
  if (task.status === status) return serializeTask(task);
  if (task.status === 'archived') throw conflict('Archived tasks cannot be republished. Create a new task slot instead.');
  const submissions = await TaskSubmission.count({ where: { taskId: id } });
  if (status === 'draft' && submissions > 0) throw conflict('This task already has submissions and cannot return to draft. Archive it instead.');
  await task.update({ status });
  await audit({ actorId: admin.id, action: `task.${status}`, entityType: 'InternshipTask', entityId: id, metadata: { submissions }, ip });
  return serializeTask(task);
}

export async function deleteTask(admin, id, { ip } = {}) {
  const task = await InternshipTask.findByPk(id);
  if (!task) throw notFound('Task not found.');
  if (task.status === 'archived') throw conflict('Archived tasks are retained as historical records and cannot be deleted.');
  const submissions = await TaskSubmission.count({ where: { taskId: id } });
  if (submissions > 0) throw conflict('This task has submissions and cannot be deleted. Archive it instead.');
  const attachments = await InternshipTaskAttachment.findAll({ where: { taskId: id } });
  await task.destroy();
  await removeStoredTaskPdfs(attachments);
  await audit({ actorId: admin.id, action: 'task.deleted', entityType: 'InternshipTask', entityId: id, metadata: { title: task.title }, ip });
}

/**
 * Bulk-creates a complete plan with 1–3 tasks in every program week.
 */
export async function generateTasksFromPlan(admin, programId, plan, { publish = false, ip } = {}) {
  const program = await InternshipProgram.findByPk(programId);
  if (!program) throw notFound('Internship program not found.');
  const weeks = totalWeeks(program);
  const counts = new Map();
  for (const item of plan) {
    counts.set(item.weekNumber, [...(counts.get(item.weekNumber) || []), item.slotNumber]);
  }
  for (let week = 1; week <= weeks; week += 1) {
    const slots = counts.get(week) || [];
    if (slots.length < 1 || slots.length > 3 || new Set(slots).size !== slots.length ||
      [...slots].sort((a, b) => a - b).some((slot, index) => slot !== index + 1)) {
      throw badRequest(`Week ${week} must have 1–3 tasks using consecutive slots starting at 1.`);
    }
  }
  if ([...counts.keys()].some((week) => week > weeks)) throw badRequest('The plan includes a week outside the program schedule.');
  const created = [];
  await sequelize.transaction(async (transaction) => {
    await InternshipProgram.findByPk(programId, { transaction, lock: transaction.LOCK.UPDATE });
    const existing = await InternshipTask.count({
      where: { programId, status: { [Op.ne]: 'archived' } },
      transaction,
    });
    if (existing) throw conflict('Archive the existing task plan before rebuilding it.');
    for (const item of plan) {
      const schedule = await resolveSchedule(program, item, transaction);
      const task = await InternshipTask.create(
        {
          ...Object.fromEntries(TASK_FIELDS.filter((f) => item[f] !== undefined).map((f) => [f, item[f]])),
          programId,
          ...schedule,
          status: publish ? 'published' : 'draft',
          createdBy: admin?.id || null,
        },
        { transaction }
      );
      created.push(task);
    }
    if (admin) {
      await audit({ actorId: admin.id, action: 'task.bulk_created', entityType: 'InternshipProgram', entityId: programId, metadata: { created: created.length }, ip, transaction });
    }
  });
  return { created: created.map(serializeTask), skipped: [] };
}

// ---------------- Participant ----------------

/** The participant's current enrollment (most recent), lazily moving approved → in_progress at the start date. */
export async function getParticipantEnrollment(user, { required = true, checkAccess = true } = {}) {
  const enrollment = await InternshipEnrollment.findOne({
    where: { userId: user.id },
    include: [{ model: InternshipProgram, as: 'program' }],
    order: [['enrolledAt', 'DESC']],
  });
  if (!enrollment) {
    if (required) throw notFound('You are not enrolled in an internship yet.');
    return null;
  }
  if (checkAccess && !(await hasInternshipAccess(user.id, enrollment.programId))) {
    throw forbidden('Your internship access has expired. Renew a Standard or Premium subscription, or purchase a standalone pass to continue.');
  }
  if (enrollment.status === 'approved' && hasProgramStarted(programForEnrollment(enrollment.program, enrollment))) {
    await enrollment.update({ status: 'in_progress' });
  }
  return enrollment;
}

async function submissionsByTask(enrollmentId, taskIds) {
  if (!taskIds.length) return new Map();
  const rows = await TaskSubmission.findAll({
    where: { enrollmentId, taskId: taskIds, status: { [Op.ne]: 'superseded' } },
    order: [['version', 'DESC']],
  });
  const map = new Map();
  for (const s of rows) if (!map.has(s.taskId)) map.set(s.taskId, s);
  return map;
}

function participantView(task, latest, now) {
  const state = participantTaskState(task, latest, latest && ['approved', 'rejected'].includes(latest.status) ? { submissionId: latest.id, decision: latest.status === 'approved' ? 'approve' : 'reject' } : null, now);
  const released = new Date(task.availableAt) <= now;
  return {
    id: task.id,
    title: task.title,
    description: released ? task.description : null,
    weekNumber: task.weekNumber,
    slotNumber: task.slotNumber,
    scheduledDay: task.scheduledDay,
    scheduledDate: task.scheduledDate,
    availableAt: task.availableAt,
    dueAt: task.dueAt,
    maxMarks: task.maxMarks,
    isRequired: task.isRequired,
    skills: task.skills,
    status: state,
    isReleased: released,
    latestSubmission: latest ? { id: latest.id, version: latest.version, status: latest.status, submittedAt: latest.submittedAt, isLate: latest.isLate } : null,
  };
}

export async function participantWeek(user, weekParam) {
  const enrollment = await getParticipantEnrollment(user);
  const program = enrollment.program;
  const personalProgram = programForEnrollment(program, enrollment);
  const policy = programPolicy(program);
  const holidays = holidaysForEnrollment(program, enrollment, await loadHolidays(program.id));
  const templateTasks = await InternshipTask.findAll({ where: { programId: program.id, status: 'published' }, order: [['weekNumber', 'ASC'], ['slotNumber', 'ASC']] });
  const weeks = Math.max(totalWeeks(program), templateTasks.at(-1)?.weekNumber || 0);
  const now = new Date();
  const currentWeek = Math.min(currentWeekNumber(personalProgram, now), weeks);
  const week = Math.min(Math.max(Number(weekParam) || currentWeek, 1), weeks);
  const tasks = templateTasks.map((task) => taskScheduleForEnrollment(program, enrollment, task)).filter((task) => task.weekNumber === week);
  const latest = await submissionsByTask(enrollment.id, tasks.map((t) => t.id));
  const days = weekCalendar(personalProgram, week, holidays).map((d) => ({
    ...d,
    tasks: tasks.filter((t) => t.scheduledDate === d.date).map((t) => participantView(t, latest.get(t.id), now)),
  }));
  // Exceptions: tasks scheduled on non-working dates are still listed on their date.
  return {
    week,
    totalWeeks: weeks,
    currentWeek,
    timezone: policy.timezone,
    workingDays: policy.workingDays,
    today: new Date().toISOString(),
    tasks: tasks
      .sort((a, b) => a.slotNumber - b.slotNumber)
      .map((task) => participantView(task, latest.get(task.id), now)),
    days,
    enrollment: { id: enrollment.id, status: enrollment.status },
    program: {
      id: program.id,
      title: program.title,
      track: program.track,
      startDate: personalProgram.startDate,
      endDate: personalProgram.endDate,
      submissionsLocked: Boolean(program.submissionsLocked),
    },
  };
}

export async function participantTaskDetail(user, taskId) {
  const enrollment = await getParticipantEnrollment(user);
  const task = await InternshipTask.findOne({
    where: { id: taskId, programId: enrollment.programId, status: 'published' },
    include: [{ model: InternshipTaskAttachment, as: 'attachment', attributes: ['id', 'originalFileName', 'mimeType', 'sizeBytes', 'createdAt', 'updatedAt'] }],
  });
  if (!task) throw notFound('Task not found.');
  const program = enrollment.program;
  const personalTask = taskScheduleForEnrollment(program, enrollment, task);
  const policy = programPolicy(program);
  const now = new Date();
  if (new Date(personalTask.availableAt) > now && !policy.schedule.allowEarlyAccess) {
    throw forbidden(`This task will be available on ${personalTask.scheduledDate}.`);
  }
  const latest = (await submissionsByTask(enrollment.id, [task.id])).get(task.id);
  const { canSubmit, reason } = await submissionEligibility({ enrollment, program, task, latest, now });
  return {
    task: { ...serializeTask(personalTask), status: participantView(personalTask, latest, now).status },
    program: { id: program.id, title: program.title, timezone: policy.timezone, submissionsLocked: Boolean(program.submissionsLocked) },
    submissionPolicy: {
      allowedFileTypes: policy.submission.allowedFileTypes,
      maxFileSizeMB: policy.submission.maxFileSizeMB,
      maxFiles: policy.submission.maxFiles,
      maxVersions: policy.submission.maxVersions,
      lateSubmissionPolicy: policy.schedule.lateSubmissionPolicy,
      allowResubmitBeforeReview: policy.submission.allowResubmitBeforeReview,
    },
    canSubmit,
    cannotSubmitReason: reason,
  };
}

export async function getParticipantTaskPdf(user, taskId) {
  const enrollment = await getParticipantEnrollment(user);
  const task = await InternshipTask.findOne({
    where: { id: taskId, programId: enrollment.programId, status: 'published' },
    include: [{ model: InternshipTaskAttachment, as: 'attachment' }],
  });
  if (!task) throw notFound('Task PDF not found.');
  const policy = programPolicy(enrollment.program);
  const personalTask = taskScheduleForEnrollment(enrollment.program, enrollment, task);
  if (new Date(personalTask.availableAt) > new Date() && !policy.schedule.allowEarlyAccess) {
    throw forbidden(`This task will be available on ${personalTask.scheduledDate}.`);
  }
  return getStoredTaskPdf(task.attachment);
}

/**
 * Submission policy (single source of truth for UI hints and server enforcement):
 *  - enrollment must be in progress (approved & program started) — not withdrawn/suspended/completed;
 *  - task must be published and released;
 *  - first submissions after the due time follow lateSubmissionPolicy;
 *  - after the program ends, only revisions are accepted within revisionGraceDays;
 *  - a new version is allowed when revision is requested, or before review starts if enabled;
 *  - no resubmission once a submission is under review, approved or rejected;
 *  - version count is capped by maxVersions.
 */
export async function submissionEligibility({ enrollment, program, task, latest, now = new Date() }) {
  const templateProgram = program;
  program = programForEnrollment(templateProgram, enrollment);
  task = taskScheduleForEnrollment(templateProgram, enrollment, task);
  const policy = programPolicy(program);
  if (program.submissionsLocked) return { canSubmit: false, reason: 'Submissions are locked for this internship.' };
  if (!['in_progress', 'approved'].includes(enrollment.status)) return { canSubmit: false, reason: `Your enrollment is ${enrollment.status.replace(/_/g, ' ')}.` };
  if (enrollment.status === 'approved') return { canSubmit: false, reason: 'The internship has not started yet.' };
  if (task.status !== 'published') return { canSubmit: false, reason: 'This task is not open for submissions.' };
  if (new Date(task.availableAt) > now && !policy.schedule.allowEarlyAccess) return { canSubmit: false, reason: 'This task has not been released yet.' };

  const ended = hasProgramEnded(program, now);
  if (latest) {
    if (['under_review'].includes(latest.status)) return { canSubmit: false, reason: 'Your submission is being reviewed.' };
    if (['approved', 'rejected'].includes(latest.status)) return { canSubmit: false, reason: 'This task has a finalized assessment.' };
    if (latest.version >= policy.submission.maxVersions) return { canSubmit: false, reason: 'You have reached the maximum number of submission versions for this task.' };
    if (latest.status === 'submitted' && !policy.submission.allowResubmitBeforeReview) return { canSubmit: false, reason: 'Your submission is awaiting review.' };
    if (latest.status === 'revision_required') {
      const graceEnd = programBounds(program).end.plus({ days: policy.schedule.revisionGraceDays });
      if (now > graceEnd.toJSDate()) return { canSubmit: false, reason: 'The revision window for this program has closed.' };
      return { canSubmit: true, reason: null };
    }
    if (ended) return { canSubmit: false, reason: 'The internship has ended.' };
    return { canSubmit: true, reason: null };
  }
  if (ended) return { canSubmit: false, reason: 'The internship has ended.' };
  if (new Date(task.dueAt) < now && policy.schedule.lateSubmissionPolicy === 'reject') return { canSubmit: false, reason: 'The deadline for this task has passed.' };
  return { canSubmit: true, reason: null };
}

export async function upcomingDeadlines(enrollment, limit = 5) {
  const now = new Date();
  const templates = await InternshipTask.findAll({ where: { programId: enrollment.programId, status: 'published' } });
  const tasks = templates
    .map((task) => taskScheduleForEnrollment(enrollment.program, enrollment, task))
    .filter((task) => new Date(task.availableAt) <= now && new Date(task.dueAt) >= now)
    .sort((a, b) => new Date(a.dueAt) - new Date(b.dueAt));
  const latest = await submissionsByTask(enrollment.id, tasks.map((t) => t.id));
  return tasks
    .map((t) => participantView(t, latest.get(t.id), now))
    .filter((t) => ['available', 'revision_required'].includes(t.status))
    .slice(0, limit);
}

export async function todaysTasks(enrollment) {
  const today = todayInProgram(programForEnrollment(enrollment.program, enrollment));
  const templates = await InternshipTask.findAll({ where: { programId: enrollment.programId, status: 'published' } });
  const tasks = templates
    .map((task) => taskScheduleForEnrollment(enrollment.program, enrollment, task))
    .filter((task) => task.scheduledDate === today)
    .sort((a, b) => new Date(a.availableAt) - new Date(b.availableAt));
  const latest = await submissionsByTask(enrollment.id, tasks.map((t) => t.id));
  const now = new Date();
  return tasks.map((t) => participantView(t, latest.get(t.id), now));
}
