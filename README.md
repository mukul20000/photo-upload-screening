# PhotoScreen — Photo Upload & Validation Studio

A full-stack app for uploading selfies and screening them for quality. Users drop in photos. The API checks file bytes, normalises the images and runs six quality rules in contained worker processes. The UI then sorts the results into **accepted** and **rejected** photos, and each rejection says how to fix it.

| Layer | Stack |
|---|---|
| `client/` | React 19, Vite 8, TypeScript, Tailwind CSS 4, `heic2any` (lazy-loaded HEIC previews) |
| `server/` | Node.js ≥ 20.11, Express 5, TypeScript (ESM), Prisma 6, PostgreSQL, `@aws-sdk/client-s3`, `multer` (memory), `file-type`, `sharp`, `heic-convert`, `@vladmandic/human` on the TF.js **WASM** backend |

No Docker, Redis or message broker is needed to boot. The production pieces (BullMQ/SQS, shared rate-limit store, presigned uploads) sit behind small interfaces, so you can swap them in without touching the rest of the code.

---

## 1. Setup

**Prerequisites:** Node.js 20.11+ (tested on 23.x), PostgreSQL 14+, and an S3-compatible bucket (AWS S3, Cloudflare R2, Supabase Storage or MinIO).

```bash
# 1. API
cd server
cp .env.example .env              # fill in DATABASE_URL, S3_* and AWS_* values
npm install
npx prisma migrate dev            # applies prisma/migrations and generates the client
npm run dev                       # http://localhost:4000 (spawns 2 analysis workers)

# 2. Web app (second terminal)
cd client
npm install
npm run dev                       # http://localhost:5173 — /api is proxied to :4000
```

Local MinIO example for `server/.env`:

```
S3_ENDPOINT=http://localhost:9000
S3_FORCE_PATH_STYLE=true
S3_ALLOW_INSECURE_LOCAL_ENDPOINT=true   # dev only; HTTPS is required otherwise
```

Useful scripts:

| Where | Command | What it does |
|---|---|---|
| server | `npm test` | Unit tests: rule boundaries, dHash, blur, EXIF normalisation, decompression bomb, mislabeled bytes, filename sanitising |
| server | `npm run typecheck` / `npm run build` | `tsc` strict, zero errors |
| client | `npm run build` | type-check (app and Vite config) and production build |
| both | `npm run audit` | `npm audit --omit=dev` |

---

## 2. UI walkthrough & manual test cases

Screenshots from a local run (Postgres + an S3 emulator) using AI-generated test portraits.

### Empty state — guidelines

![Empty state with Photo Requirements and Photo Restrictions cards](images/image%20copy%202.png)

With no photos yet, the main panel shows the expandable **Photo Requirements** and **Photo Restrictions** cards, and the progress header reads `0 of 10`.

### Mixed batch — accepted vs. rejected

![One accepted portrait, plus a group photo and a notebook photo rejected](images/image%20copy%204.png)

| Test photo | Expected | Result |
|---|---|---|
| Studio portrait, one person | `ACCEPTED` | ✅ accepted |
| Three friends | `MULTIPLE_FACES` | ✅ "Multiple faces detected" (3 faces) |
| Notebook + coffee mug, no person | `NO_FACE` | ✅ "No face detected". Before the face-mesh fix, the detector read the mug as a face (score 0.51) and **accepted** this photo. It is now rejected. |

The same UI run also produced these outcomes (not shown in this screenshot):

| Test photo | Expected | Result |
|---|---|---|
| Office portrait, one person | `ACCEPTED` | ✅ accepted |
| Selfie with motion blur | `BLURRY_IMAGE` | ✅ "Blurry face detected" (variance 97 < 100) |
| Empty plaza, no person | `NO_FACE` | ✅ "No face detected" |
| Re-upload of the office portrait | `DUPLICATE_IMAGE` | ✅ "Duplicate photo" |

Hovering a rejection badge shows how to fix it, and each card has a delete (trash) button on hover.

### Target reached — 10 of 10

