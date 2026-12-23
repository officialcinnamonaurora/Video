import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  Film,
  Pause,
  Play,
  RotateCcw,
  Upload,
  X,
} from 'lucide-react';
import { UploadModal } from './components/UploadModal';
import { MismatchModal } from './components/MismatchModal';
import type { CombineProgress, MatchReport, VideoSlot } from './types';
import {
  createVideoSlot,
  formatDuration,
  revokeSlotUrl,
  validateVideoFile,
} from './utils/videoMeta';
import {
  runCombine,
  stageAndInspectVideos,
  type StagedCombineSession,
} from './utils/ffmpegEngine';

const EMPTY_SLOTS: Array<VideoSlot | null> = [null, null, null, null];

export default function App() {
  const [slots, setSlots] = useState<Array<VideoSlot | null>>(EMPTY_SLOTS);
  const [isUploadOpen, setIsUploadOpen] = useState(true);
  const [isLoadingFiles, setIsLoadingFiles] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  // Playback state
  const [activeIndex, setActiveIndex] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [autoplayBlocked, setAutoplayBlocked] = useState<boolean>(false);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [activeDuration, setActiveDuration] = useState<number>(0);

  // Combine state
  const [progress, setProgress] = useState<CombineProgress>({
    phase: 'idle',
    percent: 0,
    message: '',
  });
  const [combineError, setCombineError] = useState<string | null>(null);
  const [mismatchReport, setMismatchReport] = useState<MatchReport | null>(null);
  const [lastDownload, setLastDownload] = useState<{ url: string; name: string } | null>(null);

  const videoRefs = useRef<Array<HTMLVideoElement | null>>([null, null, null, null]);
  const stagedSessionRef = useRef<StagedCombineSession | null>(null);
  const slotsRef = useRef<Array<VideoSlot | null>>(EMPTY_SLOTS);
  const lastDownloadRef = useRef<{ url: string; name: string } | null>(null);
  const autoCloseTimerRef = useRef<number | null>(null);
  const shouldPlayIndexRef = useRef<number | null>(null);

  slotsRef.current = slots;
  lastDownloadRef.current = lastDownload;

  const loadedCount = slots.filter(Boolean).length;
  const allLoaded = loadedCount === 4;
  const isBusyCombining =
    progress.phase === 'loading' ||
    progress.phase === 'inspecting' ||
    progress.phase === 'writing' ||
    progress.phase === 'combining' ||
    progress.phase === 'reading';

  // Cleanup object URLs & staged session on unmount
  useEffect(() => {
    return () => {
      if (autoCloseTimerRef.current) {
        window.clearTimeout(autoCloseTimerRef.current);
      }
      slotsRef.current.forEach((s) => revokeSlotUrl(s));
      if (lastDownloadRef.current?.url) {
        URL.revokeObjectURL(lastDownloadRef.current.url);
      }
      if (stagedSessionRef.current) {
        stagedSessionRef.current.cleanup().catch(() => {});
        stagedSessionRef.current = null;
      }
    };
  }, []);

  // Pause all videos except optional target index
  const pauseAllVideos = useCallback((exceptIndex?: number) => {
    videoRefs.current.forEach((el, idx) => {
      if (el && idx !== exceptIndex) {
        if (!el.paused) el.pause();
      }
    });
  }, []);

  const attemptPlayAtIndex = useCallback(
    (index: number, resetTime: boolean) => {
      const targetSlot = slotsRef.current[index];
      if (!targetSlot) return;

      pauseAllVideos(index);
      setActiveIndex(index);
      setAutoplayBlocked(false);

      const video = videoRefs.current[index];
      if (!video) {
        shouldPlayIndexRef.current = index;
        return;
      }

      if (resetTime) {
        try {
          video.currentTime = 0;
        } catch {
          // ignore if metadata not yet seekable
        }
        setCurrentTime(0);
      }

      video.muted = false;
      const playPromise = video.play();
      if (playPromise && typeof playPromise.then === 'function') {
        playPromise
          .then(() => {
            setIsPlaying(true);
            setAutoplayBlocked(false);
          })
          .catch((err) => {
            const name = err?.name || '';
            if (name === 'NotAllowedError') {
              setIsPlaying(false);
              setAutoplayBlocked(true);
            } else {
              setIsPlaying(false);
            }
          });
      }
    },
    [pauseAllVideos]
  );

  // If videos changed from <4 to 4, attempt starting playback from video 1 after modal closes
  useEffect(() => {
    if (shouldPlayIndexRef.current !== null && slots[shouldPlayIndexRef.current]) {
      const idx = shouldPlayIndexRef.current;
      shouldPlayIndexRef.current = null;
      attemptPlayAtIndex(idx, true);
    }
  }, [slots, attemptPlayAtIndex]);

  // Clear stale download link when slots change
  const clearPreviousOutput = useCallback(() => {
    setCombineError(null);
    if (progress.phase === 'done' || progress.phase === 'error') {
      setProgress({ phase: 'idle', percent: 0, message: '' });
    }
    setLastDownload((prev) => {
      if (prev?.url) URL.revokeObjectURL(prev.url);
      return null;
    });
  }, [progress.phase]);

  const scheduleAutoCloseIfComplete = useCallback(
    (prevCount: number, nextCount: number) => {
      if (prevCount < 4 && nextCount === 4) {
        if (autoCloseTimerRef.current) {
          window.clearTimeout(autoCloseTimerRef.current);
        }
        autoCloseTimerRef.current = window.setTimeout(() => {
          setIsUploadOpen(false);
          setActiveIndex(0);
          setCurrentTime(0);
          attemptPlayAtIndex(0, true);
        }, 260);
      }
    },
    [attemptPlayAtIndex]
  );

  const handleAddFiles = useCallback(
    async (fileList: FileList | File[]) => {
      const incoming = Array.from(fileList);
      if (incoming.length === 0) return;

      setUploadError(null);
      setIsLoadingFiles(true);

      const errors: string[] = [];
      const createdSlots: VideoSlot[] = [];

      // Validate and extract metadata
      for (const file of incoming) {
        const validationErr = validateVideoFile(file);
        if (validationErr) {
          errors.push(validationErr);
          continue;
        }
        try {
          const slot = await createVideoSlot(file);
          createdSlots.push(slot);
        } catch (err) {
          errors.push(err instanceof Error ? err.message : `Could not read "${file.name}".`);
        }
      }

      if (createdSlots.length > 0) {
        clearPreviousOutput();
        const prevCount = slotsRef.current.filter(Boolean).length;

        setSlots((prev) => {
          const next = [...prev];
          let used = 0;

          // Fill empty slots first in order
          for (let i = 0; i < 4 && used < createdSlots.length; i++) {
            if (!next[i]) {
              next[i] = createdSlots[used++];
            }
          }

          // If all slots were already full and user picked files, replace from slot 1 onward
          if (prevCount === 4 && used === 0) {
            for (let i = 0; i < 4 && used < createdSlots.length; i++) {
              revokeSlotUrl(next[i]);
              next[i] = createdSlots[used++];
            }
          } else {
            // Revoke any extras beyond 4
            for (let j = used; j < createdSlots.length; j++) {
              revokeSlotUrl(createdSlots[j]);
            }
            if (createdSlots.length > used) {
              errors.push('Only 4 videos can be loaded at a time. Extra files were skipped.');
            }
          }

          const nextCount = next.filter(Boolean).length;
          scheduleAutoCloseIfComplete(prevCount, nextCount);
          return next;
        });
      }

      if (errors.length > 0) {
        setUploadError(errors[0]);
      }

      setIsLoadingFiles(false);
    },
    [clearPreviousOutput, scheduleAutoCloseIfComplete]
  );

  const handleReplaceFile = useCallback(
    async (slotIndex: number, file: File) => {
      setUploadError(null);
      const validationErr = validateVideoFile(file);
      if (validationErr) {
        setUploadError(validationErr);
        return;
      }

      setIsLoadingFiles(true);
      try {
        const newSlot = await createVideoSlot(file);
        clearPreviousOutput();
        const prevCount = slotsRef.current.filter(Boolean).length;
        setSlots((prev) => {
          const next = [...prev];
          revokeSlotUrl(next[slotIndex]);
          next[slotIndex] = newSlot;
          const nextCount = next.filter(Boolean).length;
          scheduleAutoCloseIfComplete(prevCount, nextCount);
          return next;
        });
      } catch (err) {
        setUploadError(
          err instanceof Error ? err.message : `Could not read "${file.name}".`
        );
      } finally {
        setIsLoadingFiles(false);
      }
    },
    [clearPreviousOutput, scheduleAutoCloseIfComplete]
  );

  const handleRemoveSlot = useCallback(
    (slotIndex: number) => {
      clearPreviousOutput();
      pauseAllVideos();
      setIsPlaying(false);
      setSlots((prev) => {
        const next = [...prev];
        revokeSlotUrl(next[slotIndex]);
        next[slotIndex] = null;
        return next;
      });
    },
    [clearPreviousOutput, pauseAllVideos]
  );

  const handleMoveSlot = useCallback(
    (fromIndex: number, toIndex: number) => {
      if (toIndex < 0 || toIndex > 3 || fromIndex === toIndex) return;
      clearPreviousOutput();
      pauseAllVideos();
      setIsPlaying(false);
      setSlots((prev) => {
        const next = [...prev];
        const temp = next[fromIndex];
        next[fromIndex] = next[toIndex];
        next[toIndex] = temp;
        return next;
      });
    },
    [clearPreviousOutput, pauseAllVideos]
  );

  const handleClearAll = useCallback(() => {
    clearPreviousOutput();
    pauseAllVideos();
    setIsPlaying(false);
    setActiveIndex(0);
    setCurrentTime(0);
    setActiveDuration(0);
    setAutoplayBlocked(false);
    setSlots((prev) => {
      prev.forEach((s) => revokeSlotUrl(s));
      return [null, null, null, null];
    });
  }, [clearPreviousOutput, pauseAllVideos]);

  const handleOpenUploadModal = useCallback(() => {
    pauseAllVideos();
    setIsPlaying(false);
    setUploadError(null);
    setIsUploadOpen(true);
  }, [pauseAllVideos]);

  const handleTogglePlayPause = useCallback(() => {
    const activeSlot = slots[activeIndex];
    if (!activeSlot) {
      const firstLoaded = slots.findIndex(Boolean);
      if (firstLoaded >= 0) {
        attemptPlayAtIndex(firstLoaded, true);
      }
      return;
    }

    const video = videoRefs.current[activeIndex];
    if (!video) return;

    if (video.paused || video.ended) {
      if (video.ended) {
        // If video 4 ended, restart from video 1
        const startIdx = activeIndex === 3 ? 0 : activeIndex;
        attemptPlayAtIndex(startIdx, true);
      } else {
        attemptPlayAtIndex(activeIndex, false);
      }
    } else {
      video.pause();
      setIsPlaying(false);
    }
  }, [activeIndex, attemptPlayAtIndex, slots]);

  const handleRestart = useCallback(() => {
    const firstLoaded = slots.findIndex(Boolean);
    if (firstLoaded >= 0) {
      attemptPlayAtIndex(firstLoaded, true);
    }
  }, [attemptPlayAtIndex, slots]);

  const handleTapThumbnail = useCallback(
    (index: number) => {
      if (!slots[index]) {
        handleOpenUploadModal();
        return;
      }
      attemptPlayAtIndex(index, true);
    },
    [attemptPlayAtIndex, handleOpenUploadModal, slots]
  );

  const handleVideoEnded = useCallback(
    (index: number) => {
      if (index !== activeIndex) return;

      // Advance sequentially 1 -> 2 -> 3 -> 4, stop after 4
      let nextIdx = index + 1;
      while (nextIdx < 4 && !slotsRef.current[nextIdx]) {
        nextIdx++;
      }

      if (nextIdx < 4 && slotsRef.current[nextIdx]) {
        attemptPlayAtIndex(nextIdx, true);
      } else {
        pauseAllVideos();
        setIsPlaying(false);
      }
    },
    [activeIndex, attemptPlayAtIndex, pauseAllVideos]
  );

  const triggerBrowserDownload = useCallback((blob: Blob) => {
    const url = URL.createObjectURL(blob);
    const fileName = 'combined-4-videos.mp4';
    setLastDownload((prev) => {
      if (prev?.url) URL.revokeObjectURL(prev.url);
      return { url, name: fileName };
    });

    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
  }, []);

  const executeCombine = useCallback(
    async (session: StagedCombineSession) => {
      try {
        const blob = await runCombine(session, setProgress);
        stagedSessionRef.current = null;
        triggerBrowserDownload(blob);
      } catch (err) {
        stagedSessionRef.current = null;
        const msg = err instanceof Error ? err.message : 'Failed to combine videos.';
        setCombineError(msg);
        setProgress({ phase: 'error', percent: 0, message: msg });
      }
    },
    [triggerBrowserDownload]
  );

  const handleStartCombine = useCallback(async () => {
    if (!allLoaded || isBusyCombining) return;

    pauseAllVideos();
    setIsPlaying(false);
    setCombineError(null);
    setMismatchReport(null);
    setLastDownload((prev) => {
      if (prev?.url) URL.revokeObjectURL(prev.url);
      return null;
    });

    // Clean up any previous staged session
    if (stagedSessionRef.current) {
      await stagedSessionRef.current.cleanup().catch(() => {});
      stagedSessionRef.current = null;
    }

    const filledSlots = slots as VideoSlot[];

    try {
      const session = await stageAndInspectVideos(filledSlots, setProgress);
      stagedSessionRef.current = session;
      // Always re-encode so the 4-icon row overlay is burned into every clip at 720x1280.
      await executeCombine(session);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not inspect the selected videos.';
      setCombineError(msg);
      setProgress({ phase: 'error', percent: 0, message: msg });
    }
  }, [allLoaded, executeCombine, isBusyCombining, pauseAllVideos, slots]);

  const handleCancelMismatch = useCallback(async () => {
    setMismatchReport(null);
    setProgress({ phase: 'idle', percent: 0, message: '' });
    if (stagedSessionRef.current) {
      await stagedSessionRef.current.cleanup().catch(() => {});
      stagedSessionRef.current = null;
    }
  }, []);

  const handleConfirmReencode = useCallback(async () => {
    const session = stagedSessionRef.current;
    setMismatchReport(null);
    if (!session) return;
    await executeCombine(session);
  }, [executeCombine]);

  const activeSlot = slots[activeIndex];
  const progressFraction =
    activeDuration > 0 ? Math.min(1, Math.max(0, currentTime / activeDuration)) : 0;

  return (
    <div className="min-h-[100dvh] w-full bg-[#09090b] text-zinc-100 flex items-center justify-center sm:p-4">
      {/* Phone-style centered 9:16 screen */}
      <main
        className="w-full h-[100dvh] sm:h-[min(92dvh,860px)] sm:w-auto sm:aspect-[9/16] sm:max-w-[440px] flex flex-col bg-[#0c0c0e] sm:border sm:border-zinc-800 sm:rounded-[28px] sm:shadow-2xl overflow-hidden"
        style={{
          paddingTop: 'max(0.75rem, env(safe-area-inset-top))',
          paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))',
        }}
      >
        {/* Top Row: 4 small portrait video boxes numbered 1 to 4 */}
        <section
          aria-label="Uploaded videos"
          className="grid grid-cols-4 gap-2 px-3 pb-2.5 shrink-0"
        >
          {slots.map((slot, idx) => {
            const isActive = Boolean(slot) && idx === activeIndex;
            const isDimmed = Boolean(slot) && idx !== activeIndex;

            return (
              <button
                key={slot ? slot.id : `box-${idx}`}
                type="button"
                onClick={() => handleTapThumbnail(idx)}
                aria-label={
                  slot
                    ? `Play video ${idx + 1}: ${slot.name}`
                    : `Upload video ${idx + 1}`
                }
                aria-pressed={isActive}
                className={`relative aspect-[3/4] w-full rounded-xl overflow-hidden border transition-all duration-150 bg-black cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
                  isActive
                    ? 'border-zinc-100 ring-1 ring-zinc-100/80 shadow-[0_0_16px_rgba(255,255,255,0.12)]'
                    : slot
                    ? 'border-zinc-800 hover:border-zinc-600'
                    : 'border-zinc-800/90 border-dashed hover:border-zinc-600 bg-zinc-950'
                }`}
              >
                {slot ? (
                  <>
                    {slot.thumbnailUrl ? (
                      <img
                        src={slot.thumbnailUrl}
                        alt={`Thumbnail ${idx + 1}`}
                        className={`w-full h-full object-cover transition-opacity duration-150 ${
                          isDimmed ? 'opacity-50' : 'opacity-100'
                        }`}
                      />
                    ) : (
                      <div
                        className={`w-full h-full flex items-center justify-center bg-zinc-900 ${
                          isDimmed ? 'opacity-50' : 'opacity-100'
                        }`}
                      >
                        <Film className="w-5 h-5 text-zinc-500" />
                      </div>
                    )}
                    {/* Bottom scrim for duration */}
                    <div className="absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-black/85 to-transparent pointer-events-none" />
                    <span className="absolute bottom-1 right-1.5 font-mono text-[10px] leading-none text-zinc-200 tabular-nums pointer-events-none">
                      {formatDuration(slot.duration)}
                    </span>
                  </>
                ) : (
                  <div className="w-full h-full flex items-center justify-center">
                    <span className="text-xs text-zinc-600">Empty</span>
                  </div>
                )}

                {/* Slot number 1-4 */}
                <span
                  className={`absolute top-1.5 left-1.5 font-mono text-[11px] font-medium leading-none tabular-nums px-1.5 py-0.5 rounded-md pointer-events-none ${
                    isActive
                      ? 'bg-zinc-100 text-zinc-950'
                      : 'bg-black/75 text-zinc-200 border border-zinc-700/70'
                  }`}
                >
                  {idx + 1}
                </span>
              </button>
            );
          })}
        </section>

        {/* Center: Large portrait preview screen */}
        <section
          aria-label="Video preview"
          className="flex-1 min-h-0 px-3 flex flex-col"
        >
          <div className="relative flex-1 min-h-0 w-full rounded-2xl border border-zinc-800 bg-black overflow-hidden">
            {/* Keep 4 video elements mounted so active plays while others stay paused */}
            {slots.map((slot, idx) => {
              if (!slot) return null;
              const isVisible = idx === activeIndex;
              return (
                <video
                  key={slot.id}
                  ref={(el) => {
                    videoRefs.current[idx] = el;
                  }}
                  src={slot.url}
                  playsInline
                  preload="auto"
                  onClick={handleTogglePlayPause}
                  onLoadedMetadata={(e) => {
                    if (idx === activeIndex) {
                      setActiveDuration(e.currentTarget.duration || slot.duration || 0);
                    }
                  }}
                  onPlay={() => {
                    if (idx === activeIndex) {
                      setIsPlaying(true);
                      setAutoplayBlocked(false);
                    }
                  }}
                  onPause={() => {
                    if (idx === activeIndex) {
                      setIsPlaying(false);
                    }
                  }}
                  onTimeUpdate={(e) => {
                    if (idx === activeIndex) {
                      setCurrentTime(e.currentTarget.currentTime);
                      if (e.currentTarget.duration) {
                        setActiveDuration(e.currentTarget.duration);
                      }
                    }
                  }}
                  onEnded={() => handleVideoEnded(idx)}
                  className={`absolute inset-0 w-full h-full object-contain bg-black cursor-pointer transition-opacity duration-150 ${
                    isVisible
                      ? 'opacity-100 pointer-events-auto z-10'
                      : 'opacity-0 pointer-events-none z-0'
                  }`}
                />
              );
            })}

            {/* Empty preview state */}
            {!activeSlot && (
              <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center">
                <div className="w-12 h-12 rounded-2xl border border-zinc-800 bg-zinc-950 flex items-center justify-center text-zinc-500">
                  <Film className="w-5 h-5" />
                </div>
                <p className="mt-3 text-sm font-medium text-zinc-300">
                  4 Video Combiner
                </p>
                <p className="mt-1 text-xs text-zinc-500 max-w-[220px]">
                  Load 4 videos to preview them sequentially and join them into one MP4.
                </p>
              </div>
            )}

            {/* Centered Play prompt when autoplay is blocked */}
            {activeSlot && autoplayBlocked && !isPlaying && (
              <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-black/55 backdrop-blur-[2px]">
                <button
                  type="button"
                  onClick={handleTogglePlayPause}
                  aria-label="Play video with sound"
                  className="w-16 h-16 rounded-full bg-zinc-100 text-zinc-950 flex items-center justify-center shadow-xl hover:bg-white active:scale-95 transition-transform cursor-pointer"
                >
                  <Play className="w-7 h-7 fill-current ml-0.5" />
                </button>
                <p className="mt-3 text-xs font-medium text-zinc-200">
                  Tap to play with sound
                </p>
              </div>
            )}

            {/* Bottom playback overlay controls */}
            {activeSlot && (
              <div className="absolute inset-x-0 bottom-0 z-30 bg-gradient-to-t from-black/90 via-black/55 to-transparent pt-10 pb-2.5 px-3">
                {/* Progress track */}
                <div className="w-full h-1 rounded-full bg-zinc-700/70 overflow-hidden mb-2.5">
                  <div
                    className="h-full bg-zinc-100 transition-[width] duration-75"
                    style={{ width: `${progressFraction * 100}%` }}
                  />
                </div>

                {/* Controls row */}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={handleTogglePlayPause}
                      aria-label={isPlaying ? 'Pause' : 'Play'}
                      className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl bg-zinc-900/80 border border-zinc-700/80 text-zinc-100 hover:bg-zinc-800 active:scale-95 transition-all cursor-pointer"
                    >
                      {isPlaying ? (
                        <Pause className="w-4 h-4 fill-current" />
                      ) : (
                        <Play className="w-4 h-4 fill-current ml-0.5" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={handleRestart}
                      aria-label="Restart from video 1"
                      className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl bg-zinc-900/80 border border-zinc-700/80 text-zinc-200 hover:bg-zinc-800 hover:text-white active:scale-95 transition-all cursor-pointer"
                    >
                      <RotateCcw className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="text-right font-mono text-[11px] text-zinc-200 tabular-nums whitespace-nowrap">
                    <span>{activeIndex + 1} / 4</span>
                    <span className="text-zinc-500 mx-1.5">·</span>
                    <span>
                      {formatDuration(currentTime)} / {formatDuration(activeDuration || activeSlot.duration)}
                    </span>
                  </div>
                </div>
              </div>
            )}
          </div>
        </section>

        {/* Combine progress / error / done bar (only shown when active) */}
        {(isBusyCombining || combineError || (progress.phase === 'done' && lastDownload)) && (
          <div className="px-3 pt-2.5 shrink-0">
            {isBusyCombining && (
              <div className="rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2.5 space-y-2">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="text-zinc-200 truncate">{progress.message}</span>
                  <span className="font-mono text-zinc-400 tabular-nums shrink-0">
                    {progress.percent}%
                  </span>
                </div>
                <div className="w-full h-1.5 rounded-full bg-zinc-800 overflow-hidden">
                  <div
                    className="h-full bg-blue-500 transition-[width] duration-150"
                    style={{ width: `${Math.max(3, progress.percent)}%` }}
                  />
                </div>
              </div>
            )}

            {combineError && !isBusyCombining && (
              <div className="flex items-start gap-2 rounded-xl border border-red-500/40 bg-red-950/40 px-3 py-2.5 text-xs text-red-200">
                <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                <p className="flex-1 min-w-0 leading-relaxed whitespace-pre-wrap break-words max-h-40 overflow-y-auto thin-scroll">
                  {combineError}
                </p>
                <div className="flex items-center gap-1.5 shrink-0">
                  {allLoaded && (
                    <button
                      type="button"
                      onClick={handleStartCombine}
                      className="px-2 py-1 rounded-md border border-red-400/50 bg-red-900/50 text-[11px] font-medium text-red-100 hover:bg-red-800/70 hover:text-white transition-colors whitespace-nowrap cursor-pointer"
                    >
                      Retry
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setCombineError(null);
                      setProgress({ phase: 'idle', percent: 0, message: '' });
                    }}
                    aria-label="Dismiss error"
                    className="text-red-300 hover:text-white p-0.5 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}

            {progress.phase === 'done' && lastDownload && !combineError && (
              <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-500/30 bg-emerald-950/30 px-3 py-2 text-xs text-emerald-200">
                <div className="flex items-center gap-2 min-w-0">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span className="truncate">{progress.message}</span>
                </div>
                <a
                  href={lastDownload.url}
                  download={lastDownload.name}
                  className="font-medium text-emerald-100 underline underline-offset-2 whitespace-nowrap shrink-0 hover:text-white"
                >
                  Save again
                </a>
              </div>
            )}
          </div>
        )}

        {/* Bottom Row: Two side-by-side large touch-friendly buttons */}
        <footer className="grid grid-cols-2 gap-2.5 px-3 pt-2.5 shrink-0">
          <button
            type="button"
            disabled={isBusyCombining}
            onClick={handleOpenUploadModal}
            className="min-h-[50px] px-2 sm:px-3 rounded-xl border border-zinc-700 bg-zinc-900 text-zinc-100 text-[13px] sm:text-sm font-medium flex items-center justify-center gap-1.5 sm:gap-2 hover:bg-zinc-800 hover:border-zinc-500 active:scale-[0.99] disabled:opacity-40 disabled:pointer-events-none transition-all whitespace-nowrap cursor-pointer"
          >
            <Upload className="w-4 h-4 shrink-0" />
            <span>Upload Videos</span>
          </button>

          <button
            type="button"
            disabled={!allLoaded || isBusyCombining}
            onClick={handleStartCombine}
            className="min-h-[50px] px-2 sm:px-3 rounded-xl border border-transparent bg-zinc-100 text-zinc-950 text-[13px] sm:text-sm font-semibold flex items-center justify-center gap-1.5 sm:gap-2 hover:bg-white active:scale-[0.99] disabled:opacity-35 disabled:bg-zinc-800 disabled:text-zinc-500 disabled:pointer-events-none transition-all whitespace-nowrap cursor-pointer"
          >
            <Download className="w-4 h-4 shrink-0" />
            <span>{isBusyCombining ? 'Combining…' : 'Combine & Download'}</span>
          </button>
        </footer>
      </main>

      {/* Upload Popup */}
      <UploadModal
        isOpen={isUploadOpen}
        slots={slots}
        isLoadingFiles={isLoadingFiles}
        error={uploadError}
        onClearError={() => setUploadError(null)}
        onClose={() => setIsUploadOpen(false)}
        onAddFiles={handleAddFiles}
        onReplaceFile={handleReplaceFile}
        onRemoveSlot={handleRemoveSlot}
        onMoveSlot={handleMoveSlot}
        onClearAll={handleClearAll}
      />

      {/* Format Mismatch Confirmation Popup */}
      <MismatchModal
        report={mismatchReport}
        onCancel={handleCancelMismatch}
        onConfirmReencode={handleConfirmReencode}
      />
    </div>
  );
}
