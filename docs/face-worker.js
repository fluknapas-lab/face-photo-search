/* Web Worker สำหรับทำดัชนีใบหน้าพร้อมกันหลายแกน (หน้าแอดมิน) */
importScripts('https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/ort.wasm.min.js', 'face-core.js');

const MAX_SIDE = 1600;

self.onmessage = async function (e) {
  const job = e.data;
  try {
    if (job.warmup) { await FaceCore.load(); self.postMessage({ id: job.id, ok: true }); return; }
    let src = job.blob;
    if (!src && job.url) src = await (await fetch(job.url)).blob();
    let img = await createImageBitmap(src);
    const m = Math.max(img.width, img.height);
    if (m > MAX_SIDE) {
      const small = await createImageBitmap(img, {
        resizeWidth: Math.round(img.width * MAX_SIDE / m),
        resizeHeight: Math.round(img.height * MAX_SIDE / m),
        resizeQuality: 'high'
      });
      img.close();
      img = small;
    }
    const fs = await FaceCore.detect(img, job.opts || {});
    img.close();
    self.postMessage({ id: job.id, faces: fs.map(function (f) { return { c: FaceCore.compact(f.d), px: Math.round(f.px) }; }) });
  } catch (err) {
    self.postMessage({ id: job.id, error: String((err && err.message) || err) });
  }
};
