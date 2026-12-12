import { DateTime, IANAZone } from 'luxon';
import { programPolicy } from './policy.js';

export const WEEKDAY_NAMES = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

export function isValidTimezone(tz) {
  return IANAZone.isValidZone(tz);
}

const toDate = (iso, zone) => DateTime.fromISO(String(iso).slice(0, 10), { zone });

function parseTime(hhmm) {
  const [h, m] = String(hhmm || '00:00').split(':').map((n) => Number.parseInt(n, 10));
  return { hour: Number.isFinite(h) ? h : 0, minute: Number.isFinite(m) ? m : 0 };
}

/** Start of the program (00:00 on startDate, program timezone) and end (23:59:59.999 on endDate). */
export function programBounds(program) {
  const { timezone } = programPolicy(program);
  return {
    start: toDate(program.startDate, timezone).startOf('day'),
    end: toDate(program.endDate, timezone).endOf('day'),
  };
}

export function hasProgramEnded(program, now = new Date()) {
  return DateTime.fromJSDate(now) > programBounds(program).end;
}

export function hasProgramStarted(program, now = new Date()) {
  return DateTime.fromJSDate(now) >= programBounds(program).start;
}

export function programDuration(program) {
  const { timezone } = programPolicy(program);
  const start = toDate(program.startDate, timezone);
  const endExclusive = toDate(program.endDate, timezone).plus({ days: 1 });
  const days = Math.max(1, Math.round(endExclusive.diff(start, 'days').days));
  const wholeMonths = Math.floor(endExclusive.diff(start, 'months').months);
  const monthAnchor = start.plus({ months: wholeMonths });
  const remainingDays = Math.max(0, Math.round(endExclusive.diff(monthAnchor, 'days').days));
  const nextMonthDays = Math.round(monthAnchor.plus({ months: 1 }).diff(monthAnchor, 'days').days);
  const months = Math.round((wholeMonths + remainingDays / nextMonthDays) * 10) / 10;
  const monthText = `${months} ${months === 1 ? 'month' : 'months'}`;
  return {
    days,
    months,
    label: months < 0.5 ? `${days} days` : `${days} days (about ${monthText})`,
  };
}

export function enrollmentPeriod(program, enrolledAt = new Date()) {
  const { timezone } = programPolicy(program);
  const start = DateTime.fromJSDate(enrolledAt, { zone: timezone }).startOf('day');
  const end = start.plus({ days: programDuration(program).days - 1 });
  return { startDate: start.toISODate(), endDate: end.toISODate() };
}

export function programForEnrollment(program, enrollment) {
  const value = program.get ? program.get({ plain: true }) : program;
  return { ...value, startDate: enrollment.startDate, endDate: enrollment.endDate };
}

function taskSlotScheduleForEnrollment(program, enrollment, task) {
  const { timezone, workingDays, schedule } = programPolicy(program);
  const personalStart = toDate(enrollment.startDate, timezone);
  const personalEnd = toDate(enrollment.endDate, timezone);
  let weekStart = personalStart.plus({ days: (task.weekNumber - 1) * 7 });
  if (weekStart > personalEnd) weekStart = personalEnd;
  const weekEnd = weekStart.plus({ days: 6 }) > personalEnd ? personalEnd : weekStart.plus({ days: 6 });
  const dates = [];
  for (let day = weekStart; day <= weekEnd; day = day.plus({ days: 1 })) {
    if (workingDays.includes(day.weekday)) dates.push(day);
  }
  const availableDates = dates.length ? dates : [weekStart];
  const slot = Math.min(3, Math.max(1, Number(task.slotNumber) || 1));
  const dateIndex = Math.round(((slot - 1) * (availableDates.length - 1)) / 2);
  const scheduled = availableDates[dateIndex];
  const release = parseTime(schedule.releaseTime);
  const due = weekEnd.set({ ...parseTime(schedule.dueTime), second: 59, millisecond: 0 });
  const dueAt = due <= scheduled.set({ ...release, second: 0, millisecond: 0 })
    ? weekEnd.endOf('day')
    : due;

  return {
    ...task,
    scheduledDate: scheduled.toISODate(),
    scheduledDay: scheduled.weekday,
    weekNumber: task.weekNumber,
    availableAt: scheduled.set({ ...release, second: 0, millisecond: 0 }).toUTC().toJSDate(),
    dueAt: dueAt.toUTC().toJSDate(),
  };
}

