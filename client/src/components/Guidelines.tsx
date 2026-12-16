// #secure
import { useState } from 'react';
import { Ban, CheckCircle2, ChevronDown } from 'lucide-react';

const REQUIREMENTS = [
  'Only you in the photo — solo portraits',
  'Face clearly visible, in focus and well lit',
  'Head and shoulders fill a good part of the frame',
  'Varied outfits, backgrounds and expressions',
  'At least 512 × 512 px, JPG, PNG or HEIC',
];

const RESTRICTIONS = [
  'No group photos or other people in the frame',
  'No blurry, dark or heavily filtered photos',
  'No sunglasses, masks or hands covering your face',
  'No screenshots, thumbnails or heavily compressed images',
  'No near-identical shots of the same pose',
];

function Card({ title, items, tone }: { title: string; items: string[]; tone: 'good' | 'bad' }) {
  const [open, setOpen] = useState(true);
  const Icon = tone === 'good' ? CheckCircle2 : Ban;
  const color = tone === 'good' ? 'text-emerald-600' : 'text-rose-600';
  return (
    <section className="rounded-2xl border border-slate-200 bg-white shadow-sm">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center justify-between px-5 py-4 text-left"
      >
        <span className="flex items-center gap-2 font-semibold text-slate-900">
          <Icon className={`h-5 w-5 ${color}`} aria-hidden /> {title}
        </span>
        <ChevronDown className={`h-5 w-5 text-slate-400 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden />
      </button>
      {open && (
        <ul className="space-y-2 border-t border-slate-100 px-5 py-4">
          {items.map((item) => (
            <li key={item} className="flex items-start gap-2 text-sm text-slate-600">
              <Icon className={`mt-0.5 h-4 w-4 flex-none ${color}`} aria-hidden /> {item}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function Guidelines() {
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Card title="Photo Requirements" items={REQUIREMENTS} tone="good" />
      <Card title="Photo Restrictions" items={RESTRICTIONS} tone="bad" />
    </div>
  );
}
// #secure
