import * as ZXing from 'html5-qrcode/third_party/zxing-js.umd.js';

const QR_HINTS = new Map([
  [ZXing.DecodeHintType.POSSIBLE_FORMATS, [ZXing.BarcodeFormat.QR_CODE]],
  [ZXing.DecodeHintType.TRY_HARDER, true],
]);

let cachedBarcodeDetector = null;
let barcodeDetectorChecked = false;

function getBarcodeDetector() {
  if (barcodeDetectorChecked) return cachedBarcodeDetector;
  barcodeDetectorChecked = true;
  try {
    if (typeof window !== 'undefined' && 'BarcodeDetector' in window) {
      cachedBarcodeDetector = new window.BarcodeDetector({ formats: ['qr_code'] });
    }
  } catch {
    cachedBarcodeDetector = null;
  }
  return cachedBarcodeDetector;
}

function createWorkingCanvas(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  return canvas;
}

function drawRegionToCanvas(source, sx, sy, sw, sh, targetW, targetH, { padding = 24, smooth = true } = {}) {
  const canvas = createWorkingCanvas(targetW + padding * 2, targetH + padding * 2);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  // Solid white quiet zone prevents transparent edges from turning black in luminance conversion.
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingEnabled = smooth;
  ctx.drawImage(source, sx, sy, sw, sh, padding, padding, targetW, targetH);
  return canvas;
}

function decodeWithZXing(canvas, { tryInverted = false } = {}) {
  const reader = new ZXing.QRCodeReader();
  const luminance = new ZXing.HTMLCanvasElementLuminanceSource(canvas);

  try {
    const hybrid = new ZXing.BinaryBitmap(new ZXing.HybridBinarizer(luminance));
    const result = reader.decode(hybrid, QR_HINTS);
    if (result?.getText) return result.getText();
  } catch {
    // Fall through to alternative binarizers.
  }

  try {
    const global = new ZXing.BinaryBitmap(new ZXing.GlobalHistogramBinarizer(luminance));
    const result = reader.decode(global, QR_HINTS);
    if (result?.getText) return result.getText();
  } catch {
    // Fall through to inverted check if requested.
  }

  if (tryInverted) {
    try {
      const invertedSource = new ZXing.InvertedLuminanceSource(luminance);
      const inverted = new ZXing.BinaryBitmap(new ZXing.HybridBinarizer(invertedSource));
      const result = reader.decode(inverted, QR_HINTS);
      if (result?.getText) return result.getText();
    } catch {
      // No QR found in inverted luminance either.
    }
  }

  return null;
}

export async function decodeCanvas(canvas, options = {}) {
  if (!canvas || !canvas.width || !canvas.height) return null;

  const detector = getBarcodeDetector();
  if (detector) {
    try {
      const barcodes = await detector.detect(canvas);
      const match = barcodes?.find((b) => b?.rawValue);
      if (match?.rawValue) return match.rawValue;
    } catch {
      // Ignore native detector failure and fall back to ZXing.
    }
  }

  return decodeWithZXing(canvas, options);
}

export async function decodeVideoFrame(video, { thorough = false } = {}) {
  if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
    return null;
  }

  const vw = video.videoWidth;
  const vh = video.videoHeight;
  const minDim = Math.min(vw, vh);

  // 1. Center crop matching the scanner overlay frame (removes background clutter).
  const cropSize = Math.round(minDim * 0.68);
  const cx = Math.round((vw - cropSize) / 2);
  const cy = Math.round((vh - cropSize) / 2);
  const centerCanvas = drawRegionToCanvas(video, cx, cy, cropSize, cropSize, cropSize, cropSize, {
    padding: 20,
    smooth: true,
  });
  const centerResult = await decodeCanvas(centerCanvas, { tryInverted: thorough });
  if (centerResult) return centerResult;

  // 2. Full video frame fallback.
  const fullCanvas = drawRegionToCanvas(video, 0, 0, vw, vh, vw, vh, {
    padding: 16,
    smooth: true,
  });
  const fullResult = await decodeCanvas(fullCanvas, { tryInverted: thorough });
  if (fullResult) return fullResult;

  if (!thorough) return null;

  // 3. Tighter upscaled center crop for smaller/dense QR codes held further from the camera.
  const tightSize = Math.round(minDim * 0.5);
  const tx = Math.round((vw - tightSize) / 2);
  const ty = Math.round((vh - tightSize) / 2);
  const upscaledSide = Math.max(tightSize, 640);
  const tightCanvas = drawRegionToCanvas(video, tx, ty, tightSize, tightSize, upscaledSide, upscaledSide, {
    padding: 24,
    smooth: true,
  });
  return decodeCanvas(tightCanvas, { tryInverted: true });
}

