export async function up({ context: { queryInterface, Sequelize } }) {
  await queryInterface.createTable('internship_task_slot_migration_backup', {
    taskId: { type: Sequelize.DataTypes.UUID, primaryKey: true },
    previousStatus: { type: Sequelize.DataTypes.STRING(20), allowNull: false },
  });
  await queryInterface.sequelize.query(
    `INSERT INTO internship_task_slot_migration_backup ("taskId", "previousStatus")
      SELECT id, status::text FROM internship_tasks`
  );
  await queryInterface.addColumn('internship_tasks', 'slotNumber', {
    type: Sequelize.DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 1,
  });
  await queryInterface.sequelize.query(
    `UPDATE internship_tasks SET status = 'archived'`
  );
  await queryInterface.sequelize.query(
    `ALTER TABLE internship_tasks ALTER COLUMN "slotNumber" DROP DEFAULT`
  );
  await queryInterface.sequelize.query(
    `ALTER TABLE internship_tasks
      ADD CONSTRAINT internship_tasks_slot_number_check
      CHECK ("slotNumber" BETWEEN 1 AND 3)`
  );
  await queryInterface.sequelize.query(
    `CREATE UNIQUE INDEX internship_tasks_program_week_slot_active
      ON internship_tasks ("programId", "weekNumber", "slotNumber")
      WHERE status <> 'archived'`
  );
}

export async function down({ context: { queryInterface } }) {
  await queryInterface.sequelize.query('DROP INDEX IF EXISTS internship_tasks_program_week_slot_active');
  await queryInterface.sequelize.query(
    `DO $$
    BEGIN
      IF to_regclass('public.internship_task_slot_migration_backup') IS NOT NULL THEN
        UPDATE internship_tasks AS task
          SET status = backup."previousStatus"::"enum_internship_tasks_status"
          FROM internship_task_slot_migration_backup AS backup
          WHERE task.id = backup."taskId";
        DROP TABLE internship_task_slot_migration_backup;
      END IF;
    END $$`
  );
  await queryInterface.sequelize.query(
    'ALTER TABLE internship_tasks DROP CONSTRAINT IF EXISTS internship_tasks_slot_number_check'
  );
  await queryInterface.removeColumn('internship_tasks', 'slotNumber');
}
