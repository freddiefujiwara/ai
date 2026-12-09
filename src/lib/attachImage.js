// 添付画像のブラウザ側の前処理。選択・貼り付け・ドロップされた
// 画像をアップロードに適した形 (PNG/JPEG/WebP/GIF、1枚10MBまで、
// 大きいものは canvas で長辺2560px・2MB 目安に縮小) に整える。
// canvas の使えない環境では元のデータをそのまま返す。

export const ATTACH_ALLOWED_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
export const ATTACH_MAX_COUNT = 4;
export const ATTACH_MAX_BYTES = 10 * 1024 * 1024;
const SHRINK_THRESHOLD_BYTES = 2 * 1024 * 1024;
const MAX_DIMENSION = 2560;
const JPEG_QUALITIES = [0.85, 0.7, 0.55, 0.4];

export function isAttachableImage(file) {
  return !!file && ATTACH_ALLOWED_TYPES.includes(String(file.type || '').toLowerCase());
}

// data URL のカンマ以降が base64 本体。
export function dataUrlToBase64(dataUrl) {
  const i = String(dataUrl).indexOf(',');
  return i < 0 ? '' : String(dataUrl).slice(i + 1);
}

export function readAsDataURL(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('read_failed'));
    reader.readAsDataURL(blob);
  });
}

// 長辺を maxDim に収める (拡大はしない)。
export function fitWithin(width, height, maxDim = MAX_DIMENSION) {
  const w = Number(width) || 0;
  const h = Number(height) || 0;
  if (!w || !h) return { width: 0, height: 0 };
  const scale = Math.min(1, maxDim / Math.max(w, h));
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

function loadImage(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('image_load_failed'));
    img.src = dataUrl;
  });
}

// file をアップロード用の { name, contentType, dataBase64 } にする。
// GIF はアニメーションを壊さないよう再圧縮せず、10MB 超は弾く。
export async function shrinkImage(file) {
  if (!isAttachableImage(file)) throw new Error('unsupported_type');
  const name = String((file && file.name) || 'image');
  const type = String(file.type).toLowerCase();
  const asIs = async () => ({
    name,
    contentType: type,
    dataBase64: dataUrlToBase64(await readAsDataURL(file)),
  });
  if (file.size > ATTACH_MAX_BYTES && type === 'image/gif') throw new Error('too_large');
  if (file.size <= SHRINK_THRESHOLD_BYTES || type === 'image/gif') return asIs();
  try {
    const dataUrl = await readAsDataURL(file);
    const img = await loadImage(dataUrl);
    const { width, height } = fitWithin(img.naturalWidth, img.naturalHeight);
    if (!width) throw new Error('image_load_failed');
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = typeof canvas.getContext === 'function' && canvas.getContext('2d');
    if (!ctx) throw new Error('canvas_unavailable');
    // JPEG 化で透過が黒く潰れないよう白で下地を塗る。
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);
    let smallest = null;
    for (const q of JPEG_QUALITIES) {
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', q));
      if (!blob) break;
      smallest = blob;
      if (blob.size <= SHRINK_THRESHOLD_BYTES) break;
    }
    if (!smallest) throw new Error('canvas_unavailable');
    return { name, contentType: 'image/jpeg', dataBase64: dataUrlToBase64(await readAsDataURL(smallest)) };
  } catch (err) {
    if (file.size > ATTACH_MAX_BYTES) throw new Error('too_large');
    return asIs();
  }
}
