export async function up({ context: { queryInterface, Sequelize } }) {
  const { DataTypes } = Sequelize;
  await queryInterface.addColumn('courses', 'liveCourseFee', {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 0,
  });
  await queryInterface.sequelize.query(`
    CREATE TYPE enum_course_enrollments_learningMode AS ENUM ('video', 'live');
    CREATE TYPE enum_course_enrollments_paymentStatus AS ENUM ('not_required', 'pending', 'approved');
    CREATE TYPE enum_certificate_payment_requests_paymentPurpose AS ENUM ('certificate', 'course_enrollment');
  `);
  await queryInterface.addColumn('course_enrollments', 'learningMode', {
    type: 'enum_course_enrollments_learningMode',
    allowNull: false,
    defaultValue: 'video',
  });
  await queryInterface.addColumn('course_enrollments', 'paymentStatus', {
    type: 'enum_course_enrollments_paymentStatus',
    allowNull: false,
    defaultValue: 'not_required',
  });
  await queryInterface.addColumn('certificate_payment_requests', 'paymentPurpose', {
    type: 'enum_certificate_payment_requests_paymentPurpose',
    allowNull: false,
    defaultValue: 'certificate',
  });
  await queryInterface.addColumn('certificate_payment_requests', 'courseEnrollmentId', {
    type: DataTypes.UUID,
    references: { model: 'course_enrollments', key: 'id' },
    onUpdate: 'CASCADE',
    onDelete: 'CASCADE',
  });
  await queryInterface.sequelize.query(`
    ALTER TABLE certificate_payment_requests DROP CONSTRAINT certificate_payment_request_target_check;
    ALTER TABLE certificate_payment_requests ADD CONSTRAINT certificate_payment_request_target_check CHECK (
      ("paymentPurpose" = 'certificate' AND (
        ("certificateType" = 'course' AND "courseCertificateId" IS NOT NULL AND "internshipCertificateId" IS NULL AND "courseEnrollmentId" IS NULL)
        OR ("certificateType" = 'internship' AND "internshipCertificateId" IS NOT NULL AND "courseCertificateId" IS NULL AND "courseEnrollmentId" IS NULL)
      ))
      OR ("paymentPurpose" = 'course_enrollment' AND "certificateType" = 'course' AND "courseEnrollmentId" IS NOT NULL AND "courseCertificateId" IS NULL AND "internshipCertificateId" IS NULL)
    );
    ALTER TABLE courses ADD CONSTRAINT courses_live_course_fee_nonnegative CHECK ("liveCourseFee" >= 0);
  `);
  await queryInterface.addIndex('certificate_payment_requests', ['courseEnrollmentId'], {
    unique: true,
    name: 'certificate_payment_course_enrollment_unique',
  });
  await queryInterface.createTable('course_live_sessions', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false, defaultValue: Sequelize.UUIDV4 },
    courseId: { type: DataTypes.UUID, allowNull: false, references: { model: 'courses', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'CASCADE' },
    title: { type: DataTypes.STRING(160), allowNull: false },
    startsAt: { type: DataTypes.DATE, allowNull: false },
    durationMinutes: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 60 },
    meetingUrl: { type: DataTypes.STRING(500), allowNull: false },
    position: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: Sequelize.fn('now') },
    updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: Sequelize.fn('now') },
  });
  await queryInterface.addIndex('course_live_sessions', ['courseId', 'startsAt']);
  await queryInterface.createTable('course_completion_vouchers', {
    id: { type: DataTypes.UUID, primaryKey: true, allowNull: false, defaultValue: Sequelize.UUIDV4 },
    courseEnrollmentId: { type: DataTypes.UUID, allowNull: false, unique: true, references: { model: 'course_enrollments', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'CASCADE' },
    userId: { type: DataTypes.UUID, allowNull: false, references: { model: 'users', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'CASCADE' },
    code: { type: DataTypes.STRING(32), allowNull: false, unique: true },
    redeemedAt: { type: DataTypes.DATE },
    internshipCertificateId: { type: DataTypes.UUID, unique: true, references: { model: 'internship_certificates', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'SET NULL' },
    createdAt: { type: DataTypes.DATE, allowNull: false, defaultValue: Sequelize.fn('now') },
    updatedAt: { type: DataTypes.DATE, allowNull: false, defaultValue: Sequelize.fn('now') },
  });
}

export async function down({ context: { queryInterface } }) {
  await queryInterface.dropTable('course_completion_vouchers');
  await queryInterface.dropTable('course_live_sessions');
  await queryInterface.removeIndex('certificate_payment_requests', 'certificate_payment_course_enrollment_unique');
  await queryInterface.sequelize.query(`
    ALTER TABLE certificate_payment_requests DROP CONSTRAINT certificate_payment_request_target_check;
    ALTER TABLE certificate_payment_requests ADD CONSTRAINT certificate_payment_request_target_check CHECK (
      ("certificateType" = 'course' AND "courseCertificateId" IS NOT NULL AND "internshipCertificateId" IS NULL)
      OR ("certificateType" = 'internship' AND "internshipCertificateId" IS NOT NULL AND "courseCertificateId" IS NULL)
    );
    ALTER TABLE courses DROP CONSTRAINT courses_live_course_fee_nonnegative;
  `);
  await queryInterface.removeColumn('certificate_payment_requests', 'courseEnrollmentId');
  await queryInterface.removeColumn('certificate_payment_requests', 'paymentPurpose');
  await queryInterface.removeColumn('course_enrollments', 'paymentStatus');
  await queryInterface.removeColumn('course_enrollments', 'learningMode');
  await queryInterface.removeColumn('courses', 'liveCourseFee');
  await queryInterface.sequelize.query(`
    DROP TYPE enum_certificate_payment_requests_paymentPurpose;
    DROP TYPE enum_course_enrollments_paymentStatus;
    DROP TYPE enum_course_enrollments_learningMode;
  `);
}
