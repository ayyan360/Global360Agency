export async function up({ context: { queryInterface, Sequelize } }) {
  const { DataTypes } = Sequelize;
  await queryInterface.addColumn('courses', 'videoCourseFee', {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 0,
  });
  await queryInterface.addColumn('internship_programs', 'accessFee', {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 0,
  });
  await queryInterface.addColumn('course_certificates', 'feeWaived', {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false,
  });
  await queryInterface.addColumn('internship_certificates', 'feeWaived', {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false,
  });
  await queryInterface.sequelize.query(`
    UPDATE internship_programs
    SET description = replace(description, 'with no application or participation fee', 'available through an active Standard or Premium subscription, or a standalone internship pass')
    WHERE description LIKE '%with no application or participation fee%';
  `);

  await queryInterface.createTable('subscriptions', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false, defaultValue: Sequelize.UUIDV4 },
    userId: { type: DataTypes.UUID, allowNull: false, references: { model: 'users', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'CASCADE' },
    plan: { type: DataTypes.ENUM('basic', 'standard', 'premium'), allowNull: false },
    status: { type: DataTypes.ENUM('pending', 'active', 'expired', 'rejected'), allowNull: false, defaultValue: 'pending' },
    feeAmount: { type: DataTypes.INTEGER, allowNull: false },
    startsAt: { type: DataTypes.DATE },
    endsAt: { type: DataTypes.DATE },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: Sequelize.fn('now') },
    updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: Sequelize.fn('now') },
  });
  await queryInterface.addIndex('subscriptions', ['userId', 'status', 'endsAt']);

  await queryInterface.addColumn('certificate_payment_requests', 'subscriptionId', {
    type: DataTypes.UUID,
    references: { model: 'subscriptions', key: 'id' },
    onUpdate: 'CASCADE',
    onDelete: 'CASCADE',
  });
  await queryInterface.addColumn('certificate_payment_requests', 'internshipProgramId', {
    type: DataTypes.UUID,
    references: { model: 'internship_programs', key: 'id' },
    onUpdate: 'CASCADE',
    onDelete: 'CASCADE',
  });
  await queryInterface.sequelize.query(`
    ALTER TABLE certificate_payment_requests DROP CONSTRAINT certificate_payment_request_target_check;
    ALTER TYPE enum_certificate_payment_requests_paymentPurpose RENAME TO enum_certificate_payment_requests_paymentPurpose_old;
    CREATE TYPE enum_certificate_payment_requests_paymentPurpose AS ENUM ('certificate', 'course_enrollment', 'subscription', 'internship_access');
    ALTER TABLE certificate_payment_requests ALTER COLUMN "paymentPurpose" DROP DEFAULT;
    ALTER TABLE certificate_payment_requests ALTER COLUMN "paymentPurpose" TYPE enum_certificate_payment_requests_paymentPurpose USING "paymentPurpose"::text::enum_certificate_payment_requests_paymentPurpose;
    ALTER TABLE certificate_payment_requests ALTER COLUMN "paymentPurpose" SET DEFAULT 'certificate';
    DROP TYPE enum_certificate_payment_requests_paymentPurpose_old;
    ALTER TABLE certificate_payment_requests ADD CONSTRAINT certificate_payment_request_target_check CHECK (
      ("paymentPurpose" = 'certificate' AND (
        ("certificateType" = 'course' AND "courseCertificateId" IS NOT NULL AND "internshipCertificateId" IS NULL AND "courseEnrollmentId" IS NULL AND "subscriptionId" IS NULL AND "internshipProgramId" IS NULL)
        OR ("certificateType" = 'internship' AND "internshipCertificateId" IS NOT NULL AND "courseCertificateId" IS NULL AND "courseEnrollmentId" IS NULL AND "subscriptionId" IS NULL AND "internshipProgramId" IS NULL)
      ))
      OR ("paymentPurpose" = 'course_enrollment' AND "certificateType" = 'course' AND "courseEnrollmentId" IS NOT NULL AND "courseCertificateId" IS NULL AND "internshipCertificateId" IS NULL AND "subscriptionId" IS NULL AND "internshipProgramId" IS NULL)
      OR ("paymentPurpose" = 'subscription' AND "subscriptionId" IS NOT NULL AND "courseCertificateId" IS NULL AND "internshipCertificateId" IS NULL AND "courseEnrollmentId" IS NULL AND "internshipProgramId" IS NULL)
      OR ("paymentPurpose" = 'internship_access' AND "certificateType" = 'internship' AND "internshipProgramId" IS NOT NULL AND "courseCertificateId" IS NULL AND "internshipCertificateId" IS NULL AND "courseEnrollmentId" IS NULL AND "subscriptionId" IS NULL)
    );
    ALTER TABLE courses ADD CONSTRAINT courses_video_course_fee_nonnegative CHECK ("videoCourseFee" >= 0);
    ALTER TABLE internship_programs ADD CONSTRAINT internship_programs_access_fee_nonnegative CHECK ("accessFee" >= 0);
  `);
  await queryInterface.addIndex('certificate_payment_requests', ['subscriptionId'], {
    unique: true,
    name: 'certificate_payment_subscription_unique',
  });
  await queryInterface.addIndex('certificate_payment_requests', ['userId', 'internshipProgramId'], {
    unique: true,
    name: 'internship_access_payment_user_program_unique',
  });
}

