export async function up({ context: { queryInterface, Sequelize } }) {
  await queryInterface.addColumn('course_enrollments', 'batchStartDate', {
    type: Sequelize.DataTypes.DATEONLY,
    allowNull: true,
  });
  await queryInterface.addColumn('course_live_sessions', 'batchStartDate', {
    type: Sequelize.DataTypes.DATEONLY,
    allowNull: true,
  });
  await queryInterface.sequelize.query(`
    ALTER TABLE course_enrollments
      ADD CONSTRAINT course_enrollments_batch_start_day_check
      CHECK ("batchStartDate" IS NULL OR EXTRACT(DAY FROM "batchStartDate") IN (1, 16));
    ALTER TABLE course_live_sessions
      ADD CONSTRAINT course_live_sessions_batch_start_day_check
      CHECK ("batchStartDate" IS NULL OR EXTRACT(DAY FROM "batchStartDate") IN (1, 16));
  `);
  await queryInterface.sequelize.query(`
    WITH local_today AS (
      SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Karachi')::date AS today
    )
    UPDATE course_enrollments
    SET "batchStartDate" = CASE
      WHEN EXTRACT(DAY FROM local_today.today) <= 15
        THEN date_trunc('month', local_today.today)::date + 15
      ELSE (date_trunc('month', local_today.today) + INTERVAL '1 month')::date
    END
    FROM local_today
    WHERE course_enrollments."learningMode" = 'live'
      AND course_enrollments.status = 'active'
      AND course_enrollments."batchStartDate" IS NULL;
  `);
  await queryInterface.addIndex('course_live_sessions', ['courseId', 'batchStartDate', 'startsAt'], {
    name: 'course_live_sessions_batch_schedule_idx',
  });
}

export async function down({ context: { queryInterface } }) {
  await queryInterface.removeIndex('course_live_sessions', 'course_live_sessions_batch_schedule_idx');
  await queryInterface.sequelize.query(`
    ALTER TABLE course_live_sessions DROP CONSTRAINT course_live_sessions_batch_start_day_check;
    ALTER TABLE course_enrollments DROP CONSTRAINT course_enrollments_batch_start_day_check;
  `);
  await queryInterface.removeColumn('course_live_sessions', 'batchStartDate');
  await queryInterface.removeColumn('course_enrollments', 'batchStartDate');
}
