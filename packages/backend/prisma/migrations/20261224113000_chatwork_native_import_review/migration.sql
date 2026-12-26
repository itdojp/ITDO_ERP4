-- AlterTable
ALTER TABLE "ChatMessage" ADD COLUMN     "historicalImport" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "ChatworkRoomImport" (
    "sourceRoomId" TEXT NOT NULL,
    "roomId" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "aclEpoch" BIGINT NOT NULL,
    "cursor" TEXT NOT NULL,
    "initialWatermark" BIGINT NOT NULL,

    CONSTRAINT "ChatworkRoomImport_pkey" PRIMARY KEY ("sourceRoomId")
);

-- CreateTable
CREATE TABLE "ChatworkAuthorImport" (
    "sourceRoomId" TEXT NOT NULL,
    "sourceAuthorId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,

    CONSTRAINT "ChatworkAuthorImport_pkey" PRIMARY KEY ("sourceRoomId","sourceAuthorId")
);

-- CreateTable
CREATE TABLE "ChatworkPostImport" (
    "sourceRoomId" TEXT NOT NULL,
    "sourceMessageId" TEXT NOT NULL,
    "roomId" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "sourceAuthorId" TEXT NOT NULL,
    "sentSeconds" BIGINT NOT NULL,
    "parentSourceMessageId" TEXT,
    "version" BIGINT NOT NULL,
    "versionHash" TEXT NOT NULL,
    "rawHash" TEXT NOT NULL,
    "historicalImport" BOOLEAN NOT NULL,
    "deleted" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "ChatworkPostImport_pkey" PRIMARY KEY ("sourceRoomId","sourceMessageId")
);

-- CreateTable
CREATE TABLE "ChatworkImportBatch" (
    "sourceRoomId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "manifestHash" TEXT NOT NULL,
    "priorCursor" TEXT NOT NULL,
    "nextCursor" TEXT NOT NULL,

    CONSTRAINT "ChatworkImportBatch_pkey" PRIMARY KEY ("sourceRoomId","batchId")
);

-- CreateTable
CREATE TABLE "ChatworkImportEvidence" (
    "sourceRoomId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "recordIndex" INTEGER NOT NULL,
    "sourceMessageId" TEXT NOT NULL,
    "rawHash" TEXT NOT NULL,
    "rawHtmlHash" TEXT NOT NULL,

    CONSTRAINT "ChatworkImportEvidence_pkey" PRIMARY KEY ("sourceRoomId","batchId","sequence","recordIndex")
);

-- CreateIndex
CREATE UNIQUE INDEX "ChatworkRoomImport_roomId_key" ON "ChatworkRoomImport"("roomId");

-- CreateIndex
CREATE UNIQUE INDEX "ChatworkRoomImport_sourceRoomId_roomId_key" ON "ChatworkRoomImport"("sourceRoomId", "roomId");

-- CreateIndex
CREATE UNIQUE INDEX "ChatworkPostImport_messageId_key" ON "ChatworkPostImport"("messageId");

-- CreateIndex
CREATE UNIQUE INDEX "ChatworkPostImport_messageId_roomId_key" ON "ChatworkPostImport"("messageId", "roomId");

-- CreateIndex
CREATE INDEX "ChatworkImportEvidence_sourceRoomId_sourceMessageId_idx" ON "ChatworkImportEvidence"("sourceRoomId", "sourceMessageId");

