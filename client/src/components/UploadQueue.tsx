// #secure
import { AlertCircle, CheckCircle2, Loader2, X } from 'lucide-react';
import type { QueueItem } from '../hooks/useBatchUploads';
import { formatBytes } from '../lib/files';

function Preview({ item }: { item: QueueItem }) {
  if (item.previewUrl) {
    return <img src={item.previewUrl} alt="" className="h-12 w-12 flex-none rounded-md object-cover" />;
  }
  if (item.previewState === 'loading') {
    return (
      <div className="flex h-12 w-12 flex-none items-center justify-center rounded-md bg-slate-100">
        <Loader2 className="h-4 w-4 animate-spin text-slate-400" aria-hidden />
      </div>
    );
  }
  return (
    <div className="flex h-12 w-12 flex-none items-center justify-center rounded-md bg-slate-200 text-[10px] font-bold tracking-wide text-slate-600">
      {item.heic ? 'HEIC' : 'FILE'}
    </div>
  );
}

function StatusLine({ item }: { item: QueueItem }) {
  switch (item.status) {
    case 'invalid':
    case 'error':
      return (
        <p className="flex items-center gap-1 text-xs text-rose-600">
          <AlertCircle className="h-3 w-3" aria-hidden />
          {item.message}
        </p>
      );
    case 'uploaded':
      return (
        <p className="flex items-center gap-1 text-xs text-emerald-600">
          <CheckCircle2 className="h-3 w-3" aria-hidden /> Uploaded — checking…
        </p>
      );
    case 'uploading':
      return (
        <div className="mt-1 flex items-center gap-2">
          <div
            className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-200"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={item.progress}
            aria-label={`Uploading ${item.name}`}
          >
            <div className="h-full rounded-full bg-brand-600 transition-all" style={{ width: `${item.progress}%` }} />
          </div>
          <span className="w-8 text-right text-xs tabular-nums text-slate-500">{item.progress}%</span>
        </div>
      );
    default:
      return <p className="text-xs text-slate-500">{formatBytes(item.size)} · ready</p>;
  }
}

export function UploadQueue({ items, onRemove }: { items: QueueItem[]; onRemove: (id: string) => void }) {
  if (items.length === 0) return null;
  return (
    <ul className="flex flex-col gap-2" aria-label="Upload queue">
      {items.map((item) => (
        <li key={item.id} className="flex items-center gap-3 rounded-lg border border-slate-200 bg-white p-2">
          <Preview item={item} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium text-slate-800" title={item.name}>
              {item.name}
            </p>
            <StatusLine item={item} />
          </div>
          {item.status !== 'uploading' && item.status !== 'uploaded' && (
            <button
              type="button"
              onClick={() => onRemove(item.id)}
              className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              aria-label={`Remove ${item.name} from queue`}
            >
              <X className="h-4 w-4" aria-hidden />
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}
// #secure