function enrollmentScheduleDate(program, enrollment, templateDate) {
  const { timezone } = programPolicy(program);
  const templateStart = toDate(program.startDate, timezone);
  const templateEnd = toDate(program.endDate, timezone);
  const personalStart = toDate(enrollment.startDate, timezone);
  const personalEnd = toDate(enrollment.endDate, timezone);
  const templateSpan = Math.max(1, templateEnd.diff(templateStart, 'days').days);
  const personalSpan = Math.max(0, personalEnd.diff(personalStart, 'days').days);
  const templateOffset = toDate(templateDate, timezone).diff(templateStart, 'days').days;
  // Keep each task's relative position while fitting it to the participant's three-month window.
  const personalOffset = Math.round((templateOffset / templateSpan) * personalSpan);
  return personalStart.plus({ days: personalOffset });
}

export function taskScheduleForEnrollment(program, enrollment, task) {
  const { timezone } = programPolicy(program);
  const value = task.get ? task.get({ plain: true }) : task;
  if (value.status !== 'archived' && value.slotNumber) {
    return taskSlotScheduleForEnrollment(program, enrollment, value);
  }
  const scheduled = enrollmentScheduleDate(program, enrollment, value.scheduledDate);
  const shiftDays = Math.round(scheduled.diff(toDate(value.scheduledDate, timezone), 'days').days);
  const end = toDate(enrollment.endDate, timezone).endOf('day');
  const shiftTime = (instant) => {
    let shifted = DateTime.fromJSDate(new Date(instant), { zone: timezone }).plus({ days: shiftDays });
    if (shifted > end) shifted = end;
    return shifted.toUTC().toJSDate();
  };
  let availableAt = shiftTime(value.availableAt);
  let dueAt = shiftTime(value.dueAt);
  if (dueAt <= availableAt) {
    availableAt = toDate(enrollment.endDate, timezone).startOf('day').toUTC().toJSDate();
    dueAt = end.toUTC().toJSDate();
  }
  const scheduledDate = scheduled > toDate(enrollment.endDate, timezone)
    ? enrollment.endDate
    : scheduled.toISODate();
  const personalProgram = programForEnrollment(program, enrollment);
  return {
    ...value,
    scheduledDate,
    scheduledDay: toDate(scheduledDate, timezone).weekday,
    weekNumber: weekNumberFor(personalProgram, scheduledDate),
    availableAt,
    dueAt,
  };
}

export function holidaysForEnrollment(program, enrollment, holidays = []) {
  return holidays.map((holiday) => ({
    ...holiday,
    date: enrollmentScheduleDate(program, enrollment, holiday.date).toISODate(),
  }));
}

/** 1-based week number relative to the program start date (week 1 = first 7 days). */
export function weekNumberFor(program, isoDate) {
  const { timezone } = programPolicy(program);
  const days = Math.floor(toDate(isoDate, timezone).diff(toDate(program.startDate, timezone), 'days').days);
  return Math.floor(days / 7) + 1;
}

export function totalWeeks(program) {
  return weekNumberFor(program, program.endDate);
}

/**
 * Lists every calendar day of the program with its working status, derived from the program's
 * actual dates (never "4 weeks per month"), configured working weekdays, holidays and timezone.
 */
export function programDays(program, holidays = []) {
  const { timezone, workingDays } = programPolicy(program);
  const holidayMap = new Map(holidays.map((h) => [String(h.date).slice(0, 10), h.name || 'Holiday']));
  const start = toDate(program.startDate, timezone);
  const end = toDate(program.endDate, timezone);
  const out = [];
  for (let d = start; d <= end; d = d.plus({ days: 1 })) {
    const date = d.toISODate();
    const weekday = d.weekday; // 1 = Monday .. 7 = Sunday
    const holiday = holidayMap.get(date);
    const isWorkingWeekday = workingDays.includes(weekday);
    out.push({
      date,
      weekday,
      weekdayName: WEEKDAY_NAMES[weekday],
      weekNumber: Math.floor(d.diff(start, 'days').days / 7) + 1,
      isWorkingDay: isWorkingWeekday && !holiday,
      dayType: holiday ? 'holiday' : isWorkingWeekday ? 'working' : 'day_off',
      holidayName: holiday || null,
    });
  }
  return out;
}

