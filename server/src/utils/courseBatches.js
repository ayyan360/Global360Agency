import { DateTime } from 'luxon';

export const COURSE_BATCH_TIMEZONE = 'Asia/Karachi';

export function nextCourseBatchStartDate(now = new Date()) {
  const today = DateTime.fromJSDate(now, { zone: 'utc' }).setZone(COURSE_BATCH_TIMEZONE).startOf('day');
  const batchStart = today.day <= 15
    ? today.set({ day: 16 })
    : today.plus({ months: 1 }).startOf('month');
  return batchStart.toISODate();
}

export function todayInCourseBatchTimezone(now = new Date()) {
  return DateTime.fromJSDate(now, { zone: 'utc' }).setZone(COURSE_BATCH_TIMEZONE).toISODate();
}

export function isCourseBatchStartDate(date) {
  const parsed = DateTime.fromISO(date, { zone: COURSE_BATCH_TIMEZONE });
  return parsed.isValid && parsed.toISODate() === date && [1, 16].includes(parsed.day);
}
