// #secure
/**
 * Typed API client. The batch token is a bearer capability held in memory only (never
 * localStorage/sessionStorage), so it is not persisted where other scripts could read it later.
 * Server-side validation remains the security boundary; nothing here is trusted by the API.
 */

export type ImageStatus = 'PENDING' | 'PROCESSING' | 'ACCEPTED' | 'REJECTED' | 'FAILED';
export type RejectionCode =
  | 'UNSUPPORTED_FORMAT'
  | 'FILE_TOO_SMALL'
  | 'LOW_RESOLUTION'
  | 'DUPLICATE_IMAGE'
  | 'BLURRY_IMAGE'
  | 'NO_FACE'
  | 'MULTIPLE_FACES'
  | 'FACE_TOO_SMALL'
  | 'PROCESSING_FAILED';

export interface ImageDto {
  id: string;
  originalFilename: string;
  status: ImageStatus;
  rejectionCode: RejectionCode | null;
  rejectionReason: string | null;
  width: number | null;
  height: number | null;
  url: string | null;
  createdAt: string;
}

export interface BatchImages {
  summary: { total: number; accepted: number; rejected: number; processing: number };
  accepted: ImageDto[];
  rejected: ImageDto[];
  processing: ImageDto[];
}

export interface BatchSession {
  batchId: string;
  token: string;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function readError(response: Response): Promise<ApiError> {
  let message = 'Something went wrong — please try again';
  try {
    const body: unknown = await response.json();
    const candidate = (body as { error?: { message?: unknown } })?.error?.message;
    if (typeof candidate === 'string' && candidate.length <= 200) message = candidate;
  } catch {
    /* non-JSON error body — keep the generic message */
  }
  if (response.status === 429) message = 'Too many requests — please wait a moment and try again';
  return new ApiError(response.status, message);
}

const auth = (session: BatchSession) => ({ Authorization: `Bearer ${session.token}` });

export async function createBatch(): Promise<BatchSession> {
  const response = await fetch('/api/batches', { method: 'POST', credentials: 'omit' });
  if (!response.ok) throw await readError(response);
  const body = (await response.json()) as { batchId?: unknown; token?: unknown };
  if (typeof body.batchId !== 'string' || typeof body.token !== 'string') throw new ApiError(500, 'Unexpected server response');
  return { batchId: body.batchId, token: body.token };
}

export async function fetchBatchImages(session: BatchSession, signal?: AbortSignal): Promise<BatchImages> {
  const response = await fetch(`/api/batches/${encodeURIComponent(session.batchId)}/images`, {
    headers: auth(session),
    credentials: 'omit',
    cache: 'no-store',
    signal,
  });
  if (!response.ok) throw await readError(response);
  return (await response.json()) as BatchImages;
}

export async function deleteImage(session: BatchSession, imageId: string): Promise<void> {
  const response = await fetch(`/api/images/${encodeURIComponent(imageId)}`, {
    method: 'DELETE',
    headers: auth(session),
    credentials: 'omit',
  });
  if (!response.ok && response.status !== 404) throw await readError(response);
}

/**
 * Uploads files in one multipart request via XHR (fetch has no upload progress events).
 * `onProgress` receives bytes sent so far; the caller maps them onto individual files.
 */
export function uploadFiles(
  session: BatchSession,
  files: File[],
  onProgress: (loaded: number, total: number) => void,
): { promise: Promise<ImageDto[]>; abort: () => void } {
  const xhr = new XMLHttpRequest();
  const promise = new Promise<ImageDto[]>((resolve, reject) => {
    const form = new FormData();
    for (const file of files) form.append('files', file, file.name);
    xhr.open('POST', `/api/batches/${encodeURIComponent(session.batchId)}/images`);
    xhr.setRequestHeader('Authorization', `Bearer ${session.token}`);
    xhr.withCredentials = false;
    xhr.responseType = 'json';
    xhr.timeout = 10 * 60_000;
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded, event.total);
    };
    xhr.onload = () => {
      if (xhr.status === 202) {
        const images = (xhr.response as { images?: unknown } | null)?.images;
        resolve(Array.isArray(images) ? (images as ImageDto[]) : []);
        return;
      }
      const candidate = (xhr.response as { error?: { message?: unknown } } | null)?.error?.message;
      const message =
        xhr.status === 429
          ? 'Too many uploads — please wait a moment and try again'
          : typeof candidate === 'string' && candidate.length <= 200
            ? candidate
            : 'Upload failed — please try again';
      reject(new ApiError(xhr.status, message));
    };
    xhr.onerror = () => reject(new ApiError(0, 'Network error — check your connection and retry'));
    xhr.ontimeout = () => reject(new ApiError(0, 'Upload timed out — please retry'));
    xhr.onabort = () => reject(new ApiError(0, 'Upload cancelled'));
    xhr.send(form);
  });
  return { promise, abort: () => xhr.abort() };
}

/** Only http(s) URLs may reach an <img src>; anything else renders the placeholder. */
export function safeImageUrl(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw, window.location.origin);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}
// #secure
