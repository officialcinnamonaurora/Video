import { FFmpeg } from '@ffmpeg/ffmpeg';
import { fetchFile, toBlobURL } from '@ffmpeg/util';
import type { CombineProgress, MatchReport, ProbedVideoInfo, VideoSlot } from '../types';
import { formatBytes, getFileExtension, MAX_TOTAL_BYTES } from './videoMeta';
import {
  OUTPUT_HEIGHT,
  OUTPUT_WIDTH,
  OVERLAY_HEIGHT,
  renderOverlayRowPng,
  VIDEO_AREA_HEIGHT,
  VIDEO_AREA_WIDTH,
} from './overlayCanvas';

const CORE_BASE_URL = 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm';
const CORE_JS_URL = `${CORE_BASE_URL}/ffmpeg-core.js`;
const CORE_WASM_URL = `${CORE_BASE_URL}/ffmpeg-core.wasm`;
const EXPECTED_WASM_BYTES = 32 * 1024 * 1024; // Fallback estimate when Content-Length is absent

let ffmpegInstance: FFmpeg | null = null;
let ffmpegLoadPromise: Promise<FFmpeg> | null = null;
let activeCoreBlobUrl: string | null = null;
let activeWasmBlobUrl: string | null = null;

function revokeCoreBlobUrls() {
  if (activeCoreBlobUrl) {
    URL.revokeObjectURL(activeCoreBlobUrl);
    activeCoreBlobUrl = null;
  }
  if (activeWasmBlobUrl) {
    URL.revokeObjectURL(activeWasmBlobUrl);
    activeWasmBlobUrl = null;
  }
}

function getAssetUrl(relativePath: string): string {
  const base = import.meta.env.BASE_URL || '/';
  const normalizedBase = base.endsWith('/') ? base : `${base}/`;
  return new URL(`${normalizedBase}${relativePath}`, window.location.href).href;
}

function normalizeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes('Raw FFmpeg log:')) {
    return raw;
  }
  if (/memory access out of bounds|out of memory|oom|allocation failed|cannot enlarge memory|rangeerror.*arraybuffer/i.test(raw)) {
    return 'Your browser ran out of memory while processing these videos. Try shorter clips, lower resolution files, or close other tabs and try again.';
  }
  if (/bufferSource argument is empty|empty.*wasm|invalid webassembly/i.test(raw)) {
    return 'The video engine download was empty or corrupted. Please check your connection and tap Retry.';
  }
  if (/failed to fetch|networkerror|load failed/i.test(raw)) {
    return 'Could not download the video engine from the CDN. Check your internet connection and tap Retry.';
  }
  if (/worker failed|404|cors|failed to import/i.test(raw)) {
    return 'The video engine failed to load. Please tap Retry or refresh the page.';
  }
  if (/no such file or directory/i.test(raw)) {
    return 'One of the video files could not be read by the video engine. Please re-upload and try again.';
  }
  return raw || 'An unexpected error occurred while combining the videos.';
}

async function verifyBlobNotEmpty(blobUrl: string, label: string, checkWasmMagic = false): Promise<number> {
  const resp = await fetch(blobUrl);
  const blob = await resp.blob();
  if (!blob || blob.size === 0) {
    throw new Error(`Downloaded ${label} is empty (0 bytes).`);
  }
  if (checkWasmMagic) {
    const header = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
    const isValidWasm =
      header.length === 4 &&
      header[0] === 0x00 &&
      header[1] === 0x61 &&
      header[2] === 0x73 &&
      header[3] === 0x6d;
    if (!isValidWasm) {
      throw new Error(`Downloaded ${label} is not a valid WebAssembly file.`);
    }
  }
  return blob.size;
}

