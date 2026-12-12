import { Op, QueryTypes } from 'sequelize';
import crypto from 'node:crypto';
import { issueCourseCertificate } from './courseCertificateService.js';
import {
  sequelize,
  Course,
  CourseModule,
  Lesson,
  CourseLiveSession,
  CourseEnrollment,
  CourseCertificate,
  CourseCompletionVoucher,
  LessonProgress,
  Review,
  Wishlist,
  User,
} from '../models/index.js';
import { notFound, forbidden, conflict, unauthorized } from '../utils/errors.js';
import { canManageCourse, firstLessonVideoAttribute, serializeCourseCard } from './courseService.js';
import { certificatePaymentSummary, courseEnrollmentPaymentSummary } from './certificatePaymentService.js';
import { youtubeThumbnailUrl } from '../utils/youtube.js';
import { nextCourseBatchStartDate } from '../utils/courseBatches.js';
import { hasSubscriptionAccess } from './subscriptionService.js';

/** Per-course lesson totals and completed counts for a user, straight from PostgreSQL. */
export async function courseProgressFor(userId, courseIds) {
  if (!courseIds.length) return {};
  const rows = await sequelize.query(
    `SELECT m."courseId" AS "courseId",
            COUNT(l.id)::int AS "totalLessons",
            COUNT(lp.id) FILTER (WHERE lp."isCompleted")::int AS "completedLessons"
       FROM course_modules m
       JOIN lessons l ON l."moduleId" = m.id
       LEFT JOIN lesson_progress lp ON lp."lessonId" = l.id AND lp."userId" = :userId
      WHERE m."courseId" IN (:courseIds)
      GROUP BY m."courseId"`,
    { replacements: { userId, courseIds }, type: QueryTypes.SELECT }
  );
  const map = {};
  for (const r of rows) {
    map[r.courseId] = {
      totalLessons: r.totalLessons,
      completedLessons: r.completedLessons,
      progress: r.totalLessons ? Math.round((r.completedLessons / r.totalLessons) * 100) : 0,
    };
  }
  return map;
}

async function orderedLessons(courseId, transaction) {
  return Lesson.findAll({
    include: [{ model: CourseModule, as: 'module', where: { courseId }, attributes: ['id', 'title', 'position'] }],
    order: [
      [{ model: CourseModule, as: 'module' }, 'position', 'ASC'],
      ['position', 'ASC'],
    ],
    transaction,
  });
}

export async function enrollInCourse(user, courseId, learningMode = 'video') {
  const course = await Course.findByPk(courseId);
  if (!course || course.status !== 'published') throw notFound('Course not found.');
  if (learningMode === 'video') {
    const videoLesson = await Lesson.findOne({
      attributes: ['id'],
      where: { [Op.and]: [{ videoUrl: { [Op.ne]: null } }, { videoUrl: { [Op.ne]: '' } }] },
      include: [{ model: CourseModule, as: 'module', where: { courseId }, attributes: [] }],
    });
    if (!videoLesson) throw conflict('Video enrollment is unavailable because this course has no uploaded video lessons.');
  }
  const included = await hasSubscriptionAccess(user.id, learningMode === 'live' ? 'premium' : 'basic');
  const fee = included ? 0 : Number(learningMode === 'live' ? course.liveCourseFee : course.videoCourseFee);
  const paymentRequired = !included && fee > 0;
  const batchStartDate = learningMode === 'live' ? nextCourseBatchStartDate() : null;
  const existing = await CourseEnrollment.findOne({ where: { userId: user.id, courseId: course.id } });
  if (existing) {
    if (existing.learningMode !== learningMode) throw conflict('You are already enrolled using a different learning option.');
    if (existing.paymentStatus === 'approved' || included) {
      throw conflict('You are already enrolled in this course.', { code: 'ALREADY_ENROLLED' });
    }
    if (existing.paymentStatus === 'not_required' && paymentRequired) {
      await existing.update({
        courseFeeAmount: fee,
        paymentStatus: 'pending',
        ...(existing.learningMode === 'live' && !existing.batchStartDate ? { batchStartDate } : {}),
      });
      return { enrollment: existing, course };
    }
    if (existing.paymentStatus === 'not_required' && !paymentRequired) {
      throw conflict('You are already enrolled in this course.', { code: 'ALREADY_ENROLLED' });
    }
    if (existing.paymentStatus === 'pending') throw conflict('You are already enrolled in this course.', { code: 'ALREADY_ENROLLED' });
    throw forbidden('Your course access has ended. Renew an eligible subscription or purchase standalone access.');
  }
  try {
    const enrollment = await CourseEnrollment.create({
      userId: user.id,
      courseId: course.id,
      courseFeeAmount: fee,
      learningMode,
      batchStartDate,
      paymentStatus: paymentRequired ? 'pending' : 'not_required',
      status: 'active',
    });
    return { enrollment, course };
  } catch (err) {
    if (err.name === 'SequelizeUniqueConstraintError') {
      throw conflict('You are already enrolled in this course.', { code: 'ALREADY_ENROLLED' });
    }
    throw err;
  }
}

