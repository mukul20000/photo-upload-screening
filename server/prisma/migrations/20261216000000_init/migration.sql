-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "ImageStatus" AS ENUM ('PENDING', 'PROCESSING', 'ACCEPTED', 'REJECTED', 'FAILED');

-- CreateEnum
CREATE TYPE "RejectionCode" AS ENUM ('UNSUPPORTED_FORMAT', 'FILE_TOO_SMALL', 'LOW_RESOLUTION', 'DUPLICATE_IMAGE', 'BLURRY_IMAGE', 'NO_FACE', 'MULTIPLE_FACES', 'FACE_TOO_SMALL', 'PROCESSING_FAILED');

-- CreateTable
CREATE TABLE "UploadBatch" (
    "id" UUID NOT NULL,
    "tokenHash" CHAR(64) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UploadBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Image" (
    "id" UUID NOT NULL,
    "batchId" UUID NOT NULL,
    "originalFilename" VARCHAR(255) NOT NULL,
    "mimeType" VARCHAR(32) NOT NULL,
    "fileSizeBytes" INTEGER NOT NULL,
    "width" INTEGER,
    "height" INTEGER,
    "s3Key" VARCHAR(128),
    "publicUrl" VARCHAR(1024),
    "status" "ImageStatus" NOT NULL DEFAULT 'PENDING',
    "rejectionCode" "RejectionCode",
    "rejectionReason" VARCHAR(255),
    "sha256Hash" CHAR(64),
    "perceptualHash" CHAR(16),
    "blurScore" DOUBLE PRECISION,
    "faceCount" INTEGER,
    "faceAreaRatio" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Image_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "UploadBatch_tokenHash_key" ON "UploadBatch"("tokenHash");

-- CreateIndex
CREATE INDEX "Image_batchId_status_createdAt_idx" ON "Image"("batchId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "Image_batchId_sha256Hash_idx" ON "Image"("batchId", "sha256Hash");

-- CreateIndex
CREATE INDEX "Image_status_updatedAt_idx" ON "Image"("status", "updatedAt");

-- AddForeignKey
ALTER TABLE "Image" ADD CONSTRAINT "Image_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "UploadBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