![Ten accepted photos with the progress bar complete](images/image%20copy%203.png)

At 10 accepted photos the badge turns green ("10 of 10") and the header changes to "You have enough great photos — nice work!".

> Note: the 10-photo set above uses different people only to exercise the grid. In real use, all photos should be of the same person. The app does **not** check identity or occlusion (e.g. the sunglasses photo was accepted). See *Known gaps*.

---

## 3. Where your photos are saved (DB + S3)

There is **no separate "sync" or "save" step**. Each photo is saved automatically while it is processed:

1. **On upload**, a row is inserted into PostgreSQL (`Image`, status `PROCESSING`) and linked to your `UploadBatch`.
2. **After the checks**, the worker writes the cleaned JPEG to S3 at `batches/{batchId}/{uuid}.jpg` and updates the same row to `ACCEPTED` or `REJECTED`, with its `s3Key`, size, hashes and scores.
3. **Delete** (trash icon) removes the S3 object and then the database row.

So once the counter shows `10 of 10`, all 10 photos are already in S3 and in the database. To check:

```sql
SELECT "originalFilename", status, "rejectionCode", "s3Key"
FROM "Image" WHERE "batchId" = '<batchId>' ORDER BY "createdAt";
```

What the app does **not** have yet is a **"Finalize / Continue"** step: a button that locks the set (no more uploads or deletes) and hands the accepted photos to the next stage, such as model training. See the roadmap note in section 9.

---

## 4. Architecture

```
 Browser (React)                         API process (Express)                       Worker processes ×2 (fork)
 ───────────────                         ─────────────────────                       ──────────────────────────
 useBatchUploads ──POST /api/batches──▶  create batch + capability token
                 ──POST …/images (XHR)─▶ multer (memory, limits)
                                         magic bytes (file-type) + declared-type check
                                         INSERT rows (PROCESSING | REJECTED)
                 ◀─── 202 Accepted ────  enqueue ─▶ InProcessJobQueue (concurrency 2)
                                                         │  prepare ───────────▶  re-verify bytes, HEIC→JPEG,
                                                         │                         sharp rotate/strip/re-encode,
                                                         │                         dims, dHash
                                                         │  rules 2–3 (size/res, duplicate pre-check)
                                                         │  inspect ───────────▶  Laplacian variance, face detection
                                                         │  rules 4–6
                                                         │  PUT normalised JPEG ─▶ S3 (create-only)
                                                         └─ COMMIT under per-batch advisory lock (duplicate re-check)
                 ──GET …/images every 1.2 s while processing > 0
                 ──DELETE /api/images/:id (optimistic)
```

### Folder structure

```
server/
  prisma/schema.prisma            UploadBatch, Image, enums, indexes
  prisma/migrations/              initial SQL migration
  src/index.ts                    bootstrap, stale-job sweeper, graceful shutdown
  src/app.ts                      helmet, CORS allow-list, routes, error handler
  src/config/env.ts               zod-validated configuration (fails fast)
  src/config/constants.ts         limits, thresholds, allow-list, rejection copy
  src/routes/images.routes.ts     the four REST endpoints
  src/middleware/                 batchAuth, rateLimit, upload (multer), errorHandler
  src/services/storage.service.ts S3-compatible storage (keys, create-only PUT, signed reads)
  src/services/validator.service.ts  rule orchestration, commit/lock, FAILED fallback
  src/services/rules.ts           pure rule functions (unit-tested)
  src/queue/jobQueue.ts           JobQueue interface + in-process implementation
  src/queue/workerPool.ts         contained child-process pool (deadline, heap cap, respawn)
  src/workers/analysis.worker.ts  worker entry: validates IPC input, runs analysis
  src/workers/imageAnalysis.ts    HEIC conversion, normalisation, dHash, blur
  src/workers/faceDetector.ts     Human/WASM face detection, local-only model loading
  test/                           node:test unit tests
client/
  src/hooks/useBatchUploads.ts    queue, XHR progress, polling, optimistic delete
  src/lib/api.ts                  typed API client
  src/lib/files.ts                client-side checks, rejection labels and fix hints
  src/components/                 Sidebar, Dropzone, UploadQueue, ProgressHeader,
                                  Guidelines, PhotoGrid (accepted/rejected/processing)
```

