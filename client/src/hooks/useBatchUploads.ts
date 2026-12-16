// #secure
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ApiError,
  createBatch,
  deleteImage,
  fetchBatchImages,
  uploadFiles,
  type BatchImages,
  type BatchSession,
  type ImageDto,
} from '../lib/api';
import { MAX_FILES_PER_REQUEST, isHeic, validateClientFile } from '../lib/files';

export type QueueStatus = 'ready' | 'invalid' | 'uploading' | 'uploaded' | 'error';

export interface QueueItem {
  id: string;
  file: File;
  name: string;
  size: number;
  heic: boolean;
  /** Object URL for the preview; null while converting HEIC or when no preview is possible. */
  previewUrl: string | null;
  previewState: 'loading' | 'ready' | 'unavailable';
  status: QueueStatus;
  progress: number;
  message: string | null;
}

const POLL_INTERVAL_MS = 1200;
const MAX_QUEUE_ITEMS = 60;
const UPLOADED_LINGER_MS = 1500;
const EMPTY: BatchImages = { summary: { total: 0, accepted: 0, rejected: 0, processing: 0 }, accepted: [], rejected: [], processing: [] };

function summarize(images: Omit<BatchImages, 'summary'>): BatchImages {
  return {
    ...images,
    summary: {
      total: images.accepted.length + images.rejected.length + images.processing.length,
      accepted: images.accepted.length,
      rejected: images.rejected.length,
      processing: images.processing.length,
    },
  };
}

function without(results: BatchImages, ids: Set<string>): BatchImages {
  if (ids.size === 0) return results;
  return summarize({
    accepted: results.accepted.filter((i) => !ids.has(i.id)),
    rejected: results.rejected.filter((i) => !ids.has(i.id)),
    processing: results.processing.filter((i) => !ids.has(i.id)),
  });
}

function mergeUploaded(results: BatchImages, uploaded: ImageDto[]): BatchImages {
  const known = new Set([...results.accepted, ...results.rejected, ...results.processing].map((i) => i.id));
  const fresh = uploaded.filter((i) => !known.has(i.id));
  return summarize({
    accepted: results.accepted,
    rejected: [...results.rejected, ...fresh.filter((i) => i.status === 'REJECTED' || i.status === 'FAILED')],
    processing: [...results.processing, ...fresh.filter((i) => i.status === 'PROCESSING' || i.status === 'PENDING')],
  });
}

async function buildHeicPreview(file: File): Promise<string | null> {
  try {
    // Lazy-loaded: the HEIC decoder is only downloaded when a HEIC file is chosen.
    const { default: heic2any } = await import('heic2any');
    const converted = await heic2any({ blob: file, toType: 'image/jpeg', quality: 0.6 });
    const blob = Array.isArray(converted) ? converted[0] : converted;
    return blob ? URL.createObjectURL(blob) : null;
  } catch {
    return null; // Fall back to the HEIC badge.
  }
}

