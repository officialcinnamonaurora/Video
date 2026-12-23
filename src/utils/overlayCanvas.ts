import type { VideoSlot } from '../types';

export const OUTPUT_WIDTH = 720;
export const OUTPUT_HEIGHT = 1280;
export const OVERLAY_HEIGHT = 248;
export const VIDEO_AREA_WIDTH = OUTPUT_WIDTH;
export const VIDEO_AREA_HEIGHT = OUTPUT_HEIGHT - OVERLAY_HEIGHT; // 1032

const HORIZONTAL_PADDING = 24;
const TOP_PADDING = 20;
const BOX_GAP = 16;
const BOX_WIDTH = (OUTPUT_WIDTH - HORIZONTAL_PADDING * 2 - BOX_GAP * 3) / 4; // 156
const BOX_HEIGHT = 208; // 3:4 portrait aspect ratio
const BOX_RADIUS = 16;

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
  if (!src) return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  x: number,
  y: number,
  w: number,
  h: number
) {
  const imgRatio = img.naturalWidth / img.naturalHeight;
  const boxRatio = w / h;
  let sx = 0;
  let sy = 0;
  let sw = img.naturalWidth;
  let sh = img.naturalHeight;

  if (imgRatio > boxRatio) {
    sw = img.naturalHeight * boxRatio;
    sx = (img.naturalWidth - sw) / 2;
  } else {
    sh = img.naturalWidth / boxRatio;
    sy = (img.naturalHeight - sh) / 2;
  }

  ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
}

/**
 * Draws the top row of 4 numbered portrait thumbnails (720x248) with
 * activeIndex highlighted and the other 3 dimmed, returned as PNG bytes.
 */
export async function renderOverlayRowPng(
  slots: VideoSlot[],
  activeIndex: number
): Promise<Uint8Array> {
  const canvas = document.createElement('canvas');
  canvas.width = OUTPUT_WIDTH;
  canvas.height = OVERLAY_HEIGHT;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not create canvas context for overlay generation.');
  }

  // Pure black background blends seamlessly with video letterboxing/pillarboxing.
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, OUTPUT_WIDTH, OVERLAY_HEIGHT);

  const images = await Promise.all(slots.map((slot) => loadImage(slot.thumbnailUrl)));

  for (let i = 0; i < 4; i++) {
    const x = HORIZONTAL_PADDING + i * (BOX_WIDTH + BOX_GAP);
    const y = TOP_PADDING;
    const isActive = i === activeIndex;
    const img = images[i];

    // Subtle outer glow on the active box
    if (isActive) {
      ctx.save();
      drawRoundedRect(ctx, x, y, BOX_WIDTH, BOX_HEIGHT, BOX_RADIUS);
      ctx.shadowColor = 'rgba(255, 255, 255, 0.25)';
      ctx.shadowBlur = 18;
      ctx.fillStyle = '#09090b';
      ctx.fill();
      ctx.restore();
    }

    // Clip to rounded portrait box
    ctx.save();
    drawRoundedRect(ctx, x, y, BOX_WIDTH, BOX_HEIGHT, BOX_RADIUS);
    ctx.clip();

    ctx.fillStyle = '#18181b';
    ctx.fillRect(x, y, BOX_WIDTH, BOX_HEIGHT);

    if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
      drawCoverImage(ctx, img, x, y, BOX_WIDTH, BOX_HEIGHT);
    }

    // Dim the 3 inactive thumbnails
    if (!isActive) {
      ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
      ctx.fillRect(x, y, BOX_WIDTH, BOX_HEIGHT);
    }

    // Number badge (1–4) in top-left corner matching the app styling
    const badgeX = x + 10;
    const badgeY = y + 10;
    const badgeW = 28;
    const badgeH = 26;

    drawRoundedRect(ctx, badgeX, badgeY, badgeW, badgeH, 7);
    if (isActive) {
      ctx.fillStyle = '#f4f4f5';
      ctx.fill();
    } else {
      ctx.fillStyle = 'rgba(0, 0, 0, 0.78)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(63, 63, 70, 0.85)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    ctx.font = '600 16px "JetBrains Mono", ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = isActive ? '#09090b' : '#e4e4e7';
    ctx.fillText(String(i + 1), badgeX + badgeW / 2, badgeY + badgeH / 2 + 0.5);

    ctx.restore();

    // Box border
    ctx.save();
    drawRoundedRect(ctx, x, y, BOX_WIDTH, BOX_HEIGHT, BOX_RADIUS);
    ctx.strokeStyle = isActive ? '#f4f4f5' : '#27272a';
    ctx.lineWidth = isActive ? 3.5 : 1.5;
    ctx.stroke();
    ctx.restore();
  }

  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob((b) => resolve(b), 'image/png')
  );
  if (!blob || blob.size === 0) {
    throw new Error('Failed to generate thumbnail row PNG.');
  }

  return new Uint8Array(await blob.arrayBuffer());
}
