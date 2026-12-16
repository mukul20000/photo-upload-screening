// #secure
import { X } from 'lucide-react';
import { Guidelines } from './components/Guidelines';
import { AcceptedSection, ProcessingSection, RejectedSection } from './components/PhotoGrid';
import { ProgressHeader } from './components/ProgressHeader';
import { UploadSidebar } from './components/UploadSidebar';
import { useBatchUploads } from './hooks/useBatchUploads';

export default function App() {
  const { queue, queueStats, results, isUploading, error, dismissError, addFiles, removeQueued, uploadAll, deletePhoto } =
    useBatchUploads();
  const isEmpty = results.summary.total === 0;

  return (
    <div className="flex min-h-screen flex-col lg:flex-row">
      <UploadSidebar
        queue={queue}
        readyCount={queueStats.ready}
        isUploading={isUploading}
        onFiles={addFiles}
        onRemove={removeQueued}
        onUpload={() => void uploadAll()}
      />

      <main className="flex-1 space-y-6 p-6 lg:h-screen lg:overflow-y-auto lg:p-8">
        <ProgressHeader acceptedCount={results.summary.accepted} processingCount={results.summary.processing} />

        {error && (
          <div role="alert" className="flex items-start justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
            <span>{error}</span>
            <button type="button" onClick={dismissError} aria-label="Dismiss error" className="text-rose-400 hover:text-rose-700">
              <X className="h-4 w-4" aria-hidden />
            </button>
          </div>
        )}

        {isEmpty ? (
          <Guidelines />
        ) : (
          <>
            <ProcessingSection count={results.summary.processing} />
            <AcceptedSection images={results.accepted} onDelete={(id) => void deletePhoto(id)} />
            <RejectedSection images={results.rejected} onDelete={(id) => void deletePhoto(id)} />
          </>
        )}
      </main>
    </div>
  );
}
// #secure