export async function issueCourseCompletionVoucher(enrollment, { transaction } = {}) {
  const premiumActive = await hasSubscriptionAccess(enrollment.userId, 'premium', { transaction });
  const course = enrollment.learningMode === 'live' && enrollment.paymentStatus === 'not_required'
    ? await Course.findByPk(enrollment.courseId, { attributes: ['liveCourseFee'], transaction })
    : null;
  const freeLiveAccess = Number(course?.liveCourseFee) <= 0;
  if (enrollment.learningMode !== 'live' || (enrollment.paymentStatus !== 'approved' && !premiumActive && !freeLiveAccess) || enrollment.status !== 'completed') return null;
  const existing = await CourseCompletionVoucher.findOne({ where: { courseEnrollmentId: enrollment.id }, transaction });
  if (existing) return existing;
  return CourseCompletionVoucher.create({
    courseEnrollmentId: enrollment.id,
    userId: enrollment.userId,
    code: `G360-${crypto.randomBytes(8).toString('hex').toUpperCase()}`,
  }, { transaction });
}

/**
 * Lesson access rules (enforced here, on the server):
 *  - lessons marked isPreview on a published course are public;
 *  - otherwise the viewer must hold an active/completed enrollment,
 *    or be an admin / the course's instructor.
 */
export async function getLessonForViewer(user, lessonId) {
  const lesson = await Lesson.findByPk(lessonId, {
    include: [{ model: CourseModule, as: 'module', include: [{ model: Course, as: 'course' }] }],
  });
  if (!lesson) throw notFound('Lesson not found.');
  const course = lesson.module.course;
  const manager = canManageCourse(user, course);
  if (course.status !== 'published' && !manager) throw notFound('Lesson not found.');

  let enrollment = null;
  if (user) {
    enrollment = await CourseEnrollment.findOne({ where: { userId: user.id, courseId: course.id } });
  }
  const enrolled = Boolean(enrollment && enrollment.status !== 'cancelled');
  if (enrolled && enrollment.learningMode === 'live' && !manager) {
    throw forbidden('This enrollment uses live tutor sessions. Open My Courses to view your approved schedule and meeting links.');
  }
  const subscriptionAccess = enrolled
    ? await hasSubscriptionAccess(user.id, enrollment.learningMode === 'live' ? 'premium' : 'basic')
    : false;
  const standaloneFee = enrollment?.learningMode === 'live' ? course.liveCourseFee : course.videoCourseFee;
  const freeAccess = enrolled && enrollment.paymentStatus === 'not_required' && Number(standaloneFee) <= 0;
  const paid = enrolled && (enrollment.paymentStatus === 'approved' || subscriptionAccess || freeAccess);
  if (enrolled && !paid && !lesson.isPreview && !manager) throw forbidden(enrollment.paymentStatus === 'pending'
    ? 'Your course payment is awaiting admin approval.'
    : 'Your subscription access has ended. Renew an eligible plan or purchase standalone course access to continue.');
  if (!lesson.isPreview && !enrolled && !manager) {
    if (!user) throw unauthorized('Please log in and enroll to access this lesson.');
    throw forbidden('Enroll in this course to access this lesson.');
  }

  const lessons = await orderedLessons(course.id);
  const index = lessons.findIndex((l) => l.id === lesson.id);
  let completedIds = new Set();
  if (user && enrolled) {
    const done = await LessonProgress.findAll({
      where: { userId: user.id, courseId: course.id, isCompleted: true },
      attributes: ['lessonId'],
    });
    completedIds = new Set(done.map((d) => d.lessonId));
    await LessonProgress.findOrCreate({
      where: { userId: user.id, lessonId: lesson.id },
      defaults: { userId: user.id, lessonId: lesson.id, courseId: course.id, isCompleted: false, lastViewedAt: new Date() },
    }).then(([row, created]) => (created ? row : row.update({ lastViewedAt: new Date() })));
  }

  // Build module outline with access flags.
  const modules = [];
  for (const l of lessons) {
    let m = modules.find((x) => x.id === l.module.id);
    if (!m) {
      m = { id: l.module.id, title: l.module.title, position: l.module.position, lessons: [] };
      modules.push(m);
    }
    m.lessons.push({
      id: l.id,
      title: l.title,
      durationSeconds: l.durationSeconds,
      isPreview: l.isPreview,
      isCompleted: completedIds.has(l.id),
      isLocked: !(l.isPreview || (enrolled && paid) || manager),
    });
  }

  const total = lessons.length;
  const completed = completedIds.size;
  return {
    lesson: {
      id: lesson.id,
      title: lesson.title,
      description: lesson.description,
      videoUrl: lesson.videoUrl,
      durationSeconds: lesson.durationSeconds,
      isPreview: lesson.isPreview,
      isCompleted: completedIds.has(lesson.id),
      moduleTitle: lesson.module.title,
    },
    course: { id: course.id, title: course.title, slug: course.slug, category: course.category },
    modules,
    navigation: {
      previousLessonId: index > 0 ? lessons[index - 1].id : null,
      nextLessonId: index < total - 1 ? lessons[index + 1].id : null,
      position: index + 1,
      total,
    },
    progress: { completedLessons: completed, totalLessons: total, progress: total ? Math.round((completed / total) * 100) : 0 },
    viewer: {
      isEnrolled: enrolled,
      learningMode: enrollment?.learningMode || null,
      paymentStatus: enrollment?.paymentStatus || null,
      canTrackProgress: enrolled && enrollment.learningMode === 'video' && paid && (enrollment.status !== 'completed' || !course.curriculumLocked),
      curriculumLocked: course.curriculumLocked,
    },
  };
}

