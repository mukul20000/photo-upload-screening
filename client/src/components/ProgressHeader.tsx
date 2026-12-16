// #secure
import { TARGET_PHOTOS } from '../lib/files';

export function ProgressHeader({ acceptedCount, processingCount }: { acceptedCount: number; processingCount: number }) {
  const filled = Math.min(acceptedCount, TARGET_PHOTOS);
  const complete = acceptedCount >= TARGET_PHOTOS;
  return (
    <header className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Your photo set</h2>
          <p className="text-sm text-slate-500">
            {complete ? 'You have enough great photos — nice work!' : `Aim for ${TARGET_PHOTOS} accepted photos for the best results.`}
          </p>
        </div>
        <span
          className={[
            'rounded-full px-3 py-1 text-sm font-semibold tabular-nums',
            complete ? 'bg-emerald-100 text-emerald-700' : 'bg-brand-100 text-brand-700',
          ].join(' ')}
          aria-live="polite"
        >
          {acceptedCount} of {TARGET_PHOTOS}
          {processingCount > 0 ? ` · ${processingCount} checking` : ''}
        </span>
      </div>
      <div
        className="mt-4 grid gap-1.5"
        style={{ gridTemplateColumns: `repeat(${TARGET_PHOTOS}, minmax(0, 1fr))` }}
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={TARGET_PHOTOS}
        aria-valuenow={filled}
        aria-label="Accepted photos"
      >
        {Array.from({ length: TARGET_PHOTOS }, (_, i) => (
          <div key={i} className={['h-2 rounded-full transition-colors', i < filled ? 'bg-brand-600' : 'bg-slate-200'].join(' ')} />
        ))}
      </div>
    </header>
  );
}
// #secure
