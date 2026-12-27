// 上传和模型返回只接受三种栅格格式。魔数用于排除伪造的类型，不在服务端解码像素。
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

export function imageExtension(bytes) {
  if (bytes.length < 12) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpg';
  if (bytes.readUInt32BE(0) === 0x89504e47 && bytes.readUInt32BE(4) === 0x0d0a1a0a) return 'png';
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return null;
}

export function validImageDataUrl(value) {
  if (typeof value !== 'string') return false;
  const prefix = /^data:image\/(jpeg|jpg|png|webp);base64,/i.exec(value);
  if (!prefix) return false;
  const payload = value.slice(prefix[0].length);
  if (!payload || payload.length % 4 || payload.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4) return false;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(payload) || Buffer.byteLength(payload, 'base64') > MAX_IMAGE_BYTES) return false;
  const declared = prefix[1].toLowerCase().replace('jpeg', 'jpg');
  return imageExtension(Buffer.from(payload.slice(0, 16), 'base64')) === declared;
}