export async function setLessonCompletion(user, lessonId, isCompleted = true) {
  const lesson = await Lesson.findByPk(lessonId, { include: [{ model: CourseModule, as: 'module', attributes: ['courseId'] }] });
  if (!lesson) throw notFound('Lesson not found.');
  const courseId = lesson.module.courseId;

  return sequelize.transaction(async (transaction) => {
    const course = await Course.findByPk(courseId, { attributes: ['curriculumLocked', 'videoCourseFee'], transaction, lock: transaction.LOCK.UPDATE });
    const enrollment = await CourseEnrollment.findOne({ where: { userId: user.id, courseId }, transaction, lock: transaction.LOCK.UPDATE });
    if (!enrollment || enrollment.status === 'cancelled') throw forbidden('Enroll in this course to track progress.');
    if (enrollment.learningMode === 'live') throw forbidden('Live-course progress is managed by your course team.');
    const subscriptionAccess = await hasSubscriptionAccess(user.id, 'basic', { transaction });
    const freeAccess = enrollment.paymentStatus === 'not_required' && Number(course.videoCourseFee) <= 0;
    if (enrollment.paymentStatus === 'pending' && !subscriptionAccess) throw forbidden('Your course payment is awaiting admin approval.');
    if (enrollment.paymentStatus !== 'approved' && !subscriptionAccess && !freeAccess) {
      throw forbidden('Purchase this course or subscribe to continue learning.');
    }
    if (enrollment.status === 'completed' && course.curriculumLocked) throw conflict('This course enrollment is already completed.');

    const [progress] = await LessonProgress.findOrCreate({
      where: { userId: user.id, lessonId },
      defaults: { userId: user.id, lessonId, courseId },
      transaction,
    });
    await progress.update(
      { isCompleted, completedAt: isCompleted ? progress.completedAt || new Date() : null, lastViewedAt: new Date() },
      { transaction }
    );

    const lessons = await Lesson.findAll({
      include: [{ model: CourseModule, as: 'module', where: { courseId }, attributes: [] }],
      attributes: ['id'],
      transaction,
    });
    const total = lessons.length;
    const completed = await LessonProgress.count({
      where: { userId: user.id, courseId, isCompleted: true, lessonId: lessons.map((item) => item.id) },
      transaction,
    });
    const allDone = total > 0 && completed === total;
    if (allDone && enrollment.status !== 'completed') await enrollment.update({ status: 'completed', completedAt: new Date() }, { transaction });
    if (!allDone && enrollment.status === 'completed') await enrollment.update({ status: 'active', completedAt: null }, { transaction });

    if (allDone && course.curriculumLocked) await issueCourseCertificate(enrollment, user, { transaction });

    return {
      lessonId,
      isCompleted,
      courseProgress: { completedLessons: completed, totalLessons: total, progress: total ? Math.round((completed / total) * 100) : 0 },
      courseCompleted: allDone,
      certificateAvailable: allDone && course.curriculumLocked,
    };
  });
}