function loadImageFromFile(file) {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('IMAGE_LOAD_FAILED'));
    };
    img.src = objectUrl;
  });
}

export async function decodeQrImageFile(file) {
  if (!file) throw new Error('QR_DECODE_FAILED');

  let image;
  try {
    image = await loadImageFromFile(file);
  } catch {
    throw new Error('QR_DECODE_FAILED');
  }

  const iw = image.naturalWidth || image.width;
  const ih = image.naturalHeight || image.height;
  if (!iw || !ih) throw new Error('QR_DECODE_FAILED');

  // Cap huge camera photos first for fast decoding, then also try original / crops if needed.
  const maxDim = 1400;
  const scaleDown = Math.min(1, maxDim / Math.max(iw, ih));
  const scaledW = Math.round(iw * scaleDown);
  const scaledH = Math.round(ih * scaleDown);

  const primaryCanvas = drawRegionToCanvas(image, 0, 0, iw, ih, scaledW, scaledH, {
    padding: 32,
    smooth: true,
  });
  const primaryResult = await decodeCanvas(primaryCanvas, { tryInverted: true });
  if (primaryResult) return primaryResult;

  if (scaleDown < 1) {
    const origCanvas = drawRegionToCanvas(image, 0, 0, iw, ih, iw, ih, {
      padding: 32,
      smooth: false,
    });
    const origResult = await decodeCanvas(origCanvas, { tryInverted: true });
    if (origResult) return origResult;
  }

  // Small QR images benefit from crisp upscaling.
  if (Math.max(iw, ih) < 700) {
    for (const smooth of [false, true]) {
      const upCanvas = drawRegionToCanvas(image, 0, 0, iw, ih, iw * 2, ih * 2, {
        padding: 40,
        smooth,
      });
      const upResult = await decodeCanvas(upCanvas, { tryInverted: true });
      if (upResult) return upResult;
    }
  }

  // Region crops handle downloaded Health Cards (QR in top-right or center) and full screenshots.
  const regions = [
    [0.45, 0, 0.55, 0.7],   // Top-right (VillagerQRCardExport)
    [0.12, 0.12, 0.76, 0.76], // Center (QRCard & centered photos)
    [0, 0, 1, 0.6],         // Top half
    [0, 0.35, 1, 0.65],     // Bottom half
    [0, 0, 0.6, 0.7],       // Top-left
    [0.4, 0.35, 0.6, 0.65], // Bottom-right
    [0, 0.35, 0.6, 0.65],   // Bottom-left
  ];

  for (const [rx, ry, rw, rh] of regions) {
    const sx = Math.round(iw * rx);
    const sy = Math.round(ih * ry);
    const sw = Math.max(1, Math.round(iw * rw));
    const sh = Math.max(1, Math.round(ih * rh));

    const cropScale = Math.max(1, Math.min(2, 900 / Math.max(sw, sh)));
    const cropCanvas = drawRegionToCanvas(
      image,
      sx,
      sy,
      sw,
      sh,
      Math.round(sw * cropScale),
      Math.round(sh * cropScale),
      { padding: 32, smooth: cropScale <= 1 }
    );
    const cropResult = await decodeCanvas(cropCanvas, { tryInverted: true });
    if (cropResult) return cropResult;
  }

  throw new Error('QR_DECODE_FAILED');
}
