export async function up({ context: { queryInterface, Sequelize } }) {
  await queryInterface.addColumn('course_enrollments', 'courseFeeAmount', {
    type: Sequelize.DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 0,
  });
  await queryInterface.sequelize.query(`
    ALTER TABLE course_enrollments ADD CONSTRAINT course_enrollment_fee_nonnegative CHECK ("courseFeeAmount" >= 0);
  `);
}

export async function down({ context: { queryInterface } }) {
  await queryInterface.sequelize.query(`
    ALTER TABLE course_enrollments DROP CONSTRAINT course_enrollment_fee_nonnegative;
  `);
  await queryInterface.removeColumn('course_enrollments', 'courseFeeAmount');
}
