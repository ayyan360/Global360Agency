import { DateTime } from 'luxon';

export async function up({ context: { queryInterface, Sequelize } }) {
  const enrollments = await queryInterface.sequelize.query(
    `SELECT e.id, e."enrolledAt", p.timezone
      FROM internship_enrollments e
      JOIN internship_programs p ON p.id = e."programId"
      WHERE e.status IN ('approved', 'in_progress', 'suspended')`,
    { type: Sequelize.QueryTypes.SELECT }
  );

  for (const enrollment of enrollments) {
    const start = DateTime.fromJSDate(enrollment.enrolledAt, { zone: enrollment.timezone }).startOf('day');
    const startDate = start.toISODate();
    const endDate = start.plus({ months: 3 }).minus({ days: 1 }).toISODate();
    await queryInterface.sequelize.query(
      `UPDATE internship_enrollments
        SET "startDate" = :startDate, "endDate" = :endDate
        WHERE id = :id`,
      { replacements: { id: enrollment.id, startDate, endDate } }
    );
  }
}

export async function down({ context: { queryInterface } }) {
  await queryInterface.sequelize.query(
    `UPDATE internship_enrollments e
      SET "startDate" = p."startDate", "endDate" = p."endDate"
      FROM internship_programs p
      WHERE p.id = e."programId"
        AND e.status IN ('approved', 'in_progress', 'suspended')`
  );
}