export async function ensureFFmpegLoaded(
  onProgress?: (progress: CombineProgress) => void
): Promise<FFmpeg> {
  if (ffmpegInstance && ffmpegInstance.loaded) {
    return ffmpegInstance;
  }
  if (ffmpegLoadPromise) {
    return ffmpegLoadPromise;
  }

  onProgress?.({
    phase: 'loading',
    percent: 2,
    message: 'Loading video engine…',
  });

  const instance = new FFmpeg();
  const classWorkerURL = getAssetUrl('ffmpeg/worker.js');

  ffmpegLoadPromise = (async () => {
    try {
      const coreURL = await toBlobURL(CORE_JS_URL, 'text/javascript', true, ({ received, total }) => {
        const pct = total > 0 ? Math.min(8, Math.round((received / total) * 8)) : 4;
        onProgress?.({
          phase: 'loading',
          percent: Math.max(2, pct),
          message: 'Loading video engine…',
        });
      });
      activeCoreBlobUrl = coreURL;
      await verifyBlobNotEmpty(coreURL, 'video engine script');

      const wasmURL = await toBlobURL(CORE_WASM_URL, 'application/wasm', true, ({ received, total }) => {
        const denom = total > 0 && received <= total ? total : EXPECTED_WASM_BYTES;
        const ratio = Math.min(0.99, received / denom);
        const pct = Math.max(8, Math.min(95, 8 + Math.round(ratio * 87)));
        onProgress?.({
          phase: 'loading',
          percent: pct,
          message: `Loading video engine… ${pct}%`,
        });
      });
      activeWasmBlobUrl = wasmURL;
      await verifyBlobNotEmpty(wasmURL, 'WebAssembly core', true);

      onProgress?.({
        phase: 'loading',
        percent: 97,
        message: 'Loading video engine…',
      });

      await instance.load({
        classWorkerURL,
        coreURL,
        wasmURL,
      });

      ffmpegInstance = instance;
      onProgress?.({
        phase: 'loading',
        percent: 100,
        message: 'Video engine ready.',
      });
      return instance;
    } catch (err) {
      try {
        instance.terminate();
      } catch {
        // ignore
      }
      revokeCoreBlobUrls();
      ffmpegInstance = null;
      ffmpegLoadPromise = null;
      throw new Error(normalizeErrorMessage(err));
    }
  })();

  return ffmpegLoadPromise;
}

export function resetFFmpegInstance() {
  if (ffmpegInstance) {
    try {
      ffmpegInstance.terminate();
    } catch {
      // ignore
    }
    ffmpegInstance = null;
  }
  revokeCoreBlobUrls();
  ffmpegLoadPromise = null;
}

function normalizeRotation(val: unknown): number {
  const num = Number(val);
  if (!Number.isFinite(num)) return 0;
  let deg = Math.round(num) % 360;
  if (deg < 0) deg += 360;
  if (deg === 360) deg = 0;
  return deg;
}

function formatFpsFraction(fps: number, raw?: string): string {
  if (raw && /^\d+\/\d+$/.test(raw)) {
    const [nStr, dStr] = raw.split('/');
    const n = Number(nStr);
    const d = Number(dStr);
    if (n > 0 && d > 0 && n / d >= 1 && n / d <= 240) {
      return `${n}/${d}`;
    }
  }
  if (!Number.isFinite(fps) || fps <= 0) return '30';
  // Snap standard broadcast rates cleanly
  const standardRates: Array<[number, string]> = [
    [23.976, '24000/1001'],
    [24, '24'],
    [25, '25'],
    [29.97, '30000/1001'],
    [30, '30'],
    [50, '50'],
    [59.94, '60000/1001'],
    [60, '60'],
  ];
  for (const [rate, frac] of standardRates) {
    if (Math.abs(fps - rate) < 0.03) return frac;
  }
  return fps.toFixed(3).replace(/\.?0+$/, '');
}

