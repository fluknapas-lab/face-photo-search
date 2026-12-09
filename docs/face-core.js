/*
 * โค้ดหาใบหน้า ใช้ร่วมกันทั้งหน้าค้นหาและหน้าแอดมิน
 * - หาใบหน้า: SCRFD (det_500m)            ┐ จาก InsightFace (buffalo_sc)
 * - จดจำใบหน้า: ArcFace MobileFaceNet (w600k_mbf) ┘ ใช้ได้ฟรีเฉพาะงานที่ไม่ใช่เชิงพาณิชย์
 * รันในเบราว์เซอร์ด้วย onnxruntime-web (ต้องโหลด ort.wasm.min.js ก่อนไฟล์นี้)
 */
const FaceCore = (function () {
  const ORT_VER = '1.31.1';
  const HAS_DOC = typeof document !== 'undefined';
  const BASE = new URL('.', (HAS_DOC && document.currentScript && document.currentScript.src) || self.location.href).href;
  const DET_URL = BASE + 'models/det_500m.onnx';
  const REC_URL = BASE + 'models/w600k_mbf.onnx';
  const MODEL = 2; // รุ่นของดัชนี (ดัชนีเก่าจาก face-api = ไม่มีค่า m)
  const DST = [[38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366], [41.5493, 92.3655], [70.7299, 92.2041]];

  let ready = null, det = null, rec = null;

  /** ใช้ได้ทั้งในหน้าเว็บและใน Web Worker */
  function makeCanvas(w, h) {
    if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    return c;
  }

  function load() {
    if (!ready) {
      ready = (async function () {
        ort.env.wasm.wasmPaths = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@' + ORT_VER + '/dist/';
        ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
        const opt = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' };
        det = await ort.InferenceSession.create(DET_URL, opt);
        rec = await ort.InferenceSession.create(REC_URL, opt);
      })();
      ready.catch(function () { ready = null; });
    }
    return ready;
  }

  function dims(input) {
    return { w: input.naturalWidth || input.videoWidth || input.width, h: input.naturalHeight || input.videoHeight || input.height };
  }

  function iou(a, b) {
    const x1 = Math.max(a[0], b[0]), y1 = Math.max(a[1], b[1]), x2 = Math.min(a[2], b[2]), y2 = Math.min(a[3], b[3]);
    const i = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
    return i / ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - i);
  }

  /** หาตำแหน่งใบหน้า + จุดสำคัญ 5 จุด (พิกัดของรูปต้นฉบับ) */
  async function locate(input, size, thr) {
    const d = dims(input);
    const s = size / Math.max(d.w, d.h);
    const nw = Math.round(d.w * s), nh = Math.round(d.h * s);
    const W = Math.ceil(nw / 32) * 32, H = Math.ceil(nh / 32) * 32;
    const c = makeCanvas(W, H);
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(input, 0, 0, nw, nh);
    const px = ctx.getImageData(0, 0, W, H).data;
    const n = W * H, data = new Float32Array(3 * n);
    for (let i = 0, j = 0; i < n; i++, j += 4) {
      data[i] = (px[j] - 127.5) / 128;
      data[i + n] = (px[j + 1] - 127.5) / 128;
      data[i + 2 * n] = (px[j + 2] - 127.5) / 128;
    }
    const feeds = {};
    feeds[det.inputNames[0]] = new ort.Tensor('float32', data, [1, 3, H, W]);
    const out = await det.run(feeds);
    const names = det.outputNames;
    const found = [];
    [8, 16, 32].forEach(function (st, k) {
      const sc = out[names[k]].data, bb = out[names[k + 3]].data, kp = out[names[k + 6]].data;
      const gw = W / st;
      for (let j = 0; j < sc.length; j++) {
        if (sc[j] < thr) continue;
        const cell = j >> 1, cx = (cell % gw) * st, cy = Math.floor(cell / gw) * st;
        const box = [(cx - bb[j * 4] * st) / s, (cy - bb[j * 4 + 1] * st) / s, (cx + bb[j * 4 + 2] * st) / s, (cy + bb[j * 4 + 3] * st) / s];
        const pts = [];
        for (let t = 0; t < 5; t++) pts.push([(cx + kp[j * 10 + t * 2] * st) / s, (cy + kp[j * 10 + t * 2 + 1] * st) / s]);
        found.push({ score: sc[j], box: box, kps: pts });
      }
    });
    found.sort(function (a, b) { return b.score - a.score; });
    const keep = [];
    found.forEach(function (f) { if (keep.every(function (k) { return iou(f.box, k.box) < 0.4; })) keep.push(f); });
    return keep;
  }

  /** similarity transform จาก 5 จุดไปตำแหน่งมาตรฐาน 112x112 */
  function transform(src) {
    let mx = 0, my = 0, ux = 0, uy = 0;
    for (let i = 0; i < 5; i++) { mx += src[i][0]; my += src[i][1]; ux += DST[i][0]; uy += DST[i][1]; }
    mx /= 5; my /= 5; ux /= 5; uy /= 5;
    let den = 0, na = 0, nb = 0;
    for (let i = 0; i < 5; i++) {
      const x = src[i][0] - mx, y = src[i][1] - my, u = DST[i][0] - ux, v = DST[i][1] - uy;
      den += x * x + y * y; na += x * u + y * v; nb += x * v - y * u;
    }
    const a = na / den, b = nb / den;
    return { a: a, b: b, tx: ux - (a * mx - b * my), ty: uy - (b * mx + a * my) };
  }

  /** หาใบหน้าทั้งหมด คืนค่า [{box (สัดส่วน 0-1), px (ความกว้างหน้าเป็นพิกเซล), score, d: Float32Array(512) ที่ normalize แล้ว}] */
  async function detect(input, opts) {
    opts = opts || {};
    await load();
    const d = dims(input);
    let faces = await locate(input, opts.detSize || 640, opts.minConfidence != null ? opts.minConfidence : 0.5);
    const minPx = opts.minFacePx || 20;
    faces = faces.filter(function (f) { return f.box[2] - f.box[0] >= minPx; }).slice(0, opts.maxFaces || 40);
    if (!faces.length) return [];
    const S = 112, N = S * S;
    const data = new Float32Array(faces.length * 3 * N);
    const c = makeCanvas(S, S);
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingQuality = 'high';
    faces.forEach(function (f, i) {
      const m = transform(f.kps);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = '#000'; ctx.fillRect(0, 0, S, S);
      ctx.setTransform(m.a, m.b, -m.b, m.a, m.tx, m.ty);
      ctx.drawImage(input, 0, 0);
      const px = ctx.getImageData(0, 0, S, S).data;
      const o = i * 3 * N;
      for (let p = 0, j = 0; p < N; p++, j += 4) {
        data[o + p] = (px[j] - 127.5) / 127.5;
        data[o + p + N] = (px[j + 1] - 127.5) / 127.5;
        data[o + p + 2 * N] = (px[j + 2] - 127.5) / 127.5;
      }
    });
    const feeds = {};
    feeds[rec.inputNames[0]] = new ort.Tensor('float32', data, [faces.length, 3, S, S]);
    const emb = (await rec.run(feeds))[rec.outputNames[0]].data;
    return faces.map(function (f, i) {
      const v = normalize(emb.slice(i * 512, (i + 1) * 512));
      return {
        box: { x: f.box[0] / d.w, y: f.box[1] / d.h, w: (f.box[2] - f.box[0]) / d.w, h: (f.box[3] - f.box[1]) / d.h },
        px: f.box[2] - f.box[0],
        score: f.score,
        d: v
      };
    });
  }

  function normalize(v) {
    let s = 0;
    for (let i = 0; i < v.length; i++) s += v[i] * v[i];
    s = Math.sqrt(s) || 1;
    const out = new Float32Array(v.length);
    for (let i = 0; i < v.length; i++) out[i] = v[i] / s;
    return out;
  }

  /** เก็บเวกเตอร์เป็น int8 base64 (ประมาณ 700 ตัวอักษรต่อใบหน้า) */
  function compact(v) {
    let m = 0;
    for (let i = 0; i < v.length; i++) m = Math.max(m, Math.abs(v[i]));
    const q = new Int8Array(v.length);
    for (let i = 0; i < v.length; i++) q[i] = Math.round(v[i] / (m || 1) * 127);
    const b = new Uint8Array(q.buffer);
    let s = '';
    for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
    return btoa(s);
  }

  function expand(str) {
    const s = atob(str), q = new Int8Array(s.length);
    for (let i = 0; i < s.length; i++) q[i] = (s.charCodeAt(i) << 24) >> 24;
    return normalize(q);
  }

  /** ความคล้าย (cosine) 1 = เหมือนกัน, ~0.2 = คนละคน */
  function similarity(a, b) {
    let s = 0;
    for (let i = 0; i < a.length; i++) s += a[i] * b[i];
    return s;
  }

  function loadImage(src) {
    return new Promise(function (resolve, reject) {
      const img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { reject(new Error('เปิดรูปไม่ได้')); };
      img.src = src;
    });
  }

  /** แปลงไฟล์เป็น canvas ย่อขนาด (หมุนรูปตาม EXIF ให้แล้ว) */
  async function fileToCanvas(file, maxSide) {
    const url = URL.createObjectURL(file);
    try {
      const img = await loadImage(url);
      const s = Math.min(1, (maxSide || 1280) / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * s);
      c.height = Math.round(img.naturalHeight * s);
      const ctx = c.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, c.width, c.height);
      return c;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  return { MODEL: MODEL, load: load, detect: detect, compact: compact, expand: expand, similarity: similarity, loadImage: loadImage, fileToCanvas: fileToCanvas };
})();

function esc(s) {
  return String(s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

function errMsg(e) {
  return (e && e.message) ? e.message : String(e);
}
