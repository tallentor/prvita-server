-- CreateTable
CREATE TABLE `users` (
    `id` CHAR(36) NOT NULL,
    `email` VARCHAR(191) NOT NULL,
    `passwordHash` VARCHAR(255) NULL,
    `role` ENUM('PHYSIOTHERAPIST', 'CONSULTANT', 'PATIENT') NOT NULL,
    `status` ENUM('INVITED', 'ACTIVE', 'SUSPENDED', 'DEACTIVATED') NOT NULL DEFAULT 'INVITED',
    `displayName` VARCHAR(160) NOT NULL,
    `phone` VARCHAR(32) NULL,
    `emailVerifiedAt` DATETIME(3) NULL,
    `passwordChangedAt` DATETIME(3) NULL,
    `lastLoginAt` DATETIME(3) NULL,
    `failedLoginCount` INTEGER UNSIGNED NOT NULL DEFAULT 0,
    `lockedUntil` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    `deactivatedAt` DATETIME(3) NULL,

    UNIQUE INDEX `users_email_key`(`email`),
    INDEX `users_role_status_idx`(`role`, `status`),
    INDEX `users_status_deactivatedAt_idx`(`status`, `deactivatedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `patient_profiles` (
    `userId` CHAR(36) NOT NULL,
    `dateOfBirth` DATE NULL,
    `preferredName` VARCHAR(120) NULL,
    `gender` VARCHAR(80) NULL,
    `addressLine1` VARCHAR(191) NULL,
    `addressLine2` VARCHAR(191) NULL,
    `city` VARCHAR(120) NULL,
    `emergencyContactName` VARCHAR(160) NULL,
    `emergencyContactPhone` VARCHAR(32) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `consultant_profiles` (
    `userId` CHAR(36) NOT NULL,
    `professionalTitle` VARCHAR(120) NULL,
    `specialty` VARCHAR(160) NULL,
    `registrationNumber` VARCHAR(100) NULL,
    `organization` VARCHAR(191) NULL,
    `workPhone` VARCHAR(32) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `consultant_profiles_registrationNumber_key`(`registrationNumber`),
    PRIMARY KEY (`userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `auth_sessions` (
    `id` CHAR(36) NOT NULL,
    `userId` CHAR(36) NOT NULL,
    `tokenHash` CHAR(64) NOT NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `lastSeenAt` DATETIME(3) NULL,
    `revokedAt` DATETIME(3) NULL,
    `ipAddress` VARCHAR(45) NULL,
    `userAgent` VARCHAR(512) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `auth_sessions_tokenHash_key`(`tokenHash`),
    INDEX `auth_sessions_userId_revokedAt_expiresAt_idx`(`userId`, `revokedAt`, `expiresAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `password_reset_tokens` (
    `id` CHAR(36) NOT NULL,
    `userId` CHAR(36) NOT NULL,
    `tokenHash` CHAR(64) NOT NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `usedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `password_reset_tokens_tokenHash_key`(`tokenHash`),
    INDEX `password_reset_tokens_userId_expiresAt_usedAt_idx`(`userId`, `expiresAt`, `usedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `consultant_patient_assignments` (
    `id` CHAR(36) NOT NULL,
    `consultantId` CHAR(36) NOT NULL,
    `patientId` CHAR(36) NOT NULL,
    `assignedById` CHAR(36) NOT NULL,
    `status` ENUM('ACTIVE', 'REVOKED') NOT NULL DEFAULT 'ACTIVE',
    `assignedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `revokedAt` DATETIME(3) NULL,
    `notes` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `consultant_patient_assignments_patientId_status_idx`(`patientId`, `status`),
    INDEX `consultant_patient_assignments_consultantId_status_idx`(`consultantId`, `status`),
    UNIQUE INDEX `consultant_patient_assignments_consultantId_patientId_key`(`consultantId`, `patientId`),
    UNIQUE INDEX `consultant_patient_assignments_id_patientId_key`(`id`, `patientId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `clinical_assessments` (
    `id` CHAR(36) NOT NULL,
    `patientId` CHAR(36) NOT NULL,
    `authorId` CHAR(36) NOT NULL,
    `publishedById` CHAR(36) NULL,
    `title` VARCHAR(191) NOT NULL,
    `assessmentDate` DATETIME(3) NOT NULL,
    `status` ENUM('DRAFT', 'FINALIZED', 'ARCHIVED') NOT NULL DEFAULT 'DRAFT',
    `subjective` LONGTEXT NULL,
    `objective` LONGTEXT NULL,
    `clinicalImpression` LONGTEXT NULL,
    `goals` LONGTEXT NULL,
    `treatmentPlan` LONGTEXT NULL,
    `painScore` TINYINT UNSIGNED NULL,
    `patientPublicationStatus` ENUM('DRAFT', 'PUBLISHED', 'ARCHIVED') NOT NULL DEFAULT 'DRAFT',
    `publishedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    `archivedAt` DATETIME(3) NULL,

    INDEX `clinical_assessments_patientId_status_assessmentDate_idx`(`patientId`, `status`, `assessmentDate`),
    INDEX `clinical_assessments_patientId_patientPublicationStatus_publ_idx`(`patientId`, `patientPublicationStatus`, `publishedAt`),
    INDEX `clinical_assessments_authorId_assessmentDate_idx`(`authorId`, `assessmentDate`),
    UNIQUE INDEX `clinical_assessments_id_patientId_key`(`id`, `patientId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `assessment_shares` (
    `id` CHAR(36) NOT NULL,
    `assessmentId` CHAR(36) NOT NULL,
    `patientId` CHAR(36) NOT NULL,
    `consultantId` CHAR(36) NOT NULL,
    `grantedById` CHAR(36) NOT NULL,
    `revokedById` CHAR(36) NULL,
    `sharedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `revokedAt` DATETIME(3) NULL,
    `expiresAt` DATETIME(3) NULL,

    INDEX `assessment_shares_consultantId_revokedAt_expiresAt_idx`(`consultantId`, `revokedAt`, `expiresAt`),
    INDEX `assessment_shares_patientId_assessmentId_idx`(`patientId`, `assessmentId`),
    UNIQUE INDEX `assessment_shares_assessmentId_consultantId_key`(`assessmentId`, `consultantId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `progress_reports` (
    `id` CHAR(36) NOT NULL,
    `patientId` CHAR(36) NOT NULL,
    `authorId` CHAR(36) NOT NULL,
    `publishedById` CHAR(36) NULL,
    `title` VARCHAR(191) NOT NULL,
    `summary` LONGTEXT NULL,
    `reportingPeriodStart` DATE NULL,
    `reportingPeriodEnd` DATE NULL,
    `status` ENUM('DRAFT', 'FINALIZED', 'ARCHIVED') NOT NULL DEFAULT 'DRAFT',
    `patientPublicationStatus` ENUM('DRAFT', 'PUBLISHED', 'ARCHIVED') NOT NULL DEFAULT 'DRAFT',
    `publishedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    `archivedAt` DATETIME(3) NULL,

    INDEX `progress_reports_patientId_status_createdAt_idx`(`patientId`, `status`, `createdAt`),
    INDEX `progress_reports_patientId_patientPublicationStatus_publishe_idx`(`patientId`, `patientPublicationStatus`, `publishedAt`),
    INDEX `progress_reports_authorId_createdAt_idx`(`authorId`, `createdAt`),
    UNIQUE INDEX `progress_reports_id_patientId_key`(`id`, `patientId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `progress_report_shares` (
    `id` CHAR(36) NOT NULL,
    `progressReportId` CHAR(36) NOT NULL,
    `patientId` CHAR(36) NOT NULL,
    `consultantId` CHAR(36) NOT NULL,
    `grantedById` CHAR(36) NOT NULL,
    `revokedById` CHAR(36) NULL,
    `sharedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `revokedAt` DATETIME(3) NULL,
    `expiresAt` DATETIME(3) NULL,

    INDEX `progress_report_shares_consultantId_revokedAt_expiresAt_idx`(`consultantId`, `revokedAt`, `expiresAt`),
    INDEX `progress_report_shares_patientId_progressReportId_idx`(`patientId`, `progressReportId`),
    UNIQUE INDEX `progress_report_shares_progressReportId_consultantId_key`(`progressReportId`, `consultantId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `progress_updates` (
    `id` CHAR(36) NOT NULL,
    `patientId` CHAR(36) NOT NULL,
    `authorId` CHAR(36) NOT NULL,
    `publishedById` CHAR(36) NULL,
    `title` VARCHAR(191) NULL,
    `updateType` VARCHAR(80) NOT NULL,
    `content` LONGTEXT NOT NULL,
    `painScore` TINYINT UNSIGNED NULL,
    `functionalScore` DECIMAL(8, 2) NULL,
    `status` ENUM('DRAFT', 'FINALIZED', 'ARCHIVED') NOT NULL DEFAULT 'DRAFT',
    `patientPublicationStatus` ENUM('DRAFT', 'PUBLISHED', 'ARCHIVED') NOT NULL DEFAULT 'DRAFT',
    `publishedAt` DATETIME(3) NULL,
    `occurredAt` DATETIME(3) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    `archivedAt` DATETIME(3) NULL,

    INDEX `progress_updates_patientId_status_occurredAt_idx`(`patientId`, `status`, `occurredAt`),
    INDEX `progress_updates_patientId_patientPublicationStatus_publishe_idx`(`patientId`, `patientPublicationStatus`, `publishedAt`),
    INDEX `progress_updates_authorId_occurredAt_idx`(`authorId`, `occurredAt`),
    INDEX `progress_updates_publishedById_publishedAt_idx`(`publishedById`, `publishedAt`),
    UNIQUE INDEX `progress_updates_id_patientId_key`(`id`, `patientId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `progress_update_shares` (
    `id` CHAR(36) NOT NULL,
    `progressUpdateId` CHAR(36) NOT NULL,
    `patientId` CHAR(36) NOT NULL,
    `consultantId` CHAR(36) NOT NULL,
    `grantedById` CHAR(36) NOT NULL,
    `revokedById` CHAR(36) NULL,
    `sharedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `revokedAt` DATETIME(3) NULL,
    `expiresAt` DATETIME(3) NULL,

    INDEX `progress_update_shares_consultantId_revokedAt_expiresAt_idx`(`consultantId`, `revokedAt`, `expiresAt`),
    INDEX `progress_update_shares_patientId_progressUpdateId_idx`(`patientId`, `progressUpdateId`),
    UNIQUE INDEX `progress_update_shares_progressUpdateId_consultantId_key`(`progressUpdateId`, `consultantId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `clinical_notes` (
    `id` CHAR(36) NOT NULL,
    `patientId` CHAR(36) NOT NULL,
    `authorId` CHAR(36) NOT NULL,
    `publishedById` CHAR(36) NULL,
    `title` VARCHAR(191) NULL,
    `body` LONGTEXT NOT NULL,
    `category` VARCHAR(80) NULL,
    `status` ENUM('DRAFT', 'PUBLISHED', 'ARCHIVED') NOT NULL DEFAULT 'DRAFT',
    `publishedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    `archivedAt` DATETIME(3) NULL,

    INDEX `clinical_notes_patientId_status_publishedAt_idx`(`patientId`, `status`, `publishedAt`),
    INDEX `clinical_notes_authorId_createdAt_idx`(`authorId`, `createdAt`),
    UNIQUE INDEX `clinical_notes_id_patientId_key`(`id`, `patientId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `clinical_note_shares` (
    `id` CHAR(36) NOT NULL,
    `clinicalNoteId` CHAR(36) NOT NULL,
    `patientId` CHAR(36) NOT NULL,
    `consultantId` CHAR(36) NOT NULL,
    `grantedById` CHAR(36) NOT NULL,
    `revokedById` CHAR(36) NULL,
    `sharedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `revokedAt` DATETIME(3) NULL,
    `expiresAt` DATETIME(3) NULL,

    INDEX `clinical_note_shares_consultantId_revokedAt_expiresAt_idx`(`consultantId`, `revokedAt`, `expiresAt`),
    INDEX `clinical_note_shares_patientId_clinicalNoteId_idx`(`patientId`, `clinicalNoteId`),
    UNIQUE INDEX `clinical_note_shares_clinicalNoteId_consultantId_key`(`clinicalNoteId`, `consultantId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `outcome_measures` (
    `id` CHAR(36) NOT NULL,
    `patientId` CHAR(36) NOT NULL,
    `authorId` CHAR(36) NOT NULL,
    `publishedById` CHAR(36) NULL,
    `instrument` VARCHAR(160) NOT NULL,
    `instrumentVersion` VARCHAR(80) NULL,
    `score` DECIMAL(10, 3) NOT NULL,
    `maximumScore` DECIMAL(10, 3) NULL,
    `scoreUnit` VARCHAR(80) NULL,
    `scoreDetails` JSON NULL,
    `notes` TEXT NULL,
    `measuredAt` DATETIME(3) NOT NULL,
    `patientVisibility` ENUM('DRAFT', 'PUBLISHED', 'ARCHIVED') NOT NULL DEFAULT 'DRAFT',
    `publishedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `outcome_measures_patientId_instrument_measuredAt_idx`(`patientId`, `instrument`, `measuredAt`),
    INDEX `outcome_measures_patientId_patientVisibility_publishedAt_idx`(`patientId`, `patientVisibility`, `publishedAt`),
    UNIQUE INDEX `outcome_measures_id_patientId_key`(`id`, `patientId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `outcome_measure_shares` (
    `id` CHAR(36) NOT NULL,
    `outcomeMeasureId` CHAR(36) NOT NULL,
    `patientId` CHAR(36) NOT NULL,
    `consultantId` CHAR(36) NOT NULL,
    `grantedById` CHAR(36) NOT NULL,
    `revokedById` CHAR(36) NULL,
    `sharedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `revokedAt` DATETIME(3) NULL,
    `expiresAt` DATETIME(3) NULL,

    INDEX `outcome_measure_shares_consultantId_revokedAt_expiresAt_idx`(`consultantId`, `revokedAt`, `expiresAt`),
    INDEX `outcome_measure_shares_patientId_outcomeMeasureId_idx`(`patientId`, `outcomeMeasureId`),
    UNIQUE INDEX `outcome_measure_shares_outcomeMeasureId_consultantId_key`(`outcomeMeasureId`, `consultantId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `exercise_plans` (
    `id` CHAR(36) NOT NULL,
    `patientId` CHAR(36) NOT NULL,
    `authorId` CHAR(36) NOT NULL,
    `publishedById` CHAR(36) NULL,
    `title` VARCHAR(191) NOT NULL,
    `description` LONGTEXT NULL,
    `status` ENUM('DRAFT', 'PUBLISHED', 'ARCHIVED') NOT NULL DEFAULT 'DRAFT',
    `startsOn` DATE NULL,
    `endsOn` DATE NULL,
    `publishedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    `archivedAt` DATETIME(3) NULL,

    INDEX `exercise_plans_patientId_status_publishedAt_idx`(`patientId`, `status`, `publishedAt`),
    INDEX `exercise_plans_authorId_createdAt_idx`(`authorId`, `createdAt`),
    UNIQUE INDEX `exercise_plans_id_patientId_key`(`id`, `patientId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `exercises` (
    `id` CHAR(36) NOT NULL,
    `planId` CHAR(36) NOT NULL,
    `patientId` CHAR(36) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `instructions` LONGTEXT NOT NULL,
    `sets` SMALLINT UNSIGNED NULL,
    `repetitions` VARCHAR(80) NULL,
    `holdSeconds` INTEGER UNSIGNED NULL,
    `frequencyDescription` VARCHAR(191) NOT NULL,
    `frequencyPerWeek` TINYINT UNSIGNED NULL,
    `precautions` TEXT NULL,
    `position` SMALLINT UNSIGNED NOT NULL DEFAULT 0,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `exercises_patientId_planId_idx`(`patientId`, `planId`),
    UNIQUE INDEX `exercises_id_planId_patientId_key`(`id`, `planId`, `patientId`),
    UNIQUE INDEX `exercises_planId_position_key`(`planId`, `position`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `exercise_check_ins` (
    `id` CHAR(36) NOT NULL,
    `patientId` CHAR(36) NOT NULL,
    `planId` CHAR(36) NOT NULL,
    `exerciseId` CHAR(36) NOT NULL,
    `completedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `completedSets` SMALLINT UNSIGNED NULL,
    `completedRepetitions` SMALLINT UNSIGNED NULL,
    `painScore` TINYINT UNSIGNED NULL,
    `patientComment` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `exercise_check_ins_patientId_completedAt_idx`(`patientId`, `completedAt`),
    INDEX `exercise_check_ins_exerciseId_completedAt_idx`(`exerciseId`, `completedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `private_attachments` (
    `id` CHAR(36) NOT NULL,
    `patientId` CHAR(36) NOT NULL,
    `uploadedById` CHAR(36) NOT NULL,
    `storageKey` VARCHAR(512) NOT NULL,
    `originalFilename` VARCHAR(255) NOT NULL,
    `mimeType` VARCHAR(127) NOT NULL,
    `sizeBytes` BIGINT UNSIGNED NOT NULL,
    `checksumSha256` CHAR(64) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `deletedAt` DATETIME(3) NULL,

    UNIQUE INDEX `private_attachments_storageKey_key`(`storageKey`),
    INDEX `private_attachments_patientId_createdAt_idx`(`patientId`, `createdAt`),
    INDEX `private_attachments_uploadedById_createdAt_idx`(`uploadedById`, `createdAt`),
    UNIQUE INDEX `private_attachments_id_patientId_key`(`id`, `patientId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `clinical_assessment_attachments` (
    `assessmentId` CHAR(36) NOT NULL,
    `attachmentId` CHAR(36) NOT NULL,
    `patientId` CHAR(36) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `clinical_assessment_attachments_patientId_attachmentId_idx`(`patientId`, `attachmentId`),
    PRIMARY KEY (`assessmentId`, `attachmentId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `progress_report_attachments` (
    `progressReportId` CHAR(36) NOT NULL,
    `attachmentId` CHAR(36) NOT NULL,
    `patientId` CHAR(36) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `progress_report_attachments_patientId_attachmentId_idx`(`patientId`, `attachmentId`),
    PRIMARY KEY (`progressReportId`, `attachmentId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `progress_update_attachments` (
    `progressUpdateId` CHAR(36) NOT NULL,
    `attachmentId` CHAR(36) NOT NULL,
    `patientId` CHAR(36) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `progress_update_attachments_patientId_attachmentId_idx`(`patientId`, `attachmentId`),
    PRIMARY KEY (`progressUpdateId`, `attachmentId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `clinical_note_attachments` (
    `clinicalNoteId` CHAR(36) NOT NULL,
    `attachmentId` CHAR(36) NOT NULL,
    `patientId` CHAR(36) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `clinical_note_attachments_patientId_attachmentId_idx`(`patientId`, `attachmentId`),
    PRIMARY KEY (`clinicalNoteId`, `attachmentId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `outcome_measure_attachments` (
    `outcomeMeasureId` CHAR(36) NOT NULL,
    `attachmentId` CHAR(36) NOT NULL,
    `patientId` CHAR(36) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `outcome_measure_attachments_patientId_attachmentId_idx`(`patientId`, `attachmentId`),
    PRIMARY KEY (`outcomeMeasureId`, `attachmentId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `notifications` (
    `id` CHAR(36) NOT NULL,
    `userId` CHAR(36) NOT NULL,
    `type` ENUM('GENERAL', 'EXERCISE_PLAN_PUBLISHED', 'CLINICAL_UPDATE', 'ASSIGNMENT_CHANGED', 'ACCOUNT_UPDATE') NOT NULL DEFAULT 'GENERAL',
    `title` VARCHAR(191) NOT NULL,
    `body` TEXT NULL,
    `readAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `notifications_userId_readAt_createdAt_idx`(`userId`, `readAt`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `audit_logs` (
    `id` CHAR(36) NOT NULL,
    `actorId` CHAR(36) NULL,
    `subjectPatientId` CHAR(36) NULL,
    `action` VARCHAR(100) NOT NULL,
    `targetType` VARCHAR(80) NOT NULL,
    `targetId` VARCHAR(36) NULL,
    `details` JSON NULL,
    `ipAddress` VARCHAR(45) NULL,
    `userAgent` VARCHAR(512) NULL,
    `occurredAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `audit_logs_actorId_occurredAt_idx`(`actorId`, `occurredAt`),
    INDEX `audit_logs_subjectPatientId_occurredAt_idx`(`subjectPatientId`, `occurredAt`),
    INDEX `audit_logs_targetType_targetId_occurredAt_idx`(`targetType`, `targetId`, `occurredAt`),
    INDEX `audit_logs_action_occurredAt_idx`(`action`, `occurredAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `patient_profiles` ADD CONSTRAINT `patient_profiles_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `consultant_profiles` ADD CONSTRAINT `consultant_profiles_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `auth_sessions` ADD CONSTRAINT `auth_sessions_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `password_reset_tokens` ADD CONSTRAINT `password_reset_tokens_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `consultant_patient_assignments` ADD CONSTRAINT `consultant_patient_assignments_consultantId_fkey` FOREIGN KEY (`consultantId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `consultant_patient_assignments` ADD CONSTRAINT `consultant_patient_assignments_patientId_fkey` FOREIGN KEY (`patientId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `consultant_patient_assignments` ADD CONSTRAINT `consultant_patient_assignments_assignedById_fkey` FOREIGN KEY (`assignedById`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `clinical_assessments` ADD CONSTRAINT `clinical_assessments_patientId_fkey` FOREIGN KEY (`patientId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `clinical_assessments` ADD CONSTRAINT `clinical_assessments_authorId_fkey` FOREIGN KEY (`authorId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `clinical_assessments` ADD CONSTRAINT `clinical_assessments_publishedById_fkey` FOREIGN KEY (`publishedById`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `assessment_shares` ADD CONSTRAINT `assessment_shares_assessmentId_patientId_fkey` FOREIGN KEY (`assessmentId`, `patientId`) REFERENCES `clinical_assessments`(`id`, `patientId`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `assessment_shares` ADD CONSTRAINT `assessment_shares_patientId_fkey` FOREIGN KEY (`patientId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `assessment_shares` ADD CONSTRAINT `assessment_shares_consultantId_fkey` FOREIGN KEY (`consultantId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `assessment_shares` ADD CONSTRAINT `assessment_shares_grantedById_fkey` FOREIGN KEY (`grantedById`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `assessment_shares` ADD CONSTRAINT `assessment_shares_revokedById_fkey` FOREIGN KEY (`revokedById`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `progress_reports` ADD CONSTRAINT `progress_reports_patientId_fkey` FOREIGN KEY (`patientId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `progress_reports` ADD CONSTRAINT `progress_reports_authorId_fkey` FOREIGN KEY (`authorId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `progress_reports` ADD CONSTRAINT `progress_reports_publishedById_fkey` FOREIGN KEY (`publishedById`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `progress_report_shares` ADD CONSTRAINT `progress_report_shares_progressReportId_patientId_fkey` FOREIGN KEY (`progressReportId`, `patientId`) REFERENCES `progress_reports`(`id`, `patientId`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `progress_report_shares` ADD CONSTRAINT `progress_report_shares_patientId_fkey` FOREIGN KEY (`patientId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `progress_report_shares` ADD CONSTRAINT `progress_report_shares_consultantId_fkey` FOREIGN KEY (`consultantId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `progress_report_shares` ADD CONSTRAINT `progress_report_shares_grantedById_fkey` FOREIGN KEY (`grantedById`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `progress_report_shares` ADD CONSTRAINT `progress_report_shares_revokedById_fkey` FOREIGN KEY (`revokedById`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `progress_updates` ADD CONSTRAINT `progress_updates_patientId_fkey` FOREIGN KEY (`patientId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `progress_updates` ADD CONSTRAINT `progress_updates_authorId_fkey` FOREIGN KEY (`authorId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `progress_updates` ADD CONSTRAINT `progress_updates_publishedById_fkey` FOREIGN KEY (`publishedById`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `progress_update_shares` ADD CONSTRAINT `progress_update_shares_progressUpdateId_patientId_fkey` FOREIGN KEY (`progressUpdateId`, `patientId`) REFERENCES `progress_updates`(`id`, `patientId`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `progress_update_shares` ADD CONSTRAINT `progress_update_shares_patientId_fkey` FOREIGN KEY (`patientId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `progress_update_shares` ADD CONSTRAINT `progress_update_shares_consultantId_fkey` FOREIGN KEY (`consultantId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `progress_update_shares` ADD CONSTRAINT `progress_update_shares_grantedById_fkey` FOREIGN KEY (`grantedById`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `progress_update_shares` ADD CONSTRAINT `progress_update_shares_revokedById_fkey` FOREIGN KEY (`revokedById`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `clinical_notes` ADD CONSTRAINT `clinical_notes_patientId_fkey` FOREIGN KEY (`patientId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `clinical_notes` ADD CONSTRAINT `clinical_notes_authorId_fkey` FOREIGN KEY (`authorId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `clinical_notes` ADD CONSTRAINT `clinical_notes_publishedById_fkey` FOREIGN KEY (`publishedById`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `clinical_note_shares` ADD CONSTRAINT `clinical_note_shares_clinicalNoteId_patientId_fkey` FOREIGN KEY (`clinicalNoteId`, `patientId`) REFERENCES `clinical_notes`(`id`, `patientId`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `clinical_note_shares` ADD CONSTRAINT `clinical_note_shares_patientId_fkey` FOREIGN KEY (`patientId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `clinical_note_shares` ADD CONSTRAINT `clinical_note_shares_consultantId_fkey` FOREIGN KEY (`consultantId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `clinical_note_shares` ADD CONSTRAINT `clinical_note_shares_grantedById_fkey` FOREIGN KEY (`grantedById`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `clinical_note_shares` ADD CONSTRAINT `clinical_note_shares_revokedById_fkey` FOREIGN KEY (`revokedById`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `outcome_measures` ADD CONSTRAINT `outcome_measures_patientId_fkey` FOREIGN KEY (`patientId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `outcome_measures` ADD CONSTRAINT `outcome_measures_authorId_fkey` FOREIGN KEY (`authorId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `outcome_measures` ADD CONSTRAINT `outcome_measures_publishedById_fkey` FOREIGN KEY (`publishedById`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `outcome_measure_shares` ADD CONSTRAINT `outcome_measure_shares_outcomeMeasureId_patientId_fkey` FOREIGN KEY (`outcomeMeasureId`, `patientId`) REFERENCES `outcome_measures`(`id`, `patientId`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `outcome_measure_shares` ADD CONSTRAINT `outcome_measure_shares_patientId_fkey` FOREIGN KEY (`patientId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `outcome_measure_shares` ADD CONSTRAINT `outcome_measure_shares_consultantId_fkey` FOREIGN KEY (`consultantId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `outcome_measure_shares` ADD CONSTRAINT `outcome_measure_shares_grantedById_fkey` FOREIGN KEY (`grantedById`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `outcome_measure_shares` ADD CONSTRAINT `outcome_measure_shares_revokedById_fkey` FOREIGN KEY (`revokedById`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `exercise_plans` ADD CONSTRAINT `exercise_plans_patientId_fkey` FOREIGN KEY (`patientId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `exercise_plans` ADD CONSTRAINT `exercise_plans_authorId_fkey` FOREIGN KEY (`authorId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `exercise_plans` ADD CONSTRAINT `exercise_plans_publishedById_fkey` FOREIGN KEY (`publishedById`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `exercises` ADD CONSTRAINT `exercises_planId_patientId_fkey` FOREIGN KEY (`planId`, `patientId`) REFERENCES `exercise_plans`(`id`, `patientId`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `exercise_check_ins` ADD CONSTRAINT `exercise_check_ins_patientId_fkey` FOREIGN KEY (`patientId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `exercise_check_ins` ADD CONSTRAINT `exercise_check_ins_exerciseId_planId_patientId_fkey` FOREIGN KEY (`exerciseId`, `planId`, `patientId`) REFERENCES `exercises`(`id`, `planId`, `patientId`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `private_attachments` ADD CONSTRAINT `private_attachments_patientId_fkey` FOREIGN KEY (`patientId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `private_attachments` ADD CONSTRAINT `private_attachments_uploadedById_fkey` FOREIGN KEY (`uploadedById`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `clinical_assessment_attachments` ADD CONSTRAINT `clinical_assessment_attachments_assessmentId_patientId_fkey` FOREIGN KEY (`assessmentId`, `patientId`) REFERENCES `clinical_assessments`(`id`, `patientId`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `clinical_assessment_attachments` ADD CONSTRAINT `clinical_assessment_attachments_attachmentId_patientId_fkey` FOREIGN KEY (`attachmentId`, `patientId`) REFERENCES `private_attachments`(`id`, `patientId`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `progress_report_attachments` ADD CONSTRAINT `progress_report_attachments_progressReportId_patientId_fkey` FOREIGN KEY (`progressReportId`, `patientId`) REFERENCES `progress_reports`(`id`, `patientId`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `progress_report_attachments` ADD CONSTRAINT `progress_report_attachments_attachmentId_patientId_fkey` FOREIGN KEY (`attachmentId`, `patientId`) REFERENCES `private_attachments`(`id`, `patientId`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `progress_update_attachments` ADD CONSTRAINT `progress_update_attachments_progressUpdateId_patientId_fkey` FOREIGN KEY (`progressUpdateId`, `patientId`) REFERENCES `progress_updates`(`id`, `patientId`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `progress_update_attachments` ADD CONSTRAINT `progress_update_attachments_attachmentId_patientId_fkey` FOREIGN KEY (`attachmentId`, `patientId`) REFERENCES `private_attachments`(`id`, `patientId`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `clinical_note_attachments` ADD CONSTRAINT `clinical_note_attachments_clinicalNoteId_patientId_fkey` FOREIGN KEY (`clinicalNoteId`, `patientId`) REFERENCES `clinical_notes`(`id`, `patientId`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `clinical_note_attachments` ADD CONSTRAINT `clinical_note_attachments_attachmentId_patientId_fkey` FOREIGN KEY (`attachmentId`, `patientId`) REFERENCES `private_attachments`(`id`, `patientId`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `outcome_measure_attachments` ADD CONSTRAINT `outcome_measure_attachments_outcomeMeasureId_patientId_fkey` FOREIGN KEY (`outcomeMeasureId`, `patientId`) REFERENCES `outcome_measures`(`id`, `patientId`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `outcome_measure_attachments` ADD CONSTRAINT `outcome_measure_attachments_attachmentId_patientId_fkey` FOREIGN KEY (`attachmentId`, `patientId`) REFERENCES `private_attachments`(`id`, `patientId`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `notifications` ADD CONSTRAINT `notifications_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `audit_logs` ADD CONSTRAINT `audit_logs_actorId_fkey` FOREIGN KEY (`actorId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `audit_logs` ADD CONSTRAINT `audit_logs_subjectPatientId_fkey` FOREIGN KEY (`subjectPatientId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
