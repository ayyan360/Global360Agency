const PREVIOUS_COPY = 'available through an active Standard or Premium subscription, or a standalone internship pass';
const UPDATED_COPY = 'free when no access fee is set, included with Standard or Premium, or available through a standalone pass when a fee applies';

export async function up({ context: { queryInterface } }) {
  await queryInterface.sequelize.query(`
    UPDATE internship_programs
    SET description = replace(description, '${PREVIOUS_COPY}', '${UPDATED_COPY}')
    WHERE description LIKE '%${PREVIOUS_COPY}%';
  `);
}

export async function down({ context: { queryInterface } }) {
  await queryInterface.sequelize.query(`
    UPDATE internship_programs
    SET description = replace(description, '${UPDATED_COPY}', '${PREVIOUS_COPY}')
    WHERE description LIKE '%${UPDATED_COPY}%';
  `);
}
