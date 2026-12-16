Build a production-grade full-stack photo upload and AI quality-screening web application ("PhotoScreen — Photo Upload & Validation Studio") using React (Vite + TypeScript + Tailwind CSS) on the frontend and Node.js + Express + TypeScript + Prisma + PostgreSQL + AWS S3 SDK on the backend.

### Core Architecture & Rules
Do NOT over-engineer with heavy external infrastructure (no Docker/Redis/RabbitMQ required to boot). Keep local setup frictionless (`npm install` + `npx prisma migrate dev` + `npm run dev`) while structuring modules cleanly so production swaps (BullMQ, S3 presigned URLs) are isolated behind clean interfaces.

---

### 1. Backend Requirements (`server/`)
- **Stack:** Node.js, Express, TypeScript, Prisma ORM, PostgreSQL, `@aws-sdk/client-s3`, `multer` (memoryStorage), `heic-convert`, `sharp`, `file-type` (v16 for CJS compatibility or native ESM), and `@vladmandic/human` (using WASM/CPU `@tensorflow/tfjs` backend so it runs without native C++ build errors).
- **S3-Compatible Storage Service (`src/services/storage.service.ts`):**
  - Use `@aws-sdk/client-s3` configured via `.env` (`S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`) so it works with AWS S3, Cloudflare R2, Supabase Storage, or MinIO.
  - Store normalized JPEG files under UUID keys (`batches/{batchId}/{uuid}.jpg`) — never trust `originalname`.
- **PostgreSQL Schema (`prisma/schema.prisma`):**
  - `UploadBatch` (`id`, `createdAt`) and `Image` (`id`, `batchId`, `originalFilename`, `mimeType`, `fileSizeBytes`, `width`, `height`, `s3Key`, `publicUrl`, `status` [`PENDING` | `PROCESSING` | `ACCEPTED` | `REJECTED` | `FAILED`], `rejectionCode`, `rejectionReason`, `sha256Hash`, `perceptualHash`, `blurScore`, `faceCount`, `faceAreaRatio`, `createdAt`, `updatedAt`).
  - Add composite indexes: `@@index([batchId, status, createdAt])` and `@@index([batchId, sha256Hash])` for fast categorized queries and duplicate checks.
- **RESTful API Endpoints (`src/routes/images.routes.ts`):**
  - `POST /api/batches` — Creates a new upload session/batch.
  - `POST /api/batches/:batchId/images` — Accepts `multipart/form-data` (up to 20 files, max 25MB each). Runs fast magic-byte validation (`file-type`), creates `PROCESSING` records in PostgreSQL, enqueues async processing, and immediately returns `202 Accepted`.
  - `GET /api/batches/:batchId/images` — Returns `{ summary: { total, accepted, rejected, processing }, accepted, rejected, processing }`.
  - `DELETE /api/images/:id` — Deletes the file from S3 and removes the database record.
- **Security Hardening:**
  - Verify actual file magic bytes (`image/jpeg`, `image/png`, `image/heic`, `image/heif`), not just extensions/MIME headers.
  - Pass `{ limitInputPixels: 40_000_000 }` to `sharp()` to prevent decompression bombs.
  - Re-encode all accepted/processed images via `sharp().rotate().jpeg({ quality: 90 })` to normalize EXIF orientation and strip sensitive GPS/device EXIF metadata.
- **Async Image Processing & All 6 Validation Rules (`src/services/validator.service.ts`):**
  Run checks sequentially from cheapest to most expensive inside an async in-process worker queue (with concurrency limit = 2):
  1. **Format & HEIC Conversion:** Validate magic bytes for JPG/PNG/HEIC. If HEIC/HEIF, convert to JPEG buffer via `heic-convert` first, then normalize with `sharp`.
  2. **Size & Resolution:** Reject if `fileSizeBytes < 50 * 1024` (50 KB) or `width < 512 || height < 512` (`LOW_RESOLUTION`: `"Resolution too low — minimum 512x512px required"`).
  3. **Duplicate / Similarity Check:**
     - Exact match: Compare `sha256Hash` against existing `ACCEPTED` images in the batch.
     - Visual similarity: Compute a 64-bit `dHash` (resize to `9x8` grayscale via `sharp`, compare adjacent horizontal pixels). Reject if Hamming distance `<= 8` against any `ACCEPTED` image (`DUPLICATE_IMAGE`: `"Too similar to another uploaded photo"`).
  4. **Blur Detection:** Resize to `256x256` grayscale, apply a 3x3 Laplacian kernel `[0, 1, 0, 1, -4, 1, 0, 1, 0]` via `sharp().convolve()`, and calculate pixel variance. Reject if variance `< 100` (`BLURRY_IMAGE`: `"Blurry face detected — upload a sharper photo"`).
  5. **Face Count (No Face / Multiple Faces):** Run `@vladmandic/human` face detection on the normalized image tensor.
     - If `faces.length === 0`, reject (`NO_FACE`: `"No clear face detected in photo"`).
     - If `faces.length > 1`, reject (`MULTIPLE_FACES`: `"Multiple faces detected — upload solo photos only"`).
  6. **Face Size Ratio:** Compute `(faceWidth * faceHeight) / (imageWidth * imageHeight)`. Reject if `< 0.05` (`FACE_TOO_SMALL`: `"Face is too far away — use a closer portrait"`).
  - Upload valid normalized JPEGs to S3, update status to `ACCEPTED` (or `REJECTED` with `rejectionCode` and `rejectionReason`), and ensure errors mark rows `FAILED` rather than leaving them stuck in `PROCESSING`.

---

### 2. Frontend Requirements (`client/`)
- **Layout (Two-Column Workspace):**
  - **Left Sidebar:**
    - Title `"Upload photos"` with concise instructions (upload 4–10 varied, clear selfies).
    - Drag-and-drop dropzone accepting `.jpg`, `.jpeg`, `.png`, `.heic` with client-side validation rejecting unsupported formats/oversized files before upload.
    - Primary `"Upload Files"` button (disabled/spinner `"Uploading..."` while active).
    - Live per-file upload queue showing file preview (use `heic2any` or a clean HEIC badge fallback since Chrome/Firefox cannot render raw `.heic` in `<img>`), filename, and upload progress indicator.
  - **Right Main Panel:**
    - **Progress Header:** Segmented progress bar (`{acceptedCount} of 10` target) with live count badge.
    - **Empty State:** Expandable `"Photo Requirements"` and `"Photo Restrictions"` guideline cards.
    - **Processing State:** Banner `"Hang tight — we're checking your photos"` with skeleton/blurred cards while `processing > 0` (poll `GET /api/batches/:batchId/images` every 1.2s until `processing === 0`).
    - **Categorized Results:**
      - **`Accepted Photos` section:** Responsive 4-column grid of accepted photos with a hover delete (`Trash`) button calling `DELETE /api/images/:id`.
      - **`Some Photos Didn't Meet Our Guidelines` (Rejected) section:** Grid of rejected photos showing a delete button, an underlined rejection badge (e.g., `"Blurry face detected"`, `"Multiple faces detected"`), and a hover tooltip explaining how to fix it.
- **State Management:** Encapsulate upload queue, polling, optimistic deletion, and categorized state inside a clean custom hook (`useBatchUploads.ts`).

---

### 3. Deliverables
1. Clean, modular TypeScript codebase (`client/` and `server/`) with `.env.example` and zero TypeScript errors.
2. A thorough `README.md` covering setup steps, database schema & indexing decisions, security controls, validation thresholds, and architectural trade-offs at production scale.

Start by outlining the folder structure, Prisma schema, and core backend pipeline before generating the files.