async function enrolledCourses(userId) {
  const enrollments = await CourseEnrollment.findAll({
    where: { userId },
    include: [
      {
        model: Course,
        as: 'course',
        attributes: [
          'id',
          'title',
          'slug',
          'shortDescription',
          'thumbnailUrl',
          'category',
          'level',
          'isFree',
          'videoCourseFee',
          'liveCourseFee',
          'isSample',
          'status',
          'curriculumLocked',
          'certificateFee',
          firstLessonVideoAttribute('course'),
        ],
        include: [{ model: User, as: 'instructor', attributes: ['id', 'name'] }],
      },
      { model: CourseCertificate, as: 'certificate', attributes: ['id', 'certificateNumber', 'recipientName', 'completionDate', 'feeWaived', 'issuedAt'] },
    ],
    order: [['enrolledAt', 'DESC']],
  });
  const progress = await courseProgressFor(userId, enrollments.map((e) => e.courseId));
  const lastViewed = await sequelize.query(
    `SELECT DISTINCT ON (lp."courseId") lp."courseId", lp."lessonId"
       FROM lesson_progress lp WHERE lp."userId" = :userId
      ORDER BY lp."courseId", lp."lastViewedAt" DESC NULLS LAST`,
    { replacements: { userId }, type: QueryTypes.SELECT }
  );
  const lastMap = Object.fromEntries(lastViewed.map((r) => [r.courseId, r.lessonId]));

  const items = [];
  const paymentSummaries = await Promise.all(enrollments.map(async (enrollment) => {
    if (!enrollment.certificate) return null;
    return certificatePaymentSummary({
      certificateType: 'course',
      certificate: enrollment.certificate,
      userId,
      fee: enrollment.certificate.feeWaived || enrollment.learningMode === 'live' ? 0 : enrollment.course.certificateFee,
    });
  }));
  const paymentByEnrollment = new Map(enrollments.map((enrollment, index) => [enrollment.id, paymentSummaries[index]]));
  for (const e of enrollments) {
    if (e.status === 'cancelled') continue;
    const subscriptionAccess = await hasSubscriptionAccess(userId, e.learningMode === 'live' ? 'premium' : 'basic');
    const standaloneFee = e.learningMode === 'live' ? e.course.liveCourseFee : e.course.videoCourseFee;
    const freeAccess = e.paymentStatus === 'not_required' && Number(standaloneFee) <= 0;
    const p = e.learningMode === 'video'
      ? progress[e.courseId] || { totalLessons: 0, completedLessons: 0, progress: 0 }
      : { totalLessons: 0, completedLessons: 0, progress: 0 };
    let continueLessonId = lastMap[e.courseId] || null;
    if (!continueLessonId || p.progress === 100 || e.status === 'completed') {
      const lessons = await orderedLessons(e.courseId);
      const done = new Set(
        (await LessonProgress.findAll({ where: { userId, courseId: e.courseId, isCompleted: true }, attributes: ['lessonId'] })).map((x) => x.lessonId)
      );
      continueLessonId = (e.status === 'completed' ? lessons[0] : lessons.find((l) => !done.has(l.id)) || lessons[0])?.id || null;
    }
    items.push({
      enrollmentId: e.id,
      status: e.learningMode === 'live' ? e.status : p.totalLessons > 0 && p.progress === 100 ? 'completed' : 'active',
      enrolledAt: e.enrolledAt,
      completedAt: e.completedAt,
      course: {
        id: e.course.id,
        title: e.course.title,
        slug: e.course.slug,
        shortDescription: e.course.shortDescription,
        thumbnailUrl: e.course.thumbnailUrl,
        lessonThumbnailUrl: youtubeThumbnailUrl(e.course.firstLessonVideoUrl),
        category: e.course.category,
        level: e.course.level,
        isSample: e.course.isSample,
        curriculumLocked: e.course.curriculumLocked,
        certificateFee: e.course.certificateFee,
        videoCourseFee: e.course.videoCourseFee,
        liveCourseFee: e.course.liveCourseFee,
        instructor: e.course.instructor ? { id: e.course.instructor.id, name: e.course.instructor.name } : null,
      },
      certificate: e.certificate ? e.certificate.toJSON() : null,
      certificatePayment: e.certificate ? paymentByEnrollment.get(e.id) : null,
      learningMode: e.learningMode,
      batchStartDate: e.batchStartDate,
      paymentStatus: e.paymentStatus,
      accessActive: e.paymentStatus === 'approved' || subscriptionAccess || freeAccess,
      liveCoursePayment: e.paymentStatus === 'pending' && !subscriptionAccess
        ? await courseEnrollmentPaymentSummary(e, userId, e.courseFeeAmount)
        : null,
      liveSessions: e.learningMode === 'live' && (e.paymentStatus === 'approved' || subscriptionAccess || freeAccess)
        ? (await CourseLiveSession.findAll({
            where: {
              courseId: e.courseId,
              [Op.or]: [
                { batchStartDate: null },
                ...(e.batchStartDate ? [{ batchStartDate: e.batchStartDate }] : []),
              ],
            },
            order: [['startsAt', 'ASC']],
          })).map((session) => ({
            id: session.id,
            title: session.title,
            batchStartDate: session.batchStartDate,
            startsAt: session.startsAt,
            durationMinutes: session.durationMinutes,
            meetingUrl: session.meetingUrl,
          }))
        : [],
      completionVoucher: e.learningMode === 'live' && e.status === 'completed'
        ? await CourseCompletionVoucher.findOne({
            where: { courseEnrollmentId: e.id, userId },
            attributes: ['code', 'redeemedAt'],
          }).then((voucher) => voucher?.toJSON() || null)
        : null,
      ...p,
      remainingLessons: p.totalLessons - p.completedLessons,
      continueLessonId,
    });
  }
  return items;
}

