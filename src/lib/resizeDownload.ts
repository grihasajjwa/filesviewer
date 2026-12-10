import { saveAs } from "file-saver";

/** Clamp the target size (KB) the user typed into a safe range (1 KB – 1 GB). */
export const clampTargetKb = (kb: number): number =>
  Math.min(1024 * 1024, Math.max(1, Math.round(kb)));

/**
 * Bytes → whole KB (at least 1), rounded upward.
 *
 * A rounded-down display can claim a 242.4 KB original is 242 KB, then make
 * the default target smaller than the original by surprise. Ceiling keeps the
 * displayed value and the byte limit honest: a shown N KB file is never more
 * than N × 1024 bytes.
 */
export const bytesToKb = (bytes: number): number =>
  Math.max(1, Math.ceil(bytes / 1024));

/** "report.pdf" + 500 => "report-resized-500kb.pdf". */
export const withSizeSuffix = (filename: string, kb: number): string => {
  const dot = filename.lastIndexOf(".");
  const suffix = `-resized-${kb}kb`;
  if (dot <= 0) return `${filename}${suffix}`;
  return `${filename.slice(0, dot)}${suffix}${filename.slice(dot)}`;
};

/** Quality bounds for re-encoding: never mush, never bloated. */
export const MIN_JPEG_QUALITY = 0.35;
export const MAX_JPEG_QUALITY = 0.95;

/** Scale bounds shared by the image and PDF tuners. */
export const MIN_SCALE = 0.1;
export const MAX_SCALE = 1.5;

/** PDF raster settings: ~96 DPI first; JPEG quality is traded before DPI. */
export const PDF_READABLE_SCALE = 1.33;
export const PDF_QUALITY_HIGH = 0.85;
export const PDF_QUALITY_FLOOR = 0.4;
export const PDF_MIN_SCALE = 0.5;
// PDFs are measured after the whole document has been re-encoded, so a few
// extra feedback passes are needed for mixed page sizes and scans. Each pass
// still keeps the best result that is within the requested byte limit.
export const PDF_MAX_RENDER_PASSES = 6;

export type ResizeProgress = (message: string) => void;

/**
 * Next scale after a sizing attempt. Over target → shrink by the measured
 * size ratio; far under target (< 85% of it) → grow so the whole size budget
 * is used; inside the 85–100% band → unchanged, meaning "around the target".
 */
export const refineScaleForTarget = (scale: number, outKb: number, targetKb: number): number => {
  if (outKb <= 0 || targetKb <= 0) return scale;
  if (outKb > targetKb) return Math.max(MIN_SCALE, scale * Math.sqrt(targetKb / outKb));
  if (outKb < targetKb * 0.85) {
    return Math.min(MAX_SCALE, scale * Math.min(1.3, Math.sqrt(targetKb / outKb)));
  }
  return scale;
};

/**
 * JPEG quality that fits `targetKb` when full quality would produce `estHighKb`
 * (JPEG size grows roughly with quality^1.5). Never below the quality floor:
 * readability is protected by trading quality first and DPI only as a fallback.
 */
export const estimateQualityForTarget = (estHighKb: number, targetKb: number): number => {
  if (estHighKb <= 0 || targetKb <= 0 || estHighKb <= targetKb) return PDF_QUALITY_HIGH;
  return Math.max(PDF_QUALITY_FLOOR, PDF_QUALITY_HIGH * Math.pow((targetKb * 0.92) / estHighKb, 2 / 3));
};

/**
 * Pick the candidate closest to the target from below (largest that still fits).
 * When nothing fits, fall back to the smallest candidate so the file still shrinks.
 */
export const pickBestSizeIndex = (sizesKb: number[], targetKb: number): number => {
  if (sizesKb.length === 0) return -1;
  let best = -1;
  let bestSize = -1;
  let smallest = 0;
  sizesKb.forEach((size, i) => {
    if (size <= targetKb && size > bestSize) {
      bestSize = size;
      best = i;
    }
    if (size < sizesKb[smallest]) smallest = i;
  });
  return best >= 0 ? best : smallest;
};

/** Pick the largest byte-sized candidate that fits the requested KB exactly. */
export const pickBestByteSizeIndex = (sizesBytes: number[], targetKb: number): number => {
  if (sizesBytes.length === 0) return -1;
  const targetBytes = clampTargetKb(targetKb) * 1024;
  let best = -1;
  let bestSize = -1;
  let smallest = 0;
  sizesBytes.forEach((size, index) => {
    if (size <= targetBytes && size > bestSize) {
      best = index;
      bestSize = size;
    }
    if (size < sizesBytes[smallest]) smallest = index;
  });
  return best >= 0 ? best : smallest;
};

export interface PdfRenderSettings {
  scale: number;
  quality: number;
}

