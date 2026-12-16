// #secure
import { useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { ImagePlus } from 'lucide-react';
import { ACCEPT_ATTRIBUTE } from '../lib/files';

interface Props {
  disabled?: boolean;
  onFiles: (files: FileList) => void;
}

export function Dropzone({ disabled = false, onFiles }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  const open = () => {
    if (!disabled) inputRef.current?.click();
  };

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    if (!disabled && event.dataTransfer.files.length > 0) onFiles(event.dataTransfer.files);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      open();
    }
  };

  return (
    <div
      role="button"
      tabIndex={disabled ? -1 : 0}
      aria-disabled={disabled}
      aria-label="Add photos: drop files here or press to browse"
      onClick={open}
      onKeyDown={onKeyDown}
      onDragOver={(e) => {
        e.preventDefault();
        if (!disabled) setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
      className={[
        'flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed px-4 py-8 text-center transition',
        dragging ? 'border-brand-500 bg-brand-50' : 'border-slate-300 bg-white hover:border-brand-500 hover:bg-brand-50/50',
        disabled ? 'cursor-not-allowed opacity-60' : '',
      ].join(' ')}
    >
      <ImagePlus className="h-8 w-8 text-brand-600" aria-hidden />
      <p className="text-sm font-medium text-slate-800">Drag &amp; drop photos here</p>
      <p className="text-xs text-slate-500">or click to browse · JPG, PNG, HEIC · up to 25 MB each</p>
      <input
        ref={inputRef}
        type="file"
        multiple
        accept={ACCEPT_ATTRIBUTE}
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) onFiles(e.target.files);
          e.target.value = '';
        }}
      />
    </div>
  );
}
// #secure