---

## 5. API

Every route except batch creation needs `Authorization: Bearer <batch token>`.

| Method & path | Purpose | Responses |
|---|---|---|
| `POST /api/batches` | Create an upload session. Returns `{ batchId, token }`. **The token is shown only this once.** | 201, 429 |
| `POST /api/batches/:batchId/images` | `multipart/form-data` with field `files` (≤ 20 files, ≤ 25 MB each). Checks magic bytes, creates rows and queues processing. | **202** `{ images }`, 400, 401, 404, 409 (batch full), 413, 415, 429, 503 (queue memory budget) |
| `GET /api/batches/:batchId/images` | `{ summary: { total, accepted, rejected, processing }, accepted, rejected, processing }`. `FAILED` rows are listed under `rejected`. | 200, 401, 404 |
| `DELETE /api/images/:id` | Deletes the S3 object, then the row. | 204, 401, 404, 502 |

Each image DTO has `id, originalFilename, status, rejectionCode, rejectionReason, width, height, url, createdAt`. `url` is a 15-minute signed GET URL. If `S3_PUBLIC_BASE_URL` is set, it is the CDN URL instead.

---

## 6. Database schema & indexing decisions

```prisma
model UploadBatch { id (uuid), tokenHash (char64, unique), createdAt, images[] }
model Image {
  id, batchId → UploadBatch (cascade), originalFilename, mimeType, fileSizeBytes,
  width, height, s3Key, publicUrl, status ImageStatus, rejectionCode RejectionCode?,
  rejectionReason, sha256Hash, perceptualHash, blurScore, faceCount, faceAreaRatio,
  createdAt, updatedAt
  @@index([batchId, status, createdAt])
  @@index([batchId, sha256Hash])
  @@index([status, updatedAt])
}
```

- **`[batchId, status, createdAt]`** covers the hottest query, the 1.2 s poll (`WHERE batchId = ? ORDER BY createdAt`). It also covers the duplicate candidate scan (`WHERE batchId = ? AND status = 'ACCEPTED'`) and any per-category paging, with no sort step.
- **`[batchId, sha256Hash]`** makes exact-duplicate lookups an index probe inside one batch.
- **`[status, updatedAt]`** is an extra index, not in the spec. It lets the stale-job sweeper (`status = 'PROCESSING' AND updatedAt < now() − 10 min`) skip a table scan.
- **`tokenHash` unique** means `DELETE /api/images/:id` can scope the lookup by token in one join, and two batches can never share a token.
- **Enums for `status` and `rejectionCode`.** Postgres enforces the closed set of values. Rejection text always comes from a server-side map, never from a parser or exception message.
- **Bounded column types** (`VARCHAR(255)` filename, `CHAR(64)` hashes, `CHAR(16)` dHash) cap what a bad row can hold.
- **`dHash` is stored as 16 hex chars.** Hamming distance is computed in the app over at most `MAX_IMAGES_PER_BATCH` accepted rows. At larger scale, store it as `BIGINT` and use `bit_count(a # b)` in SQL, or a BK-tree/pgvector bit index for cross-batch search.

---

## 7. Validation pipeline & thresholds

The rules run cheapest-first and the first failure wins. **Any unexpected error marks the row `FAILED` (`PROCESSING_FAILED`)**. A sweeper also fails orphaned `PROCESSING` rows after 10 minutes, for example after a restart, so no row stays stuck.

