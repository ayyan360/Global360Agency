export async function up({ context: { queryInterface, Sequelize } }) {
  await queryInterface.addColumn('internship_programs', 'submissionsLocked', {
    type: Sequelize.DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false,
  });
}

export async function down({ context: { queryInterface } }) {
  await queryInterface.removeColumn('internship_programs', 'submissionsLocked');
}