export async function recentActivity(userId, limit = 8) {
  const rows = await LessonProgress.findAll({
    where: { userId },
    include: [
      { model: Lesson, as: 'lesson', attributes: ['id', 'title'] },
      { model: Course, as: 'course', attributes: ['id', 'title', 'slug'] },
    ],
    order: [['updatedAt', 'DESC']],
    limit,
  });
  return rows.map((r) => ({
    type: r.isCompleted ? 'lesson_completed' : 'lesson_viewed',
    at: r.isCompleted && r.completedAt ? r.completedAt : r.lastViewedAt || r.updatedAt,
    lesson: r.lesson && { id: r.lesson.id, title: r.lesson.title },
    course: r.course && { id: r.course.id, title: r.course.title, slug: r.course.slug },
  }));
}

export async function studentDashboard(user) {
  const courses = await enrolledCourses(user.id);
  const totals = courses.reduce(
    (acc, c) => ({ totalLessons: acc.totalLessons + c.totalLessons, completedLessons: acc.completedLessons + c.completedLessons }),
    { totalLessons: 0, completedLessons: 0 }
  );
  return {
    stats: {
      enrolledCourses: courses.length,
      completedCourses: courses.filter((c) => c.status === 'completed').length,
      completedLessons: totals.completedLessons,
      totalLessons: totals.totalLessons,
      overallProgress: totals.totalLessons ? Math.round((totals.completedLessons / totals.totalLessons) * 100) : 0,
    },
    courses: courses.slice(0, 4),
    recentActivity: await recentActivity(user.id, 6),
  };
}

