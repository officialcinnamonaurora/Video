export interface VideoSlot {
  id: string;
  file: File;
  url: string;
  name: string;
  size: number;
  duration: number;
  width: number;
  height: number;
  thumbnailUrl: string;
}

export interface ProbedVideoInfo {
  index: number;
  fileName: string;
  duration: number;
  videoCodec: string;
  pixFmt: string;
  codedWidth: number;
  codedHeight: number;
  displayWidth: number;
  displayHeight: number;
  rotation: number;
  fps: number;
  fpsRaw: string;
  timeBase: string;
  colorSpace?: string;
  colorTransfer?: string;
  colorPrimaries?: string;
  colorRange?: string;
  hasAudio: boolean;
  audioCodec?: string;
  audioSampleRate?: number;
  audioChannels?: number;
  audioTimeBase?: string;
}

export interface MatchReport {
  canStreamCopy: boolean;
  reasons: string[];
  infos: ProbedVideoInfo[];
  reference: ProbedVideoInfo;
  missingAudioIndices: number[];
  targetWidth: number;
  targetHeight: number;
  targetFps: string;
}

export type CombinePhase =
  | 'idle'
  | 'loading'
  | 'inspecting'
  | 'confirm-reencode'
  | 'writing'
  | 'combining'
  | 'reading'
  | 'done'
  | 'error';

export interface CombineProgress {
  phase: CombinePhase;
  percent: number;
  message: string;
}