export function listWorkingDates(program, holidays = []) {
  return programDays(program, holidays).filter((d) => d.isWorkingDay);
}

export function isWorkingDate(program, isoDate, holidays = []) {
  const day = programDays(program, holidays).find((d) => d.date === String(isoDate).slice(0, 10));
  return Boolean(day?.isWorkingDay);
}

/** Resolve (weekNumber, ISO weekday) → calendar date within the program, or null if outside it. */
export function dateForWeekDay(program, weekNumber, weekday, holidays = []) {
  const days = programDays(program, holidays);
  return days.find((d) => d.weekNumber === weekNumber && d.weekday === weekday) || null;
}

/** Resolve a 1-based weekly slot to a representative working date in the program template. */
export function dateForWeekSlot(program, weekNumber, slotNumber, holidays = []) {
  if (![1, 2, 3].includes(Number(slotNumber))) return null;
  const dates = programDays(program, holidays).filter((day) => day.weekNumber === weekNumber && day.isWorkingDay);
  const availableDates = dates.length
    ? dates
    : programDays(program, holidays).filter((day) => day.weekNumber === weekNumber);
  if (!availableDates.length) return null;
  const index = Math.round(((Number(slotNumber) - 1) * (availableDates.length - 1)) / 2);
  return availableDates[index];
}

/** Calendar for one program week (always 7 consecutive days, including days outside the program). */
export function weekCalendar(program, weekNumber, holidays = []) {
  const { timezone } = programPolicy(program);
  const days = programDays(program, holidays);
  const first = toDate(program.startDate, timezone).plus({ days: (weekNumber - 1) * 7 });
  const out = [];
  for (let i = 0; i < 7; i += 1) {
    const date = first.plus({ days: i }).toISODate();
    const day = days.find((d) => d.date === date);
    out.push(
      day || {
        date,
        weekday: first.plus({ days: i }).weekday,
        weekdayName: WEEKDAY_NAMES[first.plus({ days: i }).weekday],
        weekNumber,
        isWorkingDay: false,
        dayType: 'outside_program',
        holidayName: null,
      }
    );
  }
  return out;
}

/**
 * Release and due instants for a task scheduled on a working date, in the program timezone.
 * Explicit overrides (ISO datetimes) win when supplied by an admin.
 */
export function computeTaskTimes(program, isoDate, { availableAt, dueAt } = {}) {
  const { timezone, schedule } = programPolicy(program);
  const day = toDate(isoDate, timezone);
  const release = parseTime(schedule.releaseTime);
  const due = parseTime(schedule.dueTime);
  const available = availableAt ? DateTime.fromISO(availableAt, { zone: timezone }) : day.set({ ...release, second: 0, millisecond: 0 });
  const dueTime = dueAt
    ? DateTime.fromISO(dueAt, { zone: timezone })
    : day.plus({ days: Number(schedule.dueOffsetDays) || 0 }).set({ ...due, second: 59, millisecond: 0 });
  return { availableAt: available.toUTC().toJSDate(), dueAt: dueTime.toUTC().toJSDate() };
}

/** Current program week for "today" (clamped to the program range). */
export function currentWeekNumber(program, now = new Date()) {
  const { timezone } = programPolicy(program);
  const today = DateTime.fromJSDate(now, { zone: timezone }).toISODate();
  const { start, end } = programBounds(program);
  if (DateTime.fromJSDate(now) < start) return 1;
  if (DateTime.fromJSDate(now) > end) return totalWeeks(program);
  return weekNumberFor(program, today);
}

export function todayInProgram(program, now = new Date()) {
  return DateTime.fromJSDate(now, { zone: programPolicy(program).timezone }).toISODate();
}
