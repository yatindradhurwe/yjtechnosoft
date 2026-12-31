import api from './api';

/**
 * Instagram only accepts JPEG photos between 4:5 (portrait) and 1.91:1 (landscape).
 * Convert any photo to JPEG and add a white border when its shape is outside that range.
 */
async function toJpeg(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode().catch(() => { throw new Error(`${file.name} is not a photo this browser can open`); });
    const ratio = img.naturalWidth / img.naturalHeight;
    let boxW = img.naturalWidth;
    let boxH = img.naturalHeight;
    if (ratio < 0.8) boxW = boxH * 0.8;
    else if (ratio > 1.91) boxH = boxW / 1.91;
    const scale = Math.min(1, 1440 / boxW);
    const canvas = document.createElement('canvas');
    // round inwards so the result never lands just outside the allowed range
    canvas.width = ratio < 0.8 ? Math.ceil(boxW * scale) : Math.round(boxW * scale);
    canvas.height = ratio > 1.91 ? Math.ceil(boxH * scale) : Math.round(boxH * scale);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const w = img.naturalWidth * scale;
    const h = img.naturalHeight * scale;
    ctx.drawImage(img, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
    return new File([blob], `${file.name.replace(/\.[^.]+$/, '') || 'photo'}.jpg`, { type: 'image/jpeg' });
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Uploads a photo or MP4/MOV video, returns { url, type } */
export async function uploadSocialMedia(file) {
  const video = file.type.startsWith('video/') || /\.(mp4|mov)$/i.test(file.name);
  if (video && !/\.(mp4|mov)$/i.test(file.name)) throw new Error('Videos must be MP4 or MOV');
  if (video && file.size > 60 * 1024 * 1024) throw new Error('Videos can be at most 60 MB');
  const fd = new FormData();
  fd.append('file', video ? file : await toJpeg(file));
  const { data } = await api.post('/social/media', fd);
  return data;
}