/** Adjust PDF render quality first, then page resolution, using the measured output size. */
export const refinePdfRenderSettings = (
  scale: number,
  quality: number,
  outputBytes: number,
  targetKb: number,
): PdfRenderSettings => {
  if (outputBytes <= 0 || targetKb <= 0) return { scale, quality };
  const targetBytes = clampTargetKb(targetKb) * 1024 * 0.92;
  const ratio = targetBytes / outputBytes;
  const nextQuality = quality * Math.pow(ratio, 2 / 3);

  if (nextQuality < PDF_QUALITY_FLOOR) {
    return {
      scale: Math.max(PDF_MIN_SCALE, scale * Math.sqrt(ratio)),
      quality: PDF_QUALITY_FLOOR,
    };
  }
  if (nextQuality > PDF_QUALITY_HIGH) {
    return {
      scale: Math.min(MAX_SCALE, scale * Math.sqrt(ratio)),
      quality: PDF_QUALITY_HIGH,
    };
  }
  return { scale, quality: nextQuality };
};

const fetchBlob = async (url: string): Promise<Blob> => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not load the file (status ${res.status}).`);
  return res.blob();
};

/** Download the file exactly as stored. */
export const downloadOriginal = async (url: string, filename: string): Promise<void> => {
  try {
    // Fetch to a blob first so the download keeps a proper filename everywhere.
    const blob = await fetchBlob(url);
    saveAs(blob, filename);
  } catch {
    saveAs(url, filename);
  }
};

const toBlob = (canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob | null> =>
  new Promise((resolve) => canvas.toBlob(resolve, type, quality));

const yieldToBrowser = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** Rasterize the bitmap at `scale` onto a canvas (white backdrop for JPEG). */
const drawScaled = (bitmap: ImageBitmap, scale: number, flatten: boolean): HTMLCanvasElement | null => {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  if (flatten) {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas;
};

/**
 * Re-encode the image so it lands just under `targetKb` with the best quality:
 * binary-search the JPEG quality at full resolution (largest quality that still
 * fits, so the whole size budget is spent on sharpness), and only shrink the
 * dimensions when no quality at full size can reach the target.
 * PNGs that fit keep their native format (transparency preserved); PNGs that
 * cannot reach the target are flattened to JPEG (white background).
 */
export const resizeImageBlob = async (
  blob: Blob,
  targetKb: number,
  onProgress?: ResizeProgress,
): Promise<Blob> => {
  const target = clampTargetKb(targetKb);
  const bitmap = await createImageBitmap(blob);
  const isPngSource = blob.type === "image/png" || blob.type === "image/gif";
  const candidates: { size: number; blob: Blob }[] = [];
  let scale = 1;

  try {
    // A four-pass 70% scale reduction bottoms out around 24% of the original
    // dimensions, which is not enough for some high-detail photos. Continue
    // down to the documented minimum scale before reporting that the requested
    // byte limit cannot be met.
    for (let round = 0; scale >= MIN_SCALE; round++) {
      onProgress?.(`Optimizing image · pass ${round + 1}`);
      await yieldToBrowser();
      if (isPngSource) {
        const canvas = drawScaled(bitmap, scale, false);
        const png = canvas ? await toBlob(canvas, "image/png") : null;
        if (png) {
          candidates.push({ size: png.size, blob: png });
          if (png.size <= target * 1024) break;
        }
      }
      let fit = false;
      let lo = MIN_JPEG_QUALITY;
      let hi = MAX_JPEG_QUALITY;
      const jpegCanvas = drawScaled(bitmap, scale, true);
      for (let step = 0; step < 7; step++) {
        const quality = step === 0 ? hi : (lo + hi) / 2;
        const jpeg = jpegCanvas ? await toBlob(jpegCanvas, "image/jpeg", quality) : null;
        if (!jpeg) continue;
        candidates.push({ size: jpeg.size, blob: jpeg });
        if (jpeg.size <= target * 1024) {
          fit = true;
          lo = quality;
        } else {
          hi = quality;
        }
        if (hi - lo <= 0.04) break;
      }
      if (fit) break;
      scale *= 0.7;
    }
  } finally {
    bitmap.close();
  }

  const best = candidates[pickBestByteSizeIndex(candidates.map((candidate) => candidate.size), target)];
  if (!best) throw new Error("Could not resize the image.");
  if (best.size > target * 1024) {
    throw new Error(`Could not reduce this image to ${target} KB. Try a larger target.`);
  }
  return best.blob;
};

/** Scale every page of a PDF by `scale` (pages stay vector, so text stays sharp). */
export const scalePdfBlob = async (bytes: Uint8Array, scale: number): Promise<Blob> => {
  const { PDFDocument } = await import("pdf-lib");
  const out = await PDFDocument.create();
  const embedded = await out.embedPdf(bytes);
  embedded.forEach((page) => {
    const target = out.addPage([page.width * scale, page.height * scale]);
    target.drawPage(page, { xScale: scale, yScale: scale });
  });
  const saved = await out.save();
  return new Blob([saved as BlobPart], { type: "application/pdf" });
};

let pdfWorkerConfigured = false;
const configurePdfWorker = async (): Promise<void> => {
  if (pdfWorkerConfigured) return;
  const workerUrl = (await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default;
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  pdfWorkerConfigured = true;
};

/** Render one page to a JPEG blob at the given scale/quality. */
const renderPageToJpeg = async (
  page: import("pdfjs-dist").PDFPageProxy,
  scale: number,
  quality: number,
): Promise<{ jpeg: Blob; viewport: import("pdfjs-dist").PageViewport }> => {
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Could not render the PDF.");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvas, canvasContext: ctx, viewport }).promise;
  const jpeg = await toBlob(canvas, "image/jpeg", quality);
  if (!jpeg) throw new Error("Could not render the PDF.");
  page.cleanup();
  return { jpeg, viewport };
};

/** Render every page to a JPEG at `scale`/`quality` and pack it into a new PDF. */
const renderPdfToJpegPdf = async (
  doc: import("pdfjs-dist").PDFDocumentProxy,
  scale: number,
  quality: number,
  onProgress?: ResizeProgress,
): Promise<Blob> => {
  const { PDFDocument } = await import("pdf-lib");
  const out = await PDFDocument.create();
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const { jpeg, viewport } = await renderPageToJpeg(page, scale, quality);
    const img = await out.embedJpg(new Uint8Array(await jpeg.arrayBuffer()));
    const pdfPage = out.addPage([viewport.width, viewport.height]);
    pdfPage.drawImage(img, { x: 0, y: 0, width: viewport.width, height: viewport.height });
    onProgress?.(`Rendering PDF page ${i} of ${doc.numPages}`);
    await yieldToBrowser();
  }
  const saved = await out.save();
  return new Blob([saved as BlobPart], { type: "application/pdf" });
};

/**
 * Rasterize the PDF toward `targetKb` at the best quality the budget allows,
 * the way iLovePDF-style compressors do: keep the page resolution readable
 * (~96 DPI), trade JPEG quality for size first, and reduce the DPI only when
 * even the lowest quality cannot fit. A one-page probe measures the real
 * bytes-per-pixel so the first full render starts close to the target.
 */
const rasterizePdfToTarget = async (
  bytes: Uint8Array,
  targetKb: number,
  onProgress?: ResizeProgress,
): Promise<Blob | null> => {
  await configurePdfWorker();
  const pdfjs = await import("pdfjs-dist");
  // Copy the bytes: the PDF worker takes ownership of the buffer it is given.
  const task = pdfjs.getDocument({ data: bytes.slice() });
  const doc = await task.promise;
  try {
    // Probe the first page at the readable setting to learn bytes-per-pixel.
    onProgress?.("Measuring PDF pages…");
    const probePage = await doc.getPage(1);
    const probe = await renderPageToJpeg(probePage, PDF_READABLE_SCALE, PDF_QUALITY_HIGH);
    const probePixels = probe.viewport.width * probe.viewport.height;
    const bytesPerPixel = probe.jpeg.size / Math.max(1, probePixels);

    let totalPixels = 0;
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const vp = page.getViewport({ scale: 1 });
      totalPixels += vp.width * vp.height;
      page.cleanup();
    }

    const estimateKb = (scale: number, quality: number): number =>
      bytesToKb(totalPixels * scale * scale * bytesPerPixel * Math.pow(quality / PDF_QUALITY_HIGH, 1.5));

    // Spend spare budget on sharpness: raise the DPI while full quality fits.
    let scale = PDF_READABLE_SCALE;
    while (scale < MAX_SCALE && estimateKb(scale * 1.15, PDF_QUALITY_HIGH) <= targetKb * 0.9) {
      scale *= 1.15;
    }

    const quality = estimateQualityForTarget(estimateKb(scale, PDF_QUALITY_HIGH), targetKb);
    const candidates: { size: number; blob: Blob }[] = [];
    let settings = { scale, quality };
    for (let i = 0; i < PDF_MAX_RENDER_PASSES; i++) {
      onProgress?.(`Compressing PDF · pass ${i + 1} of ${PDF_MAX_RENDER_PASSES}`);
      const out = await renderPdfToJpegPdf(
        doc,
        settings.scale,
        settings.quality,
        (message) => onProgress?.(`Pass ${i + 1}/${PDF_MAX_RENDER_PASSES} · ${message}`),
      );
      candidates.push({ size: out.size, blob: out });
      if (out.size <= targetKb * 1024 && out.size >= targetKb * 1024 * 0.85) break;
      const next = refinePdfRenderSettings(settings.scale, settings.quality, out.size, targetKb);
      if (next.scale === settings.scale && next.quality === settings.quality) break;
      settings = next;
    }
    const bestIndex = pickBestByteSizeIndex(candidates.map((candidate) => candidate.size), targetKb);
    return candidates[bestIndex]?.blob ?? null;
  } finally {
    await task.destroy();
  }
};

/**
 * Re-encode the PDF until it lands at/below `targetKb`. Rasterizing is the only
 * way to genuinely shrink a PDF; the vector scaler is the fallback and can only
 * scale pages down, not compress the underlying content.
 */
export const resizePdfBlob = async (
  bytes: Uint8Array,
  targetKb: number,
  onProgress?: ResizeProgress,
): Promise<Blob> => {
  const target = clampTargetKb(targetKb);
  const targetBytes = target * 1024;
  let rasterized: Blob | null = null;
  try {
    rasterized = await rasterizePdfToTarget(bytes, target, onProgress);
  } catch (error) {
    console.warn("PDF rasterization failed, falling back to vector scaling:", error);
  }
  if (rasterized) {
    if (rasterized.size <= targetBytes) return rasterized;
    throw new Error(`Could not reduce this PDF to ${target} KB while keeping it readable. Try a larger target.`);
  }

  onProgress?.("Trying a second PDF compression method…");
  let scale = Math.min(1, Math.sqrt(target / bytesToKb(bytes.byteLength)));
  const candidates: Blob[] = [];
  for (let i = 0; i < 3; i++) {
    const out = await scalePdfBlob(bytes, scale);
    candidates.push(out);
    const outKb = bytesToKb(out.size);
    if (out.size <= targetBytes) break;
    const next = refineScaleForTarget(scale, outKb, target);
    if (next >= scale) break;
    scale = next;
  }
  const bestIndex = pickBestByteSizeIndex(candidates.map((candidate) => candidate.size), target);
  const best = candidates[bestIndex] ?? null;
  if (!best) throw new Error("Could not resize the PDF.");
  if (best.size > targetBytes) {
    throw new Error(`Could not reduce this PDF to ${target} KB. Try a larger target.`);
  }
  return best;
};

export interface PreparedFileDownload {
  blob: Blob;
  filename: string;
  sizeBytes: number;
  targetKb: number;
}

/** Prepare a download without saving it yet, so the final save can use a fresh user action. */
export const prepareResizedDownload = async (
  url: string,
  filename: string,
  targetKb: number,
  kind: "image" | "pdf",
  onProgress?: ResizeProgress,
): Promise<PreparedFileDownload> => {
  const target = clampTargetKb(targetKb);
  const targetBytes = target * 1024;
  onProgress?.("Loading original file…");
  const blob = await fetchBlob(url);
  if (targetBytes >= blob.size) {
    return { blob, filename, sizeBytes: blob.size, targetKb: target };
  }

  onProgress?.(kind === "pdf" ? "Preparing PDF…" : "Preparing image…");
  const resized =
    kind === "pdf"
      ? await resizePdfBlob(new Uint8Array(await blob.arrayBuffer()), target, onProgress)
      : await resizeImageBlob(blob, target, onProgress);
  if (resized.size > targetBytes) {
    throw new Error(`Could not create a file at or below ${target} KB. Try a larger target.`);
  }
  if (resized.size >= blob.size) {
    throw new Error("The requested size could not be reached without making the file larger.");
  }
  return {
    blob: resized,
    filename: withSizeSuffix(filename, bytesToKb(resized.size)),
    sizeBytes: resized.size,
    targetKb: target,
  };
};

/** Start a same-origin download from a prepared Blob. */
export const downloadBlob = (blob: Blob, filename: string): void => {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.hidden = true;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
};

/** Use the native share sheet on supported phones; otherwise download the prepared Blob. */
export const deliverPreparedFile = async (
  blob: Blob,
  filename: string,
): Promise<"downloaded" | "shared" | "cancelled"> => {
  const file = new File([blob], filename, { type: blob.type });
  const isTouchDevice = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
  if (isTouchDevice && navigator.share && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: filename });
      return "shared";
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return "cancelled";
    }
  }
  downloadBlob(blob, filename);
  return "downloaded";
};

/**
 * Download the file at (about) the requested size in KB.
 * Returns the byte size that was actually saved. Never saves a file larger
 * than the original: if every attempt comes out bigger, the original downloads.
 * Only image and PDF files are resizable; anything else downloads as-is.
 */
export const downloadResized = async (
  url: string,
  filename: string,
  targetKb: number,
  kind: "image" | "pdf",
  onProgress?: ResizeProgress,
): Promise<number> => {
  const prepared = await prepareResizedDownload(url, filename, targetKb, kind, onProgress);
  saveAs(prepared.blob, prepared.filename);
  return prepared.sizeBytes;
};
