import { FACE_OVAL } from '/shared/faceShape.js';

// 长度、宽度按脸高和颧宽归一化。这里展示轮廓，无法消除照片里原有的头发。
function silhouette(rec) {
  const text = rec.id || rec.name;
  const cropped = /buzz|crew|寸头|圆寸/.test(text);
  const long = /long|medium|lob|shoulder|hime|ear-tuck|wolf|长发|锁骨|公主切/.test(text);
  const bob = /bob|curtain|波波/.test(text);
  const curly = /wave|flow|curly|perm|卷|烫/.test(text);
  const layered = /shag|wolf|layered|mullet|碎发|狼尾|层次/.test(text);
  const lifted = /volume|quiff|pompadour|高颅顶|蓬松/.test(text);
  const fringe = /bangs|fringe|hime|刘海|公主切/.test(text);
  return {
    length: long ? (/long|flow|长直/.test(text) ? 1.52 : 1.24) : bob ? .91 : cropped ? .29 : layered ? .58 : .46,
    width: cropped ? .56 : long || bob ? .74 : lifted ? .67 : .62,
    height: cropped ? .19 : lifted ? .46 : curly ? .4 : .34,
    part: /side|classic|slick|侧分|斜分/.test(text) ? -.18 : /pixie|fringe|crop|shag/.test(text) ? .12 : 0,
    fringe, bob, long, curly, cropped, layered,
  };
}

// 取掩膜覆盖的原图暗部估计发色，避开脸部、背景高光和掩膜本身的显示色。
function hairColor(source, mask) {
  const sample = document.createElement('canvas');
  sample.width = sample.height = 96;
  const context = sample.getContext('2d');
  context.drawImage(source, 0, 0, 96, 96);
  context.globalCompositeOperation = 'destination-in';
  context.drawImage(mask, 0, 0, 96, 96);
  const pixels = context.getImageData(0, 0, 96, 96).data;
  const colors = [];
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i + 3] < 128) continue;
    colors.push([pixels[i], pixels[i + 1], pixels[i + 2]]);
  }
  colors.sort((a, b) => a[1] - b[1]);
  const sampleColor = colors[Math.floor(colors.length * .23)] || [54, 38, 30];
  return sampleColor.map((c, i) => Math.max(20, Math.min(114, c)) * [1, .94, .89][i]);
}

function seededRandom(seed) {
  let value = seed;
  return () => {
    value = (1664525 * value + 1013904223) >>> 0;
    return value / 4294967296;
  };
}

export function composePreview(source, landmarks, rec, masks) {
  const { width, height } = source;
  const xs = FACE_OVAL.map((i) => landmarks[i].x * width);
  const ys = FACE_OVAL.map((i) => landmarks[i].y * height);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
  const top = Math.min(...ys);
  const faceWidth = Math.max(...xs) - Math.min(...xs);
  const faceHeight = Math.max(...ys) - top;
  const style = silhouette(rec);
  const base = hairColor(source, masks.hair);
  const shade = (factor) => 'rgb(' + base.map((v) => Math.round(v * factor)).join(',') + ')';
  const seed = Array.from(rec.id || rec.name).reduce((n, c) => (n * 31 + c.codePointAt(0)) >>> 0, 0);
  const random = seededRandom(seed);
  const layer = document.createElement('canvas');
  layer.width = width;
  layer.height = height;
  const ctx = layer.getContext('2d');
  ctx.setTransform(faceWidth, 0, 0, faceHeight, cx, top);
  ctx.lineCap = 'round';

  // 从分缝向左右发际线分束绘制。下半段沿脸侧垂落，保留颈部空间。
  function strand(side, depth, fine) {
    const jitter = (random() - .5) * (fine ? .036 : .012);
    const ridge = Math.sin(depth * 49) * (style.curly ? .039 : .013);
    const root = style.part + jitter * 1.6;
    const y = .005 - depth * style.height + ridge + jitter;
    const temple = side * (.435 + (style.width - .435) * depth + jitter);
    const taper = style.layered ? .32 * (1 - depth) : .05 * depth;
    const length = style.length - taper + (random() - .5) * (style.long ? .22 : .12) + ridge;
    const light = (.8 + .23 * Math.cos(depth * 44) + random() * .55) * (fine ? 1.15 : .78);
    const gradient = ctx.createLinearGradient(0, y, 0, length);
    for (const [at, factor] of [[0, .67], [.14, 1.43], [.34, .79], [.6, 1.06], [1, .62]]) {
      gradient.addColorStop(at, shade(factor * light));
    }
    ctx.strokeStyle = gradient;
    ctx.lineWidth = fine ? .002 + random() * .006 : .05;
    ctx.globalAlpha = fine ? .58 : .95;
    ctx.beginPath();
    ctx.moveTo(root, y + .04);
    const waveHeight = style.curly ? .06 * Math.sin(depth * 36) : 0;
    ctx.bezierCurveTo(root + side * .12, y - .076, temple + waveHeight, y + .028, temple, .26 + ridge);
    if (style.long || style.bob) {
      const wave = style.curly ? .12 : .025;
      const end = temple + side * (style.bob ? -.13 : .065 + .12 * depth + ridge * 2);
      ctx.bezierCurveTo(temple + side * wave, .5, temple - side * wave, .56, temple + side * .025, .72);
      ctx.bezierCurveTo(temple + side * wave, .84, end + side * wave, length - .11, end, length);
    } else {
      ctx.quadraticCurveTo(temple, length - .04, side * (.46 + depth * .08), length);
    }
    ctx.stroke();
  }

  for (const side of [-1, 1]) {
    for (let i = 0; i <= 64; i++) strand(side, i / 64, false);
    for (let i = 0; i < 420; i++) strand(side, random(), true);
  }
  ctx.save();
  ctx.globalAlpha = 1;
  ctx.resetTransform();
  ctx.globalCompositeOperation = 'destination-out';
  ctx.drawImage(masks.face, 0, 0, width, height);
  ctx.restore();

  if (style.fringe || (style.part && !style.cropped && !style.long)) {
    for (let i = 0; i < 340; i++) {
      const t = random() * 2 - 1;
      const endX = t * .45;
      const endY = (style.fringe ? .22 : .055) + .08 * t * t + (random() - .5) * (style.layered ? .16 : .065);
      ctx.strokeStyle = shade(.6 + random() * .9);
      ctx.lineWidth = .003 + random() * .009;
      ctx.globalAlpha = .72;
      ctx.beginPath();
      ctx.moveTo(style.part + endX * .45, -.15);
      ctx.bezierCurveTo(style.part + endX * .65, -.05, endX + style.part * .55, endY * .8, endX, endY);
      ctx.stroke();
    }
  }
  const output = document.createElement('canvas');
  output.width = width;
  output.height = height;
  const out = output.getContext('2d');
  out.drawImage(source, 0, 0);
  out.globalAlpha = .94;
  out.drawImage(layer, 0, 0);
  return output.toDataURL('image/jpeg', .94);
}
