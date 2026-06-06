// Viewer decode worker — runs in an OffscreenCanvas DedicatedWorker context.
// ImageDecoder (WebCodecs) is used when available (~2× faster); falls back to createImageBitmap.

let canvas: OffscreenCanvas | null = null;
let ctx: OffscreenCanvasRenderingContext2D | null = null;
let hasImageDecoder = false;

// rAF-paced rendering: always keep newest, never queue more than one decode.
let latestFrame: ArrayBuffer | null = null;
let decoding = false;

async function decodeAndRender(data: ArrayBuffer): Promise<void> {
  if (!canvas || !ctx) return;
  decoding = true;
  const start = performance.now();

  try {
    if (hasImageDecoder) {
      // WebCodecs path
      const decoder = new ImageDecoder({ data: new Uint8Array(data), type: 'image/jpeg' });
      const result = await decoder.decode();
      const img = result.image;

      if (img.displayWidth !== canvas.width || img.displayHeight !== canvas.height) {
        canvas.width = img.displayWidth;
        canvas.height = img.displayHeight;
      }

      ctx.drawImage(img, 0, 0);
      img.close();
      decoder.close();
    } else {
      // Fallback: createImageBitmap
      const blob = new Blob([data], { type: 'image/jpeg' });
      const bitmap = await createImageBitmap(blob);

      if (bitmap.width !== canvas.width || bitmap.height !== canvas.height) {
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
      }

      ctx.drawImage(bitmap, 0, 0);
      bitmap.close();
    }

    const decodeMs = performance.now() - start;
    self.postMessage({
      type: 'rendered',
      width: canvas.width,
      height: canvas.height,
      decodeMs,
    });
  } catch {
    // Corrupt frame — skip
  }

  decoding = false;

  // If a newer frame arrived while we were decoding, render it now
  if (latestFrame !== null) {
    const next = latestFrame;
    latestFrame = null;
    scheduleRender(next);
  }
}

function scheduleRender(data: ArrayBuffer): void {
  (self as any).requestAnimationFrame(() => {
    if (!decoding) {
      decodeAndRender(data);
    } else {
      // Still decoding previous — update latestFrame so the current decode picks it up
      latestFrame = data;
    }
  });
}

self.onmessage = (event: MessageEvent) => {
  const msg = event.data;

  if (msg.type === 'init') {
    canvas = msg.canvas as OffscreenCanvas;
    ctx = canvas.getContext('2d')!;
    hasImageDecoder = typeof ImageDecoder !== 'undefined';
    return;
  }

  if (msg.type === 'dpr') {
    // DPR hint — not used by worker directly (canvas dims driven by bitmap size)
    return;
  }

  if (msg.type === 'frame') {
    // Always-keep-newest: overwrite latestFrame with incoming
    if (decoding) {
      if (latestFrame !== null) {
        // Previous pending frame is being dropped (overwritten before decode)
        self.postMessage({ type: 'dropped' });
      }
      latestFrame = msg.data as ArrayBuffer;
    } else {
      latestFrame = null;
      scheduleRender(msg.data as ArrayBuffer);
    }
  }
};