export const studentCourses = (user) => enrolledCourses(user.id);

export async function studentProgress(user) {
  const courses = await enrolledCourses(user.id);
  const total = courses.reduce((a, c) => a + c.totalLessons, 0);
  const done = courses.reduce((a, c) => a + c.completedLessons, 0);
  return {
    overall: { completedLessons: done, totalLessons: total, remainingLessons: total - done, progress: total ? Math.round((done / total) * 100) : 0 },
    courses,
    recentActivity: await recentActivity(user.id, 15),
  };
}

export async function upsertReview(user, courseId, { rating, comment }) {
  const enrollment = await CourseEnrollment.findOne({ where: { userId: user.id, courseId } });
  if (!enrollment || enrollment.status === 'cancelled') throw forbidden('Only enrolled students can review this course.');
  const liveSubscriptionAccess = enrollment.learningMode === 'live' && await hasSubscriptionAccess(user.id, 'premium');
  const course = enrollment.learningMode === 'live'
    ? await Course.findByPk(courseId, { attributes: ['liveCourseFee'] })
    : null;
  const freeLiveAccess = enrollment.paymentStatus === 'not_required' && Number(course?.liveCourseFee) <= 0;
  if (enrollment.learningMode === 'live' && enrollment.paymentStatus !== 'approved' && !liveSubscriptionAccess && !freeLiveAccess) {
    throw forbidden('Approve your live-course payment before reviewing the course.');
  }
  const [review, created] = await Review.findOrCreate({ where: { userId: user.id, courseId }, defaults: { userId: user.id, courseId, rating, comment } });
  if (!created) await review.update({ rating, comment });
  return review;
}

export async function toggleWishlist(user, courseId) {
  const course = await Course.findOne({ where: { id: courseId, status: 'published' }, attributes: ['id'] });
  if (!course) throw notFound('Course not found.');
  const existing = await Wishlist.findOne({ where: { userId: user.id, courseId } });
  if (existing) {
    await existing.destroy();
    return { inWishlist: false };
  }
  await Wishlist.create({ userId: user.id, courseId });
  return { inWishlist: true };
}

export async function listWishlist(user) {
  const rows = await Wishlist.findAll({
    where: { userId: user.id },
    include: [{
      model: Course,
      as: 'course',
      where: { status: 'published' },
      attributes: { include: [firstLessonVideoAttribute('course')] },
      include: [{ model: User, as: 'instructor', attributes: ['id', 'name'] }],
    }],
    order: [['createdAt', 'DESC']],
  });
  return rows.map((w) => serializeCourseCard(w.course));
}
