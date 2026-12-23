import type { VideoSlot } from '../types';

export const MAX_SINGLE_FILE_BYTES = 350 * 1024 * 1024; // 350 MB
export const MAX_TOTAL_BYTES = 600 * 1024 * 1024; // 600 MB
export const WARN_TOTAL_BYTES = 250 * 1024 * 1024; // 250 MB

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(mb >= 100 ? 0 : 1)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.round(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export function validateVideoFile(file: File): string | null {
  const isVideo =
    file.type.startsWith('video/') ||
    /\.(mp4|mov|m4v|webm|mkv|avi|3gp|mts|m2ts|wmv|flv|ogv)$/i.test(file.name);

  if (!isVideo) {
    return `"${file.name}" does not look like a supported video file.`;
  }

  if (file.size === 0) {
    return `"${file.name}" is empty (0 bytes).`;
  }

  if (file.size > MAX_SINGLE_FILE_BYTES) {
    return `"${file.name}" is ${formatBytes(file.size)}, which exceeds the ${formatBytes(MAX_SINGLE_FILE_BYTES)} per-file limit for in-browser processing.`;
  }

  return null;
}

export function getFileExtension(fileName: string): string {
  const match = fileName.match(/\.([a-zA-Z0-9]+)$/);
  if (!match) return 'mp4';
  const ext = match[1].toLowerCase();
  if (['mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi', '3gp', 'mts', 'm2ts', 'wmv', 'flv', 'ogv'].includes(ext)) {
    return ext;
  }
  return 'mp4';
}

export function createVideoSlot(file: File): Promise<VideoSlot> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.preload = 'auto';
    video.muted = true;
    video.playsInline = true;
    video.crossOrigin = 'anonymous';
    video.src = url;

    let settled = false;

    const cleanupListeners = () => {
      video.removeEventListener('loadedmetadata', onLoadedMetadata);
      video.removeEventListener('seeked', onSeeked);
      video.removeEventListener('error', onError);
    };

    const finishWithFallback = () => {
      if (settled) return;
      settled = true;
      cleanupListeners();
      resolve({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
        file,
        url,
        name: file.name,
        size: file.size,
        duration: Number.isFinite(video.duration) ? video.duration : 0,
        width: video.videoWidth || 0,
        height: video.videoHeight || 0,
        thumbnailUrl: '',
      });
    };

    const captureFrame = () => {
      if (settled) return;
      let thumbnailUrl = '';
      try {
        if (video.videoWidth > 0 && video.videoHeight > 0) {
          const maxDim = 480;
          const scale = Math.min(1, maxDim / Math.max(video.videoWidth, video.videoHeight));
          const w = Math.max(1, Math.round(video.videoWidth * scale));
          const h = Math.max(1, Math.round(video.videoHeight * scale));
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.drawImage(video, 0, 0, w, h);
            thumbnailUrl = canvas.toDataURL('image/jpeg', 0.82);
          }
        }
      } catch {
        thumbnailUrl = '';
      }

      settled = true;
      cleanupListeners();
      resolve({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
        file,
        url,
        name: file.name,
        size: file.size,
        duration: Number.isFinite(video.duration) ? video.duration : 0,
        width: video.videoWidth || 0,
        height: video.videoHeight || 0,
        thumbnailUrl,
      });
    };

    const timeoutId = window.setTimeout(() => {
      finishWithFallback();
    }, 6000);

    const onLoadedMetadata = () => {
      const targetTime =
        Number.isFinite(video.duration) && video.duration > 0
          ? Math.min(0.25, video.duration * 0.1)
          : 0;
      if (targetTime <= 0.01) {
        window.clearTimeout(timeoutId);
        // Wait briefly for first frame to decode
        if (video.readyState >= 2) {
          captureFrame();
        } else {
          video.addEventListener(
            'loadeddata',
            () => {
              window.clearTimeout(timeoutId);
              captureFrame();
            },
            { once: true }
          );
          window.setTimeout(() => captureFrame(), 800);
        }
        return;
      }
      try {
        video.currentTime = targetTime;
      } catch {
        window.clearTimeout(timeoutId);
        captureFrame();
      }
    };

    const onSeeked = () => {
      window.clearTimeout(timeoutId);
      captureFrame();
    };

    const onError = () => {
      window.clearTimeout(timeoutId);
      cleanupListeners();
      URL.revokeObjectURL(url);
      reject(
        new Error(
          `Could not read "${file.name}". Your browser may not support this video format or the file may be corrupted.`
        )
      );
    };

    video.addEventListener('loadedmetadata', onLoadedMetadata);
    video.addEventListener('seeked', onSeeked);
    video.addEventListener('error', onError);
    video.load();
  });
}

export function revokeSlotUrl(slot: VideoSlot | null | undefined) {
  if (slot?.url) {
    try {
      URL.revokeObjectURL(slot.url);
    } catch {
      // ignore
    }
  }
}
