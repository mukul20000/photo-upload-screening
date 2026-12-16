// #secure
import { useState } from 'react';
import { ImageOff, Info, Loader2, Trash2 } from 'lucide-react';
import { safeImageUrl, type ImageDto } from '../lib/api';
import { REJECTION_COPY } from '../lib/files';

function Thumb({ image }: { image: ImageDto }) {
  const [broken, setBroken] = useState(false);
  const src = safeImageUrl(image.url);
  if (!src || broken) {
    return (
      <div className="flex aspect-square w-full items-center justify-center bg-slate-100">
        <ImageOff className="h-8 w-8 text-slate-300" aria-hidden />
      </div>
    );
  }
  return (
    <img
      src={src}
      alt={image.originalFilename}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setBroken(true)}
      className="aspect-square w-full object-cover"
    />
  );
}

function DeleteButton({ image, onDelete }: { image: ImageDto; onDelete: (id: string) => void }) {
  return (
    <button
      type="button"
      onClick={() => onDelete(image.id)}
      className="absolute right-2 top-2 rounded-full bg-white/90 p-1.5 text-slate-600 opacity-0 shadow transition group-hover:opacity-100 focus:opacity-100 hover:text-rose-600"
      aria-label={`Delete ${image.originalFilename}`}
    >
      <Trash2 className="h-4 w-4" aria-hidden />
    </button>
  );
}

export function AcceptedSection({ images, onDelete }: { images: ImageDto[]; onDelete: (id: string) => void }) {
  if (images.length === 0) return null;
  return (
    <section aria-labelledby="accepted-heading">
      <h3 id="accepted-heading" className="mb-3 text-base font-semibold text-slate-900">
        Accepted Photos <span className="text-slate-400">({images.length})</span>
      </h3>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
        {images.map((image) => (
          <figure key={image.id} className="group relative overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
            <Thumb image={image} />
            <DeleteButton image={image} onDelete={onDelete} />
          </figure>
        ))}
      </div>
    </section>
  );
}

export function RejectedSection({ images, onDelete }: { images: ImageDto[]; onDelete: (id: string) => void }) {
  if (images.length === 0) return null;
  return (
    <section aria-labelledby="rejected-heading">
      <h3 id="rejected-heading" className="text-base font-semibold text-slate-900">
        Some Photos Didn&apos;t Meet Our Guidelines <span className="text-slate-400">({images.length})</span>
      </h3>
      <p className="mb-3 text-sm text-slate-500">Hover a reason to see how to fix it, then delete and upload a better shot.</p>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
        {images.map((image) => {
          const copy = REJECTION_COPY[image.rejectionCode ?? 'PROCESSING_FAILED'];
          const tooltipId = `hint-${image.id}`;
          return (
            <figure key={image.id} className="group relative rounded-xl border border-rose-200 bg-white shadow-sm">
              <div className="overflow-hidden rounded-t-xl opacity-80 grayscale-[35%]">
                <Thumb image={image} />
              </div>
              <DeleteButton image={image} onDelete={onDelete} />
              <figcaption className="relative p-2">
                <span
                  tabIndex={0}
                  aria-describedby={tooltipId}
                  className="peer inline-flex cursor-help items-center gap-1 text-xs font-medium text-rose-700 underline decoration-rose-300 decoration-dotted underline-offset-4 outline-none"
                >
                  <Info className="h-3 w-3" aria-hidden />
                  {copy.label}
                </span>
                <span
                  id={tooltipId}
                  role="tooltip"
                  className="pointer-events-none absolute bottom-full left-2 z-10 mb-1 w-56 rounded-lg bg-slate-900 px-3 py-2 text-xs leading-snug text-white opacity-0 shadow-lg transition peer-hover:opacity-100 peer-focus:opacity-100"
                >
                  {copy.hint}
                </span>
                <p className="mt-1 truncate text-[11px] text-slate-400" title={image.originalFilename}>
                  {image.originalFilename}
                </p>
              </figcaption>
            </figure>
          );
        })}
      </div>
    </section>
  );
}

export function ProcessingSection({ count }: { count: number }) {
  if (count === 0) return null;
  return (
    <section aria-live="polite" className="space-y-3">
      <div className="flex items-center gap-3 rounded-xl border border-brand-100 bg-brand-50 px-4 py-3 text-sm text-brand-700">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
        <span>
          <strong>Hang tight — we&apos;re checking your photos</strong> ({count} remaining)
        </span>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
        {Array.from({ length: count }, (_, i) => (
          <div key={i} className="aspect-square animate-pulse rounded-xl bg-gradient-to-br from-slate-200 to-slate-100 blur-[1px]" />
        ))}
      </div>
    </section>
  );
}
// #secure
