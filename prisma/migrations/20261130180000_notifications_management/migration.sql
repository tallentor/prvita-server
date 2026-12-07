ALTER TABLE `notifications`
  ADD COLUMN `patientId` CHAR(36) NULL,
  ADD COLUMN `sourceType` VARCHAR(64) NULL,
  ADD COLUMN `sourceId` VARCHAR(64) NULL,
  ADD COLUMN `resourceType` VARCHAR(64) NULL,
  ADD COLUMN `resourceId` VARCHAR(64) NULL,
  ADD UNIQUE INDEX `notifications_userId_sourceType_sourceId_key` (`userId`, `sourceType`, `sourceId`),
  ADD INDEX `notifications_patientId_createdAt_idx` (`patientId`, `createdAt`),
  ADD CONSTRAINT `notifications_patientId_fkey` FOREIGN KEY (`patientId`) REFERENCES `users` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
