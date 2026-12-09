/* ใช้ร่วมกับ apps-script/FaceCore.html — แก้ที่หนึ่งให้แก้อีกที่ด้วย */
/* โค้ดหาใบหน้าที่ใช้ร่วมกันทั้งหน้าผู้ปกครองและหน้าแอดมิน */
const FaceCore = (function () {
  const MODEL_URL = 'https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7/model/';
  let ready = null;

  function load() {
    if (!ready) {
      ready = (async function () {
        try { await faceapi.tf.setBackend('webgl'); } catch (e) {}
        await faceapi.tf.ready();
        await Promise.all([
          faceapi.nets.ssdMobilenetv1.loadFromUri(MODEL_URL),
          faceapi.nets.faceLandmark68Net.loadFromUri(MODEL_URL),
          faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_URL)
        ]);
      })();
      ready.catch(function () { ready = null; });
    }
    return ready;
  }

  /** หาใบหน้าทั้งหมดในรูป คืนค่า [{box (สัดส่วน 0-1), px, score, d: [128]}] */
  async function detect(input, opts) {
    opts = opts || {};
    await load();
    const options = new faceapi.SsdMobilenetv1Options({
      minConfidence: opts.minConfidence != null ? opts.minConfidence : 0.45,
      maxResults: opts.maxResults || 60
    });
    const res = await faceapi.detectAllFaces(input, options).withFaceLandmarks().withFaceDescriptors();
    const W = input.naturalWidth || input.width;
    const H = input.naturalHeight || input.height;
    const minPx = opts.minFacePx || 36;
    return res
      .filter(function (r) { return Math.min(r.detection.box.width, r.detection.box.height) >= minPx; })
      .map(function (r) {
        const b = r.detection.box;
        return {
          box: { x: b.x / W, y: b.y / H, w: b.width / W, h: b.height / H },
          px: b.width,
          score: r.detection.score,
          d: Array.from(r.descriptor)
        };
      });
  }

  function loadImage(src) {
    return new Promise(function (resolve, reject) {
      const img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { reject(new Error('เปิดรูปไม่ได้')); };
      img.src = src;
    });
  }

  /** แปลงไฟล์จากมือถือเป็น canvas ย่อขนาด (เร็วขึ้น และหมุนรูปตาม EXIF ให้แล้ว) */
  async function fileToCanvas(file, maxSide) {
    const url = URL.createObjectURL(file);
    try {
      const img = await loadImage(url);
      const s = Math.min(1, (maxSide || 1280) / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * s);
      c.height = Math.round(img.naturalHeight * s);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      return c;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  function compact(d) {
    return d.map(function (v) { return Math.round(v * 1000) / 1000; });
  }

  function distance(a, b) {
    let s = 0;
    for (let i = 0; i < 128; i++) { const t = a[i] - b[i]; s += t * t; }
    return Math.sqrt(s);
  }

  return { load: load, detect: detect, loadImage: loadImage, fileToCanvas: fileToCanvas, compact: compact, distance: distance };
})();


function esc(s) {
  return String(s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

function errMsg(e) {
  return (e && e.message) ? e.message : String(e);
}