-- AddForeignKey
ALTER TABLE "ChatworkRoomImport" ADD CONSTRAINT "ChatworkRoomImport_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES "ChatRoom"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ChatworkAuthorImport" ADD CONSTRAINT "ChatworkAuthorImport_sourceRoomId_fkey" FOREIGN KEY ("sourceRoomId") REFERENCES "ChatworkRoomImport"("sourceRoomId") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ChatworkAuthorImport" ADD CONSTRAINT "ChatworkAuthorImport_userId_fkey" FOREIGN KEY ("userId") REFERENCES "UserAccount"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ChatworkPostImport" ADD CONSTRAINT "ChatworkPostImport_sourceRoomId_roomId_fkey" FOREIGN KEY ("sourceRoomId", "roomId") REFERENCES "ChatworkRoomImport"("sourceRoomId", "roomId") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ChatworkPostImport" ADD CONSTRAINT "ChatworkPostImport_messageId_roomId_fkey" FOREIGN KEY ("messageId", "roomId") REFERENCES "ChatMessage"("id", "roomId") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ChatworkPostImport" ADD CONSTRAINT "ChatworkPostImport_sourceRoomId_sourceAuthorId_fkey" FOREIGN KEY ("sourceRoomId", "sourceAuthorId") REFERENCES "ChatworkAuthorImport"("sourceRoomId", "sourceAuthorId") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ChatworkPostImport" ADD CONSTRAINT "ChatworkPostImport_sourceRoomId_parentSourceMessageId_fkey" FOREIGN KEY ("sourceRoomId", "parentSourceMessageId") REFERENCES "ChatworkPostImport"("sourceRoomId", "sourceMessageId") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ChatworkImportBatch" ADD CONSTRAINT "ChatworkImportBatch_sourceRoomId_fkey" FOREIGN KEY ("sourceRoomId") REFERENCES "ChatworkRoomImport"("sourceRoomId") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ChatworkImportEvidence" ADD CONSTRAINT "ChatworkImportEvidence_sourceRoomId_batchId_fkey" FOREIGN KEY ("sourceRoomId", "batchId") REFERENCES "ChatworkImportBatch"("sourceRoomId", "batchId") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "ChatworkImportEvidence" ADD CONSTRAINT "ChatworkImportEvidence_sourceRoomId_sourceMessageId_fkey" FOREIGN KEY ("sourceRoomId", "sourceMessageId") REFERENCES "ChatworkPostImport"("sourceRoomId", "sourceMessageId") ON DELETE RESTRICT ON UPDATE NO ACTION;

-- Explicit database checks not representable by Prisma's data model.
ALTER TABLE "ChatworkRoomImport"
  ADD CONSTRAINT "ChatworkRoomImport_mode_check" CHECK ("mode" IN ('mirror','cutover')),
  ADD CONSTRAINT "ChatworkRoomImport_epoch_check" CHECK ("aclEpoch">0),
  ADD CONSTRAINT "ChatworkRoomImport_watermark_check" CHECK ("initialWatermark">=0);
ALTER TABLE "ChatworkPostImport"
  ADD CONSTRAINT "ChatworkPostImport_version_check" CHECK ("version">="sentSeconds" AND "sentSeconds">=0),
  ADD CONSTRAINT "ChatworkPostImport_no_self_parent" CHECK ("parentSourceMessageId" IS NULL OR "parentSourceMessageId"<>"sourceMessageId"),
  ADD CONSTRAINT "ChatworkPostImport_hash_check" CHECK ("versionHash" ~ '^[0-9a-f]{64}$' AND "rawHash" ~ '^[0-9a-f]{64}$');
ALTER TABLE "ChatworkImportBatch"
  ADD CONSTRAINT "ChatworkImportBatch_hash_check" CHECK ("requestHash" ~ '^[0-9a-f]{64}$' AND "manifestHash" ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT "ChatworkImportBatch_cursor_check" CHECK ("priorCursor"<>"nextCursor");
ALTER TABLE "ChatworkImportEvidence"
  ADD CONSTRAINT "ChatworkImportEvidence_position_check" CHECK ("sequence">0 AND "recordIndex">=0),
  ADD CONSTRAINT "ChatworkImportEvidence_hash_check" CHECK ("rawHash" ~ '^[0-9a-f]{64}$' AND "rawHtmlHash" ~ '^[0-9a-f]{64}$');
