export async function up({ context: { queryInterface, Sequelize } }) {
  await queryInterface.createTable('internship_enrollment_duration_migration_backup', {
    enrollmentId: { type: Sequelize.DataTypes.UUID, primaryKey: true },
    previousEndDate: { type: Sequelize.DataTypes.DATEONLY, allowNull: false },
  });
  await queryInterface.sequelize.query(
    `INSERT INTO internship_enrollment_duration_migration_backup ("enrollmentId", "previousEndDate")
      SELECT e.id, e."endDate"
      FROM internship_enrollments e
      WHERE e.status IN ('approved', 'in_progress', 'suspended')`
  );
  await queryInterface.sequelize.query(
    `UPDATE internship_enrollments e
      SET "endDate" = e."startDate" + (p."endDate" - p."startDate")
      FROM internship_programs p
      WHERE p.id = e."programId"
        AND e.status IN ('approved', 'in_progress', 'suspended')`
  );
}

export async function down({ context: { queryInterface } }) {
  await queryInterface.sequelize.query(
    `UPDATE internship_enrollments e
      SET "endDate" = backup."previousEndDate"
      FROM internship_enrollment_duration_migration_backup backup
      WHERE backup."enrollmentId" = e.id`
  );
  await queryInterface.dropTable('internship_enrollment_duration_migration_backup');
}