export async function down({ context: { queryInterface } }) {
  await queryInterface.removeIndex('certificate_payment_requests', 'internship_access_payment_user_program_unique');
  await queryInterface.removeIndex('certificate_payment_requests', 'certificate_payment_subscription_unique');
  await queryInterface.sequelize.query(`
    UPDATE internship_programs
    SET description = replace(description, 'available through an active Standard or Premium subscription, or a standalone internship pass', 'with no application or participation fee')
    WHERE description LIKE '%available through an active Standard or Premium subscription, or a standalone internship pass%';
  `);
  await queryInterface.sequelize.query(`
    ALTER TABLE certificate_payment_requests DROP CONSTRAINT certificate_payment_request_target_check;
    ALTER TYPE enum_certificate_payment_requests_paymentPurpose RENAME TO enum_certificate_payment_requests_paymentPurpose_new;
    CREATE TYPE enum_certificate_payment_requests_paymentPurpose AS ENUM ('certificate', 'course_enrollment');
    ALTER TABLE certificate_payment_requests ALTER COLUMN "paymentPurpose" DROP DEFAULT;
    ALTER TABLE certificate_payment_requests ALTER COLUMN "paymentPurpose" TYPE enum_certificate_payment_requests_paymentPurpose USING "paymentPurpose"::text::enum_certificate_payment_requests_paymentPurpose;
    ALTER TABLE certificate_payment_requests ALTER COLUMN "paymentPurpose" SET DEFAULT 'certificate';
    DROP TYPE enum_certificate_payment_requests_paymentPurpose_new;
    ALTER TABLE certificate_payment_requests ADD CONSTRAINT certificate_payment_request_target_check CHECK (
      ("paymentPurpose" = 'certificate' AND (
        ("certificateType" = 'course' AND "courseCertificateId" IS NOT NULL AND "internshipCertificateId" IS NULL AND "courseEnrollmentId" IS NULL)
        OR ("certificateType" = 'internship' AND "internshipCertificateId" IS NOT NULL AND "courseCertificateId" IS NULL AND "courseEnrollmentId" IS NULL)
      ))
      OR ("paymentPurpose" = 'course_enrollment' AND "certificateType" = 'course' AND "courseEnrollmentId" IS NOT NULL AND "courseCertificateId" IS NULL AND "internshipCertificateId" IS NULL)
    );
    ALTER TABLE courses DROP CONSTRAINT courses_video_course_fee_nonnegative;
    ALTER TABLE internship_programs DROP CONSTRAINT internship_programs_access_fee_nonnegative;
  `);
  await queryInterface.removeColumn('certificate_payment_requests', 'internshipProgramId');
  await queryInterface.removeColumn('certificate_payment_requests', 'subscriptionId');
  await queryInterface.dropTable('subscriptions');
  await queryInterface.removeColumn('internship_programs', 'accessFee');
  await queryInterface.removeColumn('courses', 'videoCourseFee');
  await queryInterface.removeColumn('internship_certificates', 'feeWaived');
  await queryInterface.removeColumn('course_certificates', 'feeWaived');
  await queryInterface.sequelize.query(`
    DROP TYPE IF EXISTS enum_subscriptions_status;
    DROP TYPE IF EXISTS enum_subscriptions_plan;
  `);
}