async function probeSingleVideo(
  ffmpeg: FFmpeg,
  inputPath: string,
  slot: VideoSlot,
  index: number
): Promise<ProbedVideoInfo> {
  const logLines: string[] = [];
  const onLog = ({ message }: { message: string }) => {
    if (typeof message !== 'string') return;
    const parts = message.split(/\r?\n/);
    for (const part of parts) {
      if (part.length > 0) {
        logLines.push(part);
      }
    }
  };

  // Attach log listener BEFORE running ffmpeg -hide_banner -i <file>
  ffmpeg.on('log', onLog);
  try {
    // Non-zero exit code is normal here because no output file is specified.
    await ffmpeg.exec(['-hide_banner', '-i', inputPath]);
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    if (/runtimeerror|out of memory|crashed|not loaded/i.test(errMsg)) {
      throw err;
    }
    // Otherwise non-zero exit is expected when inspecting without an output file.
  } finally {
    ffmpeg.off('log', onLog);
  }

  const rawText = logLines.join('\n');
  const videoLine =
    logLines.find((line) => /Stream\s+#\d+:\d+.*?\bVideo:\s*/i.test(line)) ||
    logLines.find((line) => /\bVideo:\s*[a-zA-Z0-9_]+/i.test(line)) ||
    '';
  const audioLine =
    logLines.find((line) => /Stream\s+#\d+:\d+.*?\bAudio:\s*/i.test(line)) ||
    logLines.find((line) => /\bAudio:\s*[a-zA-Z0-9_]+/i.test(line)) ||
    '';

  // Never guess stream properties or assume a clip is silent when probing failed.
  if (!videoLine) {
    const rawPreview = rawText.trim()
      ? rawText.trim().slice(-1200)
      : '(no log output received from FFmpeg)';
    throw new Error(
      `Failed to probe video ${index + 1} ("${slot.name}"). No "Video:" line found.\n\nRaw FFmpeg log:\n${rawPreview}`
    );
  }

  let duration = slot.duration;
  const durMatch = rawText.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  if (durMatch) {
    duration =
      Number(durMatch[1]) * 3600 +
      Number(durMatch[2]) * 60 +
      Number(durMatch[3]);
  }

  const vCodecMatch = videoLine.match(/\bVideo:\s*([a-zA-Z0-9_]+)/i);
  const videoCodec = vCodecMatch ? vCodecMatch[1].toLowerCase() : '';
  if (!videoCodec) {
    throw new Error(
      `Failed to read video codec for video ${index + 1} ("${slot.name}").\n\nRaw FFmpeg log:\n${rawText.trim().slice(-1200)}`
    );
  }

  const pixFmtMatch = videoLine.match(
    /\b(yuv[a-z0-9_]*|rgb[a-z0-9_]*|nv12|p010le|gbrp[a-z0-9_]*)(?:\(([^)]+)\))?/i
  );
  const pixFmt = pixFmtMatch ? pixFmtMatch[1].toLowerCase() : 'unknown';
  const pixMeta = pixFmtMatch?.[2]?.toLowerCase() || '';

  let colorRange: string | undefined;
  let colorSpace: string | undefined;
  let colorPrimaries: string | undefined;
  let colorTransfer: string | undefined;
  if (pixMeta) {
    if (/\btv\b/.test(pixMeta)) colorRange = 'tv';
    else if (/\bpc\b/.test(pixMeta)) colorRange = 'pc';
    if (/\bbt709\b/.test(pixMeta)) {
      colorSpace = 'bt709';
      colorPrimaries = 'bt709';
      colorTransfer = 'bt709';
    } else if (/\bbt470bg\b/.test(pixMeta)) {
      colorSpace = 'bt470bg';
      colorPrimaries = 'bt470bg';
    } else if (/\bsmpte170m\b/.test(pixMeta)) {
      colorSpace = 'smpte170m';
      colorPrimaries = 'smpte170m';
      colorTransfer = 'smpte170m';
    }
  }

  // Match WxH after a comma/space (avoids hex tags like 0x31637661)
  const resMatch =
    videoLine.match(/,\s*(\d{2,5})x(\d{2,5})(?=[\s,\[])/) ||
    videoLine.match(/(?<![0-9a-zA-Z])(\d{2,5})x(\d{2,5})(?![0-9a-zA-Z])/);
  const codedWidth = resMatch ? Number(resMatch[1]) : slot.width;
  const codedHeight = resMatch ? Number(resMatch[2]) : slot.height;

  const fpsMatch =
    videoLine.match(/(\d+(?:\.\d+)?)\s*fps\b/i) ||
    videoLine.match(/(\d+(?:\.\d+)?)\s*tbr\b/i);
  const fps = fpsMatch ? Number(fpsMatch[1]) : 0;

  const tbnMatch = videoLine.match(/(\d+(?:\.\d+)?[kKmM]?)\s*tbn\b/i);
  const rotMatch =
    rawText.match(/rotate\s*:\s*(-?\d+)/i) ||
    rawText.match(/rotation of\s*(-?\d+(?:\.\d+)?)\s*degrees/i);

  const rotation = rotMatch ? normalizeRotation(rotMatch[1]) : 0;
  const swapped = rotation === 90 || rotation === 270;
  const displayWidth = swapped ? codedHeight : codedWidth;
  const displayHeight = swapped ? codedWidth : codedHeight;

  // Silence is only assumed when the log was read cleanly with a Video: line and NO Audio: line.
  const hasAudio = Boolean(audioLine);
  let audioCodec: string | undefined;
  let audioSampleRate: number | undefined;
  let audioChannels: number | undefined;

  if (audioLine) {
    const aCodecMatch = audioLine.match(/\bAudio:\s*([a-zA-Z0-9_]+)/i);
    const srMatch = audioLine.match(/(\d+)\s*Hz\b/i);
    const chCountMatch = audioLine.match(/(\d+)\s*channels?\b/i);

    audioCodec = aCodecMatch ? aCodecMatch[1].toLowerCase() : 'audio';
    audioSampleRate = srMatch ? Number(srMatch[1]) : undefined;
    if (/\bmono\b/i.test(audioLine)) audioChannels = 1;
    else if (/\bstereo\b/i.test(audioLine)) audioChannels = 2;
    else if (/\b5\.1\b/i.test(audioLine)) audioChannels = 6;
    else if (/\b7\.1\b/i.test(audioLine)) audioChannels = 8;
    else if (chCountMatch) audioChannels = Number(chCountMatch[1]);
    else audioChannels = 2;
  }

  return {
    index,
    fileName: slot.name,
    duration: duration > 0 ? duration : slot.duration || 1,
    videoCodec,
    pixFmt,
    codedWidth,
    codedHeight,
    displayWidth,
    displayHeight,
    rotation,
    fps,
    fpsRaw: formatFpsFraction(fps),
    timeBase: tbnMatch ? tbnMatch[1] : 'unknown',
    colorSpace,
    colorTransfer,
    colorPrimaries,
    colorRange,
    hasAudio,
    audioCodec,
    audioSampleRate,
    audioChannels,
  };
}

export function evaluateStreamMatch(infos: ProbedVideoInfo[]): MatchReport {
  const ref = infos[0];
  const reasons: string[] = [];

  const codecs = new Set(infos.map((i) => i.videoCodec));
  if (codecs.size > 1) {
    reasons.push(`Video codecs differ (${Array.from(codecs).join(', ')}).`);
  }

  const resolutions = new Set(infos.map((i) => `${i.displayWidth}×${i.displayHeight}`));
  if (resolutions.size > 1) {
    reasons.push(`Resolutions differ (${Array.from(resolutions).join(', ')}).`);
  }

  const rotations = new Set(infos.map((i) => i.rotation));
  if (rotations.size > 1) {
    reasons.push('Video rotation metadata differs across clips.');
  }

  const pixFmts = new Set(infos.map((i) => i.pixFmt));
  if (pixFmts.size > 1) {
    reasons.push(`Pixel formats differ (${Array.from(pixFmts).join(', ')}).`);
  }

  const fpsMismatch = infos.some((i) => Math.abs(i.fps - ref.fps) > 0.05 || i.fps <= 0);
  if (fpsMismatch) {
    const fpsList = Array.from(new Set(infos.map((i) => `${i.fps > 0 ? i.fps.toFixed(2) : '?'} fps`))).join(', ');
    reasons.push(`Frame rates differ (${fpsList}).`);
  }

  const timeBases = new Set(infos.map((i) => i.timeBase));
  if (timeBases.size > 1) {
    reasons.push('Video time bases differ across clips (re-encoding keeps timing accurate).');
  }

  const missingAudioIndices = infos.filter((i) => !i.hasAudio).map((i) => i.index);
  const anyHasAudio = infos.some((i) => i.hasAudio);
  const allHaveAudio = infos.every((i) => i.hasAudio);

  if (anyHasAudio && !allHaveAudio) {
    const labels = missingAudioIndices.map((idx) => `#${idx + 1}`).join(', ');
    reasons.push(`Audio is missing on video ${labels} (silence will be added to keep sound in sync).`);
  } else if (allHaveAudio) {
    const audioCodecs = new Set(infos.map((i) => i.audioCodec || 'unknown'));
    if (audioCodecs.size > 1) {
      reasons.push(`Audio codecs differ (${Array.from(audioCodecs).join(', ')}).`);
    }
    const sampleRates = new Set(infos.map((i) => i.audioSampleRate || 0));
    if (sampleRates.size > 1) {
      reasons.push(
        `Audio sample rates differ (${Array.from(sampleRates)
          .map((sr) => `${sr} Hz`)
          .join(', ')}).`
      );
    }
    const channels = new Set(infos.map((i) => i.audioChannels || 0));
    if (channels.size > 1) {
      reasons.push(`Audio channel counts differ (${Array.from(channels).join(', ')} ch).`);
    }
  }

  // Ensure dimensions are even for H.264 yuv420p
  const rawW = ref.displayWidth > 0 ? ref.displayWidth : 720;
  const rawH = ref.displayHeight > 0 ? ref.displayHeight : 1280;
  const targetWidth = Math.max(2, Math.floor(rawW / 2) * 2);
  const targetHeight = Math.max(2, Math.floor(rawH / 2) * 2);

  // Also verify color/container compatibility: unknown codec forces safe re-encode
  if (codecs.has('unknown')) {
    reasons.push('Could not verify codec compatibility for stream copy.');
  }

  // Stream copy MP4 only supports compatible MP4 codecs safely
  const streamCopyVideoOk = ['h264', 'hevc', 'mpeg4', 'av1'].includes(ref.videoCodec);
  if (!streamCopyVideoOk && reasons.length === 0) {
    reasons.push(`Codec "${ref.videoCodec}" needs re-encoding for standard MP4 compatibility.`);
  }

  if (allHaveAudio) {
    const streamCopyAudioOk = ['aac', 'mp3', 'alac', 'ac3'].includes(ref.audioCodec || '');
    if (!streamCopyAudioOk && reasons.length === 0) {
      reasons.push(`Audio codec "${ref.audioCodec}" needs re-encoding to AAC for MP4 compatibility.`);
    }
  }

  return {
    canStreamCopy: false,
    reasons,
    infos,
    reference: ref,
    missingAudioIndices,
    targetWidth: OUTPUT_WIDTH,
    targetHeight: OUTPUT_HEIGHT,
    targetFps: ref.fpsRaw || '30',
  };
}

export interface StagedCombineSession {
  slots: VideoSlot[];
  inputPaths: string[];
  report: MatchReport;
  totalDuration: number;
  cleanup: () => Promise<void>;
}

export async function stageAndInspectVideos(
  slots: VideoSlot[],
  onProgress?: (progress: CombineProgress) => void
): Promise<StagedCombineSession> {
  const totalBytes = slots.reduce((sum, s) => sum + s.size, 0);
  if (totalBytes > MAX_TOTAL_BYTES) {
    throw new Error(
      `Combined video size (${formatBytes(totalBytes)}) exceeds the ${formatBytes(MAX_TOTAL_BYTES)} browser memory limit. Please use smaller or shorter videos.`
    );
  }

  const ffmpeg = await ensureFFmpegLoaded(onProgress);
  const inputPaths: string[] = [];

  const cleanup = async () => {
    for (const p of inputPaths) {
      try {
        await ffmpeg.deleteFile(p);
      } catch {
        // ignore
      }
    }
  };

  try {
    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      const ext = getFileExtension(slot.name);
      const path = `input_${i}.${ext}`;
      onProgress?.({
        phase: 'writing',
        percent: Math.round(10 + (i / slots.length) * 35),
        message: `Reading video ${i + 1} of ${slots.length} (${slot.name})…`,
      });
      const data = await fetchFile(slot.file);
      await ffmpeg.writeFile(path, data);
      inputPaths.push(path);
    }

    const infos: ProbedVideoInfo[] = [];
    for (let i = 0; i < slots.length; i++) {
      onProgress?.({
        phase: 'inspecting',
        percent: Math.round(50 + (i / slots.length) * 40),
        message: `Checking format of video ${i + 1} of ${slots.length}…`,
      });
      const info = await probeSingleVideo(ffmpeg, inputPaths[i], slots[i], i);
      infos.push(info);
    }

    const report = evaluateStreamMatch(infos);
    const totalDuration = infos.reduce((sum, info) => sum + (info.duration > 0 ? info.duration : 1), 0);

    onProgress?.({
      phase: 'inspecting',
      percent: 100,
      message: 'Preparing top thumbnail bar…',
    });

    return {
      slots,
      inputPaths,
      report,
      totalDuration,
      cleanup,
    };
  } catch (err) {
    await cleanup();
    const message = normalizeErrorMessage(err);
    if (/out of memory|crashed/i.test(message)) {
      resetFFmpegInstance();
    }
    throw new Error(message);
  }
}

export async function runCombine(
  session: StagedCombineSession,
  onProgress?: (progress: CombineProgress) => void
): Promise<Blob> {
  const ffmpeg = await ensureFFmpegLoaded(onProgress);
  const { slots, inputPaths, report, totalDuration } = session;
  const outputPath = 'combined_output.mp4';
  const overlayPaths: string[] = [];

  const recentLogs: string[] = [];
  const onLog = ({ message }: { message: string }) => {
    recentLogs.push(message);
    if (recentLogs.length > 40) recentLogs.shift();
  };

  const onFfmpegProgress = ({ progress, time }: { progress: number; time: number }) => {
    let ratio = 0;
    if (Number.isFinite(time) && time > 0 && totalDuration > 0) {
      // time from ffmpeg.wasm is in microseconds
      const timeSec = time / 1_000_000;
      ratio = Math.min(0.99, Math.max(0, timeSec / totalDuration));
    } else if (Number.isFinite(progress) && progress > 0 && progress <= 1) {
      ratio = Math.min(0.99, progress);
    }
    const pct = Math.max(8, Math.min(95, Math.round(ratio * 87) + 8));
    onProgress?.({
      phase: 'combining',
      percent: pct,
      message: `Combining at 720×1280 (H.264 CRF 18, AAC 192k)… ${pct}%`,
    });
  };

  ffmpeg.on('log', onLog);
  ffmpeg.on('progress', onFfmpegProgress);

  try {
    onProgress?.({
      phase: 'combining',
      percent: 4,
      message: 'Rendering top thumbnail bar…',
    });

    // Generate one 720x248 PNG per clip with that clip's icon highlighted and the other 3 dimmed
    for (let i = 0; i < inputPaths.length; i++) {
      const pngBytes = await renderOverlayRowPng(slots, i);
      const overlayPath = `overlay_${i}.png`;
      await ffmpeg.writeFile(overlayPath, pngBytes);
      overlayPaths.push(overlayPath);
    }

    onProgress?.({
      phase: 'combining',
      percent: 8,
      message: 'Starting high-quality encode (720×1280, H.264 CRF 18, AAC 192k)…',
    });

    const args: string[] = [];
    for (const p of inputPaths) {
      args.push('-i', p);
    }
    for (const op of overlayPaths) {
      args.push('-i', op);
    }

    const anyHasAudio = report.infos.some((info) => info.hasAudio);
    const { targetFps, reference } = report;
    const filterParts: string[] = [];
    const concatInputs: string[] = [];

    for (let i = 0; i < inputPaths.length; i++) {
      const info = report.infos[i];
      const safeDur = Math.max(0.05, info.duration > 0 ? info.duration : 1);
      const overlayInputIndex = inputPaths.length + i;

      // Fit video below the 248px thumbnail bar inside 720x1032 with black bars (never stretch or crop).
      filterParts.push(
        `[${i}:v]scale=${VIDEO_AREA_WIDTH}:${VIDEO_AREA_HEIGHT}:force_original_aspect_ratio=decrease:flags=lanczos,` +
          `pad=${OUTPUT_WIDTH}:${OUTPUT_HEIGHT}:(ow-iw)/2:${OVERLAY_HEIGHT}+(${VIDEO_AREA_HEIGHT}-ih)/2:black,` +
          `setsar=1,fps=${targetFps},format=yuv420p,setpts=PTS-STARTPTS[base${i}]`
      );
      filterParts.push(
        `[base${i}][${overlayInputIndex}:v]overlay=0:0:eof_action=repeat:shortest=0:format=auto,` +
          `format=yuv420p,setpts=PTS-STARTPTS[v${i}]`
      );
      concatInputs.push(`[v${i}]`);

      if (anyHasAudio) {
        if (info.hasAudio) {
          // Keep each clip's real audio at 48000 Hz stereo without altering volume or speed.
          filterParts.push(
            `[${i}:a]aresample=48000,` +
              `aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,` +
              `asetpts=PTS-STARTPTS[a${i}]`
          );
        } else {
          // Add silence only for clips confirmed to have a Video: line and no Audio: line.
          filterParts.push(
            `anullsrc=channel_layout=stereo:sample_rate=48000:d=${safeDur.toFixed(6)},` +
              `atrim=0:${safeDur.toFixed(6)},asetpts=PTS-STARTPTS[a${i}]`
          );
        }
        concatInputs.push(`[a${i}]`);
      }
    }

    if (anyHasAudio) {
      filterParts.push(`${concatInputs.join('')}concat=n=${inputPaths.length}:v=1:a=1[vout][aout]`);
    } else {
      filterParts.push(`${concatInputs.join('')}concat=n=${inputPaths.length}:v=1:a=0[vout]`);
    }

    args.push('-filter_complex', filterParts.join(';'));
    args.push('-map', '[vout]');
    if (anyHasAudio) {
      args.push('-map', '[aout]');
    }

    args.push(
      '-c:v',
      'libx264',
      '-crf',
      '18',
      '-preset',
      'fast',
      '-pix_fmt',
      'yuv420p'
    );

    // Preserve Video 1's color metadata tags when standard and known
    if (reference.colorPrimaries && reference.colorPrimaries !== 'unknown') {
      args.push('-color_primaries', reference.colorPrimaries);
    }
    if (reference.colorTransfer && reference.colorTransfer !== 'unknown') {
      args.push('-color_trc', reference.colorTransfer);
    }
    if (reference.colorSpace && reference.colorSpace !== 'unknown') {
      args.push('-colorspace', reference.colorSpace);
    }
    if (reference.colorRange && reference.colorRange !== 'unknown') {
      args.push('-color_range', reference.colorRange);
    }

    if (anyHasAudio) {
      args.push('-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2');
    }

    args.push('-movflags', '+faststart', outputPath);

    const ret = await ffmpeg.exec(args);

    if (ret !== 0) {
      const tail = recentLogs.slice(-6).join(' ').trim();
      throw new Error(
        `Failed to combine videos (code ${ret}). ${tail ? tail.slice(0, 180) : 'One of the files may use an unsupported codec.'}`
      );
    }

    onProgress?.({
      phase: 'reading',
      percent: 96,
      message: 'Preparing MP4 download…',
    });

    const data = await ffmpeg.readFile(outputPath);
    if (!(data instanceof Uint8Array) || data.byteLength === 0) {
      throw new Error('The combined output file was empty. Please try again.');
    }

    // Copy into a standard ArrayBuffer-backed Uint8Array for Blob creation
    const copied = new Uint8Array(data.byteLength);
    copied.set(data);
    const blob = new Blob([copied.buffer], { type: 'video/mp4' });

    onProgress?.({
      phase: 'done',
      percent: 100,
      message: `Combined MP4 ready (${formatBytes(blob.size)}).`,
    });

    return blob;
  } catch (err) {
    const message = normalizeErrorMessage(err);
    if (/out of memory|crashed/i.test(message)) {
      resetFFmpegInstance();
    }
    throw new Error(message);
  } finally {
    ffmpeg.off('log', onLog);
    ffmpeg.off('progress', onFfmpegProgress);
    for (const op of overlayPaths) {
      try {
        await ffmpeg.deleteFile(op);
      } catch {
        // ignore
      }
    }
    try {
      await ffmpeg.deleteFile(outputPath);
    } catch {
      // ignore
    }
    await session.cleanup();
  }
}
