import React, { useRef, useState } from 'react';
import { ArrowDown, ArrowUp, RefreshCw, Trash2, Upload, X, AlertCircle, Film } from 'lucide-react';
import type { VideoSlot } from '../types';
import {
  formatBytes,
  formatDuration,
  MAX_TOTAL_BYTES,
  WARN_TOTAL_BYTES,
} from '../utils/videoMeta';

interface UploadModalProps {
  isOpen: boolean;
  slots: Array<VideoSlot | null>;
  isLoadingFiles: boolean;
  error: string | null;
  onClearError: () => void;
  onClose: () => void;
  onAddFiles: (files: FileList | File[]) => void;
  onReplaceFile: (slotIndex: number, file: File) => void;
  onRemoveSlot: (slotIndex: number) => void;
  onMoveSlot: (fromIndex: number, toIndex: number) => void;
  onClearAll: () => void;
}

export const UploadModal: React.FC<UploadModalProps> = ({
  isOpen,
  slots,
  isLoadingFiles,
  error,
  onClearError,
  onClose,
  onAddFiles,
  onReplaceFile,
  onRemoveSlot,
  onMoveSlot,
  onClearAll,
}) => {
  const multiInputRef = useRef<HTMLInputElement | null>(null);
  const replaceInputRef = useRef<HTMLInputElement | null>(null);
  const [replaceTargetIndex, setReplaceTargetIndex] = useState<number | null>(null);
  const [isDragActive, setIsDragActive] = useState(false);

  if (!isOpen) return null;

  const filledCount = slots.filter(Boolean).length;
  const totalBytes = slots.reduce((sum, s) => sum + (s ? s.size : 0), 0);
  const isOverTotalLimit = totalBytes > MAX_TOTAL_BYTES;
  const isLargeTotal = totalBytes > WARN_TOTAL_BYTES && !isOverTotalLimit;

  const triggerReplace = (index: number) => {
    setReplaceTargetIndex(index);
    if (replaceInputRef.current) {
      replaceInputRef.current.value = '';
      replaceInputRef.current.click();
    }
  };

  const handleReplaceInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file && replaceTargetIndex !== null) {
      onReplaceFile(replaceTargetIndex, file);
    }
    setReplaceTargetIndex(null);
    e.target.value = '';
  };

  const handleMultiInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      onAddFiles(e.target.files);
    }
    e.target.value = '';
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragActive(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      onAddFiles(e.dataTransfer.files);
    }
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (!isDragActive) setIsDragActive(true);
  };

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragActive(false);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="upload-modal-title"
    >
      <div className="w-full max-w-md max-h-[92dvh] flex flex-col rounded-2xl bg-[#111113] border border-zinc-800 shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3.5 border-b border-zinc-800/80 shrink-0">
          <div>
            <h2
              id="upload-modal-title"
              className="text-base font-semibold tracking-tight text-zinc-100"
            >
              Upload 4 Videos
            </h2>
            <p className="text-xs text-zinc-400 mt-0.5 tabular-nums">
              {filledCount} of 4 loaded
              {totalBytes > 0 ? ` · ${formatBytes(totalBytes)}` : ''}
              {' · '}Stays on your device
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close upload dialog"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800/80 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto thin-scroll p-4 space-y-4">
          {/* Hidden file inputs */}
          <input
            ref={multiInputRef}
            type="file"
            accept="video/*,.mp4,.mov,.m4v,.webm,.mkv,.avi,.3gp"
            multiple
            onChange={handleMultiInputChange}
            className="hidden"
          />
          <input
            ref={replaceInputRef}
            type="file"
            accept="video/*,.mp4,.mov,.m4v,.webm,.mkv,.avi,.3gp"
            onChange={handleReplaceInputChange}
            className="hidden"
          />

          {/* Drop zone */}
          <div
            onDrop={handleDrop}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onClick={() => !isLoadingFiles && multiInputRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if ((e.key === 'Enter' || e.key === ' ') && !isLoadingFiles) {
                e.preventDefault();
                multiInputRef.current?.click();
              }
            }}
            className={`group rounded-xl border border-dashed px-4 py-5 text-center transition-colors cursor-pointer select-none ${
              isDragActive
                ? 'border-blue-500 bg-blue-500/10'
                : 'border-zinc-700 bg-zinc-900/50 hover:border-zinc-500 hover:bg-zinc-900'
            }`}
          >
            <div className="mx-auto w-10 h-10 rounded-full border border-zinc-700 bg-zinc-950 flex items-center justify-center text-zinc-300 group-hover:text-white group-hover:border-zinc-500 transition-colors">
              <Upload className="w-4 h-4" />
            </div>
            <p className="mt-2.5 text-sm font-medium text-zinc-100">
              {isLoadingFiles
                ? 'Reading video details…'
                : filledCount === 4
                ? 'Select videos to replace slots'
                : 'Tap to select videos or drop here'}
            </p>
            <p className="mt-1 text-xs text-zinc-400">
              Pick all 4 at once or add them one by one
            </p>
          </div>

          {/* Error banner */}
          {error && (
            <div className="flex items-start gap-2.5 rounded-xl border border-red-500/40 bg-red-950/40 px-3 py-2.5 text-xs text-red-200">
              <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
              <div className="flex-1 leading-relaxed">{error}</div>
              <button
                type="button"
                onClick={onClearError}
                aria-label="Dismiss error"
                className="text-red-300 hover:text-white p-0.5 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Size warning */}
          {isLargeTotal && !error && (
            <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/35 bg-amber-950/30 px-3 py-2.5 text-xs text-amber-200">
              <AlertCircle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <p className="leading-relaxed">
                Combined size is {formatBytes(totalBytes)}. Processing inside the browser may take longer and use more memory.
              </p>
            </div>
          )}

          {isOverTotalLimit && (
            <div className="flex items-start gap-2.5 rounded-xl border border-red-500/40 bg-red-950/40 px-3 py-2.5 text-xs text-red-200">
              <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
              <p className="leading-relaxed">
                Total size ({formatBytes(totalBytes)}) exceeds the {formatBytes(MAX_TOTAL_BYTES)} browser limit. Please replace with smaller or shorter clips.
              </p>
            </div>
          )}

          {/* Ordered 4 slots */}
          <div className="space-y-2">
            {slots.map((slot, idx) => (
              <div
                key={slot ? slot.id : `empty-${idx}`}
                className="flex items-center gap-2.5 rounded-xl border border-zinc-800 bg-zinc-950/80 p-2"
              >
                {/* Index number */}
                <span className="w-5 text-center font-mono text-xs font-medium text-zinc-400 tabular-nums shrink-0">
                  {idx + 1}
                </span>

                {/* Thumbnail or empty box */}
                <button
                  type="button"
                  onClick={() => triggerReplace(idx)}
                  className="w-9 h-12 rounded-md border border-zinc-800 bg-zinc-900 overflow-hidden shrink-0 flex items-center justify-center hover:border-zinc-600 transition-colors cursor-pointer"
                  aria-label={slot ? `Replace video ${idx + 1}` : `Choose video ${idx + 1}`}
                >
                  {slot ? (
                    slot.thumbnailUrl ? (
                      <img
                        src={slot.thumbnailUrl}
                        alt={`Video ${idx + 1}`}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <Film className="w-4 h-4 text-zinc-400" />
                    )
                  ) : (
                    <span className="text-[11px] text-zinc-600">+</span>
                  )}
                </button>

                {/* File info */}
                <div className="flex-1 min-w-0">
                  {slot ? (
                    <>
                      <p className="text-xs font-medium text-zinc-100 truncate">
                        {slot.name}
                      </p>
                      <p className="text-[11px] text-zinc-400 font-mono tabular-nums mt-0.5 truncate">
                        {formatDuration(slot.duration)} · {formatBytes(slot.size)}
                        {slot.width > 0 && slot.height > 0 ? ` · ${slot.width}×${slot.height}` : ''}
                      </p>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => triggerReplace(idx)}
                      className="text-left text-xs text-zinc-500 hover:text-zinc-300 transition-colors cursor-pointer"
                    >
                      Empty slot — tap to choose video {idx + 1}
                    </button>
                  )}
                </div>

                {/* Controls */}
                {slot ? (
                  <div className="flex items-center gap-0.5 shrink-0">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => onMoveSlot(idx, idx - 1)}
                      aria-label={`Move video ${idx + 1} up`}
                      className="min-h-[36px] min-w-[30px] flex items-center justify-center rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 disabled:opacity-25 disabled:pointer-events-none transition-colors cursor-pointer"
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === slots.length - 1}
                      onClick={() => onMoveSlot(idx, idx + 1)}
                      aria-label={`Move video ${idx + 1} down`}
                      className="min-h-[36px] min-w-[30px] flex items-center justify-center rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 disabled:opacity-25 disabled:pointer-events-none transition-colors cursor-pointer"
                    >
                      <ArrowDown className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => triggerReplace(idx)}
                      aria-label={`Replace video ${idx + 1}`}
                      className="min-h-[36px] min-w-[30px] flex items-center justify-center rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 transition-colors cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onRemoveSlot(idx)}
                      aria-label={`Remove video ${idx + 1}`}
                      className="min-h-[36px] min-w-[30px] flex items-center justify-center rounded-md text-zinc-500 hover:text-red-300 hover:bg-red-950/50 transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => triggerReplace(idx)}
                    className="px-2.5 min-h-[36px] rounded-md border border-zinc-800 bg-zinc-900 text-xs font-medium text-zinc-300 hover:text-white hover:border-zinc-600 transition-colors shrink-0 whitespace-nowrap cursor-pointer"
                  >
                    Add
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-2.5 px-4 py-3 border-t border-zinc-800/80 bg-[#0d0d0f] shrink-0">
          <button
            type="button"
            disabled={filledCount === 0}
            onClick={onClearAll}
            className="min-h-[44px] px-3.5 rounded-xl border border-zinc-800 text-xs font-medium text-zinc-400 hover:text-zinc-100 hover:border-zinc-600 disabled:opacity-35 disabled:pointer-events-none transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Clear All
          </button>
          <button
            type="button"
            onClick={onClose}
            className="flex-1 min-h-[44px] px-4 rounded-xl bg-zinc-100 text-zinc-950 text-sm font-semibold hover:bg-white active:scale-[0.99] transition-all whitespace-nowrap cursor-pointer"
          >
            {filledCount === 4 ? 'Done' : 'Close'}
          </button>
        </div>
      </div>
    </div>
  );
};
