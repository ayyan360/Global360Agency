export async function up({ context: { queryInterface } }) {
  await queryInterface.sequelize.query(`
    UPDATE subscriptions
    SET status = 'expired'
    WHERE status = 'active'
      AND ("startsAt" IS NULL OR "startsAt" > CURRENT_TIMESTAMP OR "endsAt" IS NULL OR "endsAt" <= CURRENT_TIMESTAMP);
    CREATE UNIQUE INDEX subscriptions_one_open_per_user_idx
      ON subscriptions ("userId")
      WHERE status IN ('pending', 'active');
  `);
}

export async function down({ context: { queryInterface } }) {
  await queryInterface.sequelize.query('DROP INDEX IF EXISTS subscriptions_one_open_per_user_idx;');
}
