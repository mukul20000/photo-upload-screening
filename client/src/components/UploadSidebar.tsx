// #secure
import { Loader2, Upload } from 'lucide-react';
import type { QueueItem } from '../hooks/useBatchUploads';
import { Dropzone } from './Dropzone';
import { UploadQueue } from './UploadQueue';

interface Props {
  queue: QueueItem[];
  readyCount: number;
  isUploading: boolean;
  onFiles: (files: FileList) => void;
  onRemove: (id: string) => void;
  onUpload: () => void;
}

export function UploadSidebar({ queue, readyCount, isUploading, onFiles, onRemove, onUpload }: Props) {
  return (
    <aside className="flex w-full flex-col gap-5 border-b border-slate-200 bg-white p-6 lg:h-screen lg:w-[360px] lg:flex-none lg:overflow-y-auto lg:border-r lg:border-b-0">
      <div>
        <p className="text-xs font-semibold uppercase tracking-widest text-brand-600">PhotoScreen</p>
        <h1 className="mt-1 text-2xl font-semibold text-slate-900">Upload photos</h1>
        <p className="mt-2 text-sm leading-relaxed text-slate-600">
          Upload <strong>4–10 varied, clear selfies</strong>: different outfits, backgrounds and expressions. Only you in
          the frame, face in focus and well lit.
        </p>
      </div>

      <Dropzone onFiles={onFiles} />

      <button
        type="button"
        onClick={onUpload}
        disabled={isUploading || readyCount === 0}
        className="inline-flex items-center justify-center gap-2 rounded-lg bg-brand-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-brand-700 disabled:cursor-not-allowed disabled:bg-slate-300"
      >
        {isUploading ? (
          <>
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Uploading...
          </>
        ) : (
          <>
            <Upload className="h-4 w-4" aria-hidden /> Upload Files{readyCount > 0 ? ` (${readyCount})` : ''}
          </>
        )}
      </button>

      <UploadQueue items={queue} onRemove={onRemove} />
    </aside>
  );
}
// #secure