| # | Rule | Where | Threshold | Code → message |
|---|---|---|---|---|
| 1 | Format & HEIC conversion | API: `file-type` on the first 4100 bytes plus the declared-type check. Worker: re-detect, HEIC dimension pre-check, `heic-convert`, `sharp` decode | JPEG, PNG, HEIC/HEIF only | `UNSUPPORTED_FORMAT` |
| 2 | Size & resolution | after decode | `fileSizeBytes < 50 KB`; `width < 512 \|\| height < 512` (after EXIF rotation) | `FILE_TOO_SMALL`; `LOW_RESOLUTION` "Resolution too low — minimum 512x512px required" |
| 3 | Duplicate / similarity | DB pre-check, then re-checked at commit under a lock | identical `sha256` of the original bytes, **or** dHash Hamming distance ≤ 8 against any `ACCEPTED` photo in the batch | `DUPLICATE_IMAGE` "Too similar to another uploaded photo" |
| 4 | Blur | worker | 256×256 greyscale, 3×3 Laplacian `[0,1,0,1,-4,1,0,1,0]` via `sharp().convolve()`, variance `< 100` | `BLURRY_IMAGE` "Blurry face detected — upload a sharper photo" |
| 5 | Face count | worker, Human/BlazeFace on WASM (box confidence ≥ 0.5) **and** face-mesh verification (mesh score ≥ 0.5), input ≤ 1024 px | `0` → reject; `> 1` → reject | `NO_FACE` "No clear face detected in photo"; `MULTIPLE_FACES` "Multiple faces detected — upload solo photos only" |
| 6 | Face size ratio | worker | `(faceW × faceH) / (imgW × imgH) < 0.05` | `FACE_TOO_SMALL` "Face is too far away — use a closer portrait" |

Implementation notes:

- **The signed Laplacian is rebuilt from two passes.** libvips clamps `uchar` output at 0, so one `convolve()` would throw away every negative response and shrink the variance. The kernel and its negation are convolved separately and recombined as `pos − neg`. This gives the signed Laplacian that the threshold of 100 (the OpenCV convention) assumes.
- **dHash** resizes to 9×8 greyscale and compares horizontally adjacent pixels, giving 64 bits. A resized or re-encoded copy stays within ≤ 8 bits. A mirrored image does not (both cases are tested).
- **Duplicate race:** two near-identical photos finishing on two workers at once could both pass a plain read. Acceptance therefore re-runs rule 3 inside a transaction that holds `pg_advisory_xact_lock(hashtextextended(batchId))`. That lock also works across multiple API instances.
- **Rejected photos are stored as normalised JPEGs**, so the UI can show what was rejected. Files that fail rule 1 store nothing.
- **Two-stage face detection.** BlazeFace alone produced a false positive in UI testing: it scored a coffee mug at 0.51 and accepted a photo with no person in it. Every candidate now also has to pass Human's face-mesh model. That rejected the mug and kept every real face we tested (mesh score 1.00), at a cost of about 1–5 ms per image. See the walkthrough below.
- **Known detector limit:** a collage of many *small* faces can be counted as one face, which gives `FACE_TOO_SMALL` instead of `MULTIPLE_FACES` (still rejected, but with the less precise reason). Ordinary group photos (2–3 people) are counted correctly.
- **Detector choice:** the face ratio uses the largest detected face. BlazeFace boxes are fairly tight around the face, so 0.05 is roughly a head-and-shoulders crop. Tune `THRESHOLDS` in `server/src/config/constants.ts` against a labelled sample before launch.

---

## 8. Security controls