export function useBatchUploads() {
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [results, setResults] = useState<BatchImages>(EMPTY);
  const [isUploading, setIsUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pollTick, setPollTick] = useState(0);

  const sessionRef = useRef<BatchSession | null>(null);
  const pendingDeletes = useRef<Set<string>>(new Set());
  const objectUrls = useRef<Set<string>>(new Set());
  const mounted = useRef(true);

  // Revoke every preview URL on unmount.
  useEffect(() => {
    mounted.current = true;
    const urls = objectUrls.current;
    return () => {
      mounted.current = false;
      for (const url of urls) URL.revokeObjectURL(url);
      urls.clear();
    };
  }, []);

  const trackUrl = (url: string | null) => {
    if (url) objectUrls.current.add(url);
    return url;
  };
  const revokeUrl = (url: string | null) => {
    if (url && objectUrls.current.delete(url)) URL.revokeObjectURL(url);
  };

  const updateItem = useCallback((id: string, patch: Partial<QueueItem>) => {
    setQueue((items) => items.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  }, []);

  const addFiles = useCallback(
    (incoming: FileList | File[]) => {
      const files = Array.from(incoming);
      setQueue((items) => {
        const room = Math.max(0, MAX_QUEUE_ITEMS - items.length);
        if (files.length > room) setError(`You can queue up to ${MAX_QUEUE_ITEMS} photos at a time.`);
        const added: QueueItem[] = files.slice(0, room).map((file) => {
          const problem = validateClientFile(file);
          const heic = isHeic(file);
          const canPreview = problem === null && !heic;
          return {
            id: crypto.randomUUID(),
            file,
            name: file.name,
            size: file.size,
            heic,
            previewUrl: canPreview ? trackUrl(URL.createObjectURL(file)) : null,
            previewState: canPreview ? 'ready' : problem === null && heic ? 'loading' : 'unavailable',
            status: problem ? 'invalid' : 'ready',
            progress: 0,
            message: problem,
          };
        });
        // HEIC previews convert asynchronously; Chrome/Firefox cannot render HEIC natively.
        for (const item of added) {
          if (item.previewState !== 'loading') continue;
          void buildHeicPreview(item.file).then((url) => {
            if (!mounted.current) {
              if (url) URL.revokeObjectURL(url);
              return;
            }
            updateItem(item.id, { previewUrl: trackUrl(url), previewState: url ? 'ready' : 'unavailable' });
          });
        }
        return [...items, ...added];
      });
    },
    [updateItem],
  );

  const removeQueued = useCallback((id: string) => {
    setQueue((items) => {
      const target = items.find((i) => i.id === id);
      if (!target || target.status === 'uploading') return items;
      revokeUrl(target.previewUrl);
      return items.filter((i) => i.id !== id);
    });
  }, []);

  const ensureSession = useCallback(async (): Promise<BatchSession> => {
    if (sessionRef.current) return sessionRef.current;
    const session = await createBatch();
    sessionRef.current = session;
    return session;
  }, []);

  const uploadAll = useCallback(async () => {
    if (isUploading) return;
    const ready = queue.filter((item) => item.status === 'ready' || item.status === 'error');
    if (ready.length === 0) return;
    setIsUploading(true);
    setError(null);
    try {
      const session = await ensureSession();
      for (let start = 0; start < ready.length; start += MAX_FILES_PER_REQUEST) {
        const chunk = ready.slice(start, start + MAX_FILES_PER_REQUEST);
        const ids = new Set(chunk.map((c) => c.id));
        setQueue((items) => items.map((i) => (ids.has(i.id) ? { ...i, status: 'uploading', progress: 0, message: null } : i)));

        // Multipart parts are sent in order, so overall bytes map onto files by cumulative offset.
        const offsets: number[] = [];
        let cumulative = 0;
        for (const c of chunk) {
          offsets.push(cumulative);
          cumulative += c.size;
        }
        const totalFileBytes = cumulative;
        const { promise } = uploadFiles(
          session,
          chunk.map((c) => c.file),
          (loaded, total) => {
            const sentFileBytes = (loaded / total) * totalFileBytes;
            setQueue((items) =>
              items.map((i) => {
                const index = chunk.findIndex((c) => c.id === i.id);
                if (index === -1) return i;
                const fileSent = Math.min(Math.max(sentFileBytes - offsets[index]!, 0), i.size);
                return { ...i, progress: Math.round((fileSent / Math.max(i.size, 1)) * 100) };
              }),
            );
          },
        );
        try {
          const uploaded = await promise;
          setQueue((items) => items.map((i) => (ids.has(i.id) ? { ...i, status: 'uploaded', progress: 100 } : i)));
          setResults((current) => mergeUploaded(current, uploaded));
          setPollTick((t) => t + 1);
          // Let the user see the completed state briefly, then clear those rows.
          window.setTimeout(() => {
            setQueue((items) => {
              for (const i of items) if (ids.has(i.id)) revokeUrl(i.previewUrl);
              return items.filter((i) => !ids.has(i.id));
            });
          }, UPLOADED_LINGER_MS);
        } catch (err) {
          const message = err instanceof ApiError ? err.message : 'Upload failed — please try again';
          setQueue((items) => items.map((i) => (ids.has(i.id) ? { ...i, status: 'error', progress: 0, message } : i)));
          setError(message);
        }
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not start an upload session — please retry');
    } finally {
      setIsUploading(false);
    }
  }, [ensureSession, isUploading, queue]);

  // Poll every 1.2 s while anything is processing; stop as soon as processing === 0.
  const shouldPoll = results.summary.processing > 0;
  useEffect(() => {
    const session = sessionRef.current;
    if (!session || !shouldPoll) return;
    const controller = new AbortController();
    let timer: number | undefined;
    let stopped = false;
    const tick = async () => {
      try {
        const next = await fetchBatchImages(session, controller.signal);
        if (stopped) return;
        setResults(without(next, pendingDeletes.current));
        if (next.summary.processing === 0) return;
      } catch (err) {
        if (stopped || (err instanceof DOMException && err.name === 'AbortError')) return;
        // Transient failure: keep polling, the next tick may succeed.
      }
      if (!stopped) timer = window.setTimeout(() => void tick(), POLL_INTERVAL_MS);
    };
    timer = window.setTimeout(() => void tick(), POLL_INTERVAL_MS);
    return () => {
      stopped = true;
      controller.abort();
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [shouldPoll, pollTick]);

  const deletePhoto = useCallback(async (imageId: string) => {
    const session = sessionRef.current;
    if (!session) return;
    let snapshot: BatchImages | null = null;
    pendingDeletes.current.add(imageId);
    // Optimistic: remove immediately, roll back on failure.
    setResults((current) => {
      snapshot = current;
      return without(current, new Set([imageId]));
    });
    try {
      await deleteImage(session, imageId);
    } catch (err) {
      pendingDeletes.current.delete(imageId);
      setError(err instanceof ApiError ? err.message : 'Could not delete the photo — please retry');
      if (snapshot) setResults(snapshot);
      try {
        setResults(without(await fetchBatchImages(session), pendingDeletes.current));
      } catch {
        /* keep the rolled-back snapshot */
      }
    } finally {
      pendingDeletes.current.delete(imageId);
    }
  }, []);

  const queueStats = useMemo(
    () => ({
      ready: queue.filter((i) => i.status === 'ready' || i.status === 'error').length,
      invalid: queue.filter((i) => i.status === 'invalid').length,
    }),
    [queue],
  );

  return {
    queue,
    queueStats,
    results,
    isUploading,
    error,
    dismissError: () => setError(null),
    addFiles,
    removeQueued,
    uploadAll,
    deletePhoto,
  };
}
// #secure
