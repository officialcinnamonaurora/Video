import React from 'react';
import { AlertTriangle, X } from 'lucide-react';
import type { MatchReport } from '../types';

interface MismatchModalProps {
  report: MatchReport | null;
  onCancel: () => void;
  onConfirmReencode: () => void;
}

export const MismatchModal: React.FC<MismatchModalProps> = ({
  report,
  onCancel,
  onConfirmReencode,
}) => {
  if (!report) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="mismatch-modal-title"
    >
      <div className="w-full max-w-md max-h-[90dvh] flex flex-col rounded-2xl bg-[#111113] border border-zinc-800 shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 px-4 py-3.5 border-b border-zinc-800/80 shrink-0">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
            <div>
              <h2
                id="mismatch-modal-title"
                className="text-base font-semibold tracking-tight text-zinc-100"
              >
                Videos Don&apos;t Match
              </h2>
              <p className="text-xs text-zinc-400 mt-0.5">
                Re-encoding is needed to join these 4 clips into one MP4.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Cancel"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800/80 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto thin-scroll p-4 space-y-4">
          {/* Differences list */}
          <div>
            <p className="text-xs font-medium text-zinc-300 mb-2">
              Detected differences
            </p>
            <ul className="space-y-1.5">
              {report.reasons.map((reason, i) => (
                <li
                  key={i}
                  className="text-xs text-zinc-300 leading-relaxed pl-3 relative before:content-[''] before:absolute before:left-0 before:top-[7px] before:w-1.5 before:h-1.5 before:rounded-full before:bg-amber-400/80"
                >
                  {reason}
                </li>
              ))}
            </ul>
          </div>

          {/* Stream summary table */}
          <div className="rounded-xl border border-zinc-800 overflow-hidden">
            <table className="w-full text-left text-[11px] font-mono tabular-nums">
              <thead className="bg-zinc-900/90 text-zinc-400 border-b border-zinc-800">
                <tr>
                  <th className="py-2 px-2.5 font-medium">#</th>
                  <th className="py-2 px-2 font-medium">Size</th>
                  <th className="py-2 px-2 font-medium">Video</th>
                  <th className="py-2 px-2 font-medium">FPS</th>
                  <th className="py-2 px-2.5 font-medium">Audio</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/70 bg-zinc-950/60">
                {report.infos.map((info) => (
                  <tr key={info.index} className="text-zinc-200">
                    <td className="py-2 px-2.5 text-zinc-400">{info.index + 1}</td>
                    <td className="py-2 px-2 whitespace-nowrap">
                      {info.displayWidth}×{info.displayHeight}
                    </td>
                    <td className="py-2 px-2 uppercase">{info.videoCodec}</td>
                    <td className="py-2 px-2">
                      {info.fps > 0 ? info.fps.toFixed(info.fps % 1 === 0 ? 0 : 2) : '?'}
                    </td>
                    <td className="py-2 px-2.5 text-zinc-300 whitespace-nowrap">
                      {info.hasAudio
                        ? `${(info.audioCodec || 'audio').toUpperCase()} ${
                            info.audioSampleRate ? `${Math.round(info.audioSampleRate / 1000)}k` : ''
                          }`
                        : 'Silent (pad)'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Output details */}
          <div className="rounded-xl border border-zinc-800/80 bg-zinc-900/40 p-3 text-xs text-zinc-300 leading-relaxed space-y-1">
            <p className="font-medium text-zinc-100">How it will be combined</p>
            <p>
              High-quality H.264 (CRF 18) with AAC 192k audio at video 1&apos;s resolution (
              <span className="font-mono tabular-nums text-zinc-100">
                {report.targetWidth}×{report.targetHeight}
              </span>
              ). Other clips are fitted with black bars so nothing is stretched or cropped, keeping original timing and colors.
            </p>
            {report.missingAudioIndices.length > 0 && report.infos.some((i) => i.hasAudio) && (
              <p className="text-zinc-400">
                Silence matching the exact duration will be added to video{' '}
                {report.missingAudioIndices.map((idx) => `#${idx + 1}`).join(', ')} so audio stays in sync.
              </p>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center gap-2.5 px-4 py-3 border-t border-zinc-800/80 bg-[#0d0d0f] shrink-0">
          <button
            type="button"
            onClick={onCancel}
            className="flex-1 min-h-[46px] px-4 rounded-xl border border-zinc-700 text-sm font-medium text-zinc-200 hover:bg-zinc-800 hover:text-white transition-colors whitespace-nowrap cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirmReencode}
            className="flex-1 min-h-[46px] px-4 rounded-xl bg-zinc-100 text-zinc-950 text-sm font-semibold hover:bg-white active:scale-[0.99] transition-all whitespace-nowrap cursor-pointer"
          >
            Re-encode &amp; Combine
          </button>
        </div>
      </div>
    </div>
  );
};
