// #secure
import { randomUUID } from 'node:crypto';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { config } from '../config/env.js';

/**
 * S3-compatible object storage (AWS S3, Cloudflare R2, Supabase Storage, MinIO).
 *
 * - Keys are generated server-side only: batches/{batchId}/{uuid}.jpg (FU-3).
 * - Every key read back from the database is re-validated against that exact format
 *   before it reaches an S3 call (FU-11).
 * - Objects are always normalised JPEGs; the Content-Type is a server constant (FU-8).
 * - Reads go through short-lived signed URLs unless a public CDN base URL is configured.
 */
export interface StorageService {
  buildKey(batchId: string): string;
  putJpeg(key: string, body: Buffer): Promise<void>;
  delete(key: string): Promise<void>;
  readUrl(key: string): Promise<string>;
  publicUrlFor(key: string): string | null;
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const KEY_PATTERN = new RegExp(`^batches/${UUID}/${UUID}\\.jpg$`);
const UUID_PATTERN = new RegExp(`^${UUID}$`);

/** Server-side maximum lifetime for signed reads; callers cannot extend it. */
const SIGNED_URL_TTL_SECONDS = 15 * 60;
/**
 * Signatures are computed against the start of a 5-minute bucket so the URL stays
 * byte-identical across the client's 1.2 s polls (no image reloads/flicker), while
 * every URL still expires at most 15 minutes after it was issued.
 */
const SIGNING_BUCKET_MS = 5 * 60 * 1000;
const JPEG_CONTENT_TYPE = 'image/jpeg';

export function assertValidKey(key: unknown): asserts key is string {
  if (typeof key !== 'string' || !KEY_PATTERN.test(key)) {
    throw new Error('StorageKeyRejected');
  }
}

class S3StorageService implements StorageService {
  private readonly client: S3Client;

  constructor() {
    this.client = new S3Client({
      region: config.S3_REGION,
      endpoint: config.S3_ENDPOINT,
      forcePathStyle: config.S3_FORCE_PATH_STYLE,
      credentials: {
        accessKeyId: config.AWS_ACCESS_KEY_ID,
        secretAccessKey: config.AWS_SECRET_ACCESS_KEY,
      },
      // Bound every remote call; the SDK verifies TLS certificates by default and no
      // option here weakens that.
      requestHandler: { requestTimeout: 30_000, connectionTimeout: 5_000 },
      maxAttempts: 3,
    });
  }

  buildKey(batchId: string): string {
    if (!UUID_PATTERN.test(batchId)) throw new Error('StorageKeyRejected');
    const key = `batches/${batchId}/${randomUUID()}.jpg`;
    assertValidKey(key);
    return key;
  }

  async putJpeg(key: string, body: Buffer): Promise<void> {
    assertValidKey(key);
    await this.client.send(
      new PutObjectCommand({
        Bucket: config.S3_BUCKET,
        Key: key,
        Body: body,
        ContentType: JPEG_CONTENT_TYPE,
        ContentLength: body.length,
        CacheControl: 'private, max-age=900',
        // Create-only: a key is never overwritten after validation (FU-8b).
        ...(config.S3_CONDITIONAL_WRITES ? { IfNoneMatch: '*' } : {}),
      }),
    );
  }

  async delete(key: string): Promise<void> {
    assertValidKey(key);
    await this.client.send(new DeleteObjectCommand({ Bucket: config.S3_BUCKET, Key: key }));
  }

  publicUrlFor(key: string): string | null {
    assertValidKey(key);
    if (!config.S3_PUBLIC_BASE_URL) return null;
    return new URL(key, config.S3_PUBLIC_BASE_URL.endsWith('/') ? config.S3_PUBLIC_BASE_URL : `${config.S3_PUBLIC_BASE_URL}/`).toString();
  }

  async readUrl(key: string): Promise<string> {
    assertValidKey(key);
    const publicUrl = this.publicUrlFor(key);
    if (publicUrl) return publicUrl;
    const signingDate = new Date(Math.floor(Date.now() / SIGNING_BUCKET_MS) * SIGNING_BUCKET_MS);
    return getSignedUrl(
      this.client,
      new GetObjectCommand({
        Bucket: config.S3_BUCKET,
        Key: key,
        // Pin the served type and disposition server-side regardless of stored metadata.
        ResponseContentType: JPEG_CONTENT_TYPE,
        ResponseContentDisposition: 'inline; filename="photo.jpg"',
      }),
      { expiresIn: SIGNED_URL_TTL_SECONDS, signingDate },
    );
  }
}

export const storage: StorageService = new S3StorageService();
// #secure