| Area | Control |
|---|---|
| **Authorisation** | Each batch is an anonymous capability. A 256-bit random token is returned once, and only its SHA-256 is stored. Every query includes the scope (`WHERE id = ? AND tokenHash = ?`, or `image.batch.tokenHash = ?`). A missing batch and someone else's batch both return the same **404**. Background jobs re-check that the row still exists, belongs to the batch and is `PROCESSING`. A delete during processing wins through a conditional update, and the orphaned object is removed. |
| **Upload limits** | multer `memoryStorage` (no temp files): 20 files, 25 MB each, no extra fields, fixed part/header limits. `Content-Length` is required and pre-checked. At most 4 multipart parses run at once per process. There is a 60-photo cap per batch and a 600 MB in-memory queue budget, reserved atomically before rows are inserted (503 + `Retry-After` when exceeded). |
| **Type verification** | Magic bytes decide the type, not extensions. The declared `Content-Type` must agree with them. Only empty and `application/octet-stream` count as "no claim", so a mismatch is rejected. The worker re-detects the bytes before decoding. |
| **Decompression bombs** | `sharp(…, { limitInputPixels: 40_000_000 })` on every decode. HEIC dimensions are read from the container **before** `heic-convert` decodes it. Output is capped at 4096 px on the longest edge. |
| **Metadata & polyglots** | Every stored image is rebuilt: `sharp().rotate().jpeg({ quality: 90 })` applies EXIF orientation, and sharp drops EXIF, GPS, XMP and ICC metadata. Original bytes are **never** stored. A test checks that a canary EXIF value is gone. |
| **Parser containment** | All decoders (libvips, libheif, TF.js) run in **forked child processes**, never in the API process. Each child has a V8 heap cap (`--max-old-space-size`) and a **minimal environment** (no DB/S3 credentials), and its stdout/stderr is discarded. The parent enforces a per-task deadline (`SIGKILL` + respawn) and validates every IPC message in both directions. The worker replaces `fetch` with a loader that serves only `models/*.json\|bin` from the installed package and refuses every other URL. |
| **Storage** | Keys are always `batches/{batchId}/{uuid}.jpg`, generated on the server and re-validated against that exact pattern before every S3 call. `PutObject` uses `If-None-Match: *` (create-only). Content type is always `image/jpeg`. Reads use 15-minute signed URLs with `ResponseContentType` pinned. The bucket stays private and is served from the storage origin, not the app origin. |
| **Filenames** | The original name is display-only. Paths, control/bidi/zero-width characters and trailing dots are stripped, Unicode is NFC-normalised, and the length is capped at 255. React escapes it on render. It never reaches a key, path or header. |
| **HTTP hardening** | `helmet` with `default-src 'none'; frame-ancestors 'none'`, HSTS, `no-referrer`, `nosniff`. `X-Powered-By` and ETags are off. `trust proxy` is an exact hop count, never `true`. CORS uses an explicit origin allow-list with `credentials: false`. Auth is a bearer header, never a cookie, so CSRF does not apply. API responses send `Cache-Control: private, no-store`. |
| **Rate limiting** | Per-IP limits on the whole API, batch creation, uploads and deletes. Per-batch and endpoint-wide limits on uploads. Responses use `RateLimit-*` (draft-6) headers and 429 + `Retry-After`. Violations are logged as security events. |
| **Errors & logging** | `pino` writes fixed event names with chosen fields. Error objects are serialised as their class name only, because driver and parser messages can quote their inputs. `authorization`/token paths are redacted. Clients get a generic message plus a correlation ID. Stack traces, SQL and paths are never returned. |
| **Configuration** | zod checks every environment variable at boot and exits naming only the bad variables, never their values. S3 must use HTTPS except for a loopback MinIO in development. Secrets come only from the environment. |
| **Client** | The batch token lives only in memory, never in `localStorage`/`sessionStorage`. Image `src` values must parse as `http(s)` URLs. No `dangerouslySetInnerHTML`. Client-side format and size checks are a convenience; the server is the boundary. |
| **Supply chain** | Exact pinned versions and lockfiles. `file-type` was moved from v16 to **22.3.0** because v16 has an infinite-loop advisory (GHSA-5v7r-6r5c-r473) in a parser that sees untrusted bytes. Face-model weights and WASM load from the pinned packages, never from a CDN. |

### Known gaps (must be closed before production)

1. **Native memory, CPU quota, no network egress and a read-only filesystem for the workers** cannot be enforced portably from Node. `--max-old-space-size` limits only the V8 heap, not libvips or WASM memory. Run the API in a container with `resources.limits` and `readOnlyRootFilesystem`, drop all capabilities, block outbound traffic from the worker except S3, and make the cloud metadata endpoint unreachable.
2. **The rate-limit store is in memory.** It is correct for a single instance only; with N instances you get N× the limit. Before scaling out, pass a shared atomic store (`rate-limit-redis`, or a Postgres-backed store) to `base()` in `middleware/rateLimit.ts`. Keep edge/WAF limits in front as well.
3. **There are no user accounts.** Batch tokens are anonymous capabilities. With real users, replace `batchAuth` with session or JWT auth, add `ownerId` to `UploadBatch`, and put the owner in every query.
4. **No identity or occlusion checks.** The face rules don't verify that every photo shows the *same* person, and they don't reject sunglasses, masks or hats. A face-embedding similarity check (Human `description` model) and an occlusion/landmark check are the natural next rules.
5. **No audit trail is kept.** Security events go to the application log. Ship them to an append-only sink and alert on spikes in 401/404/429 responses.
6. **The Prisma CLI** (dev dependency) pulls `effect` and `deepmerge-ts`, which have open high-severity advisories. They run only during `prisma generate`/`migrate` on developer input, never on the request path. Upgrade when a fixed Prisma 6.x/7.x line ships.
7. **The web app's CSP** must be set by whatever serves `client/dist`: `default-src 'self'; img-src 'self' blob: https://<bucket-origin>; connect-src 'self'; frame-ancestors 'none'`. The Vite dev server needs inline scripts for HMR, so the policy is not applied in development.

---

## 9. Architectural trade-offs at production scale

| Today (frictionless local) | At scale | Seam |
|---|---|---|
| Bytes travel through the API in memory, then over IPC to workers | **Presigned PUT** straight to a *quarantine* prefix with a pinned content type, size and short TTL. A worker validates, then writes the normalised copy to a separate *served* prefix that the upload credential cannot write. The API never holds file bytes. | `StorageService`, `JobQueue` |
| `InProcessJobQueue` (jobs are lost on restart; the sweeper marks them `FAILED`) | **BullMQ/SQS** carrying only `{imageId, batchId, quarantineKey}`, with retries, a dead-letter queue and visibility timeouts. Jobs survive restarts and workers scale on their own. | `JobQueue` interface |
| Forked workers on the API host | A separate **worker deployment** (container per pod, cgroup limits, no egress, read-only root). Optionally a GPU node with `tfjs-node-gpu` for face detection. | `WorkerPool` IPC contract (`queue/types.ts`) |
| 1.2 s polling | **SSE/WebSocket** push on status change (Postgres `LISTEN/NOTIFY` or Redis pub/sub). Polling is kept as a fallback. | `useBatchUploads` |
| Per-request signed URLs, bucketed signing time so URLs are stable between polls | A **CDN with signed cookies/URLs** in front of the private bucket. | `StorageService.readUrl` |
| dHash compared in the app, per batch | `BIGINT` hashes with `bit_count` in SQL, or a BK-tree, for cross-user abuse and duplicate detection. | `rules.ts` |
| In-memory rate limits | Redis/Postgres-backed sliding-window limits plus edge limits. | `middleware/rateLimit.ts` |

**Roadmap: finalize step.** Add `UploadBatch.status` (`OPEN` → `SUBMITTED`) and `POST /api/batches/:batchId/submit`. Submitting should require ≥ 4 accepted photos and nothing still processing, set the status in one conditional `UPDATE`, reject later uploads and deletes for that batch, and enqueue the downstream job with only the accepted `s3Key`s. In the UI it becomes a **Continue** button that is enabled once the target is met.

Other deliberate choices:

- **Prisma 6.19** rather than 7.x: it keeps the classic generator and env-based datasource, so `npx prisma migrate dev` works with no driver-adapter wiring.
- **ESM server.** The patched `file-type` is ESM-only, and running a parser with a known advisory was not acceptable.
- **The WASM TF.js backend** avoids native `tfjs-node` build failures. BlazeFace inference on a 1024 px input takes about 40–60 ms per image on an Apple-silicon laptop. Mesh, iris, emotion and other models are disabled, so only the detector is loaded.
- **One multipart request per ≤ 20 files**, with per-file progress worked out from byte offsets. This avoids N separate requests eating into the per-batch rate limit.
