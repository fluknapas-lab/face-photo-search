/******************************************************
 * เว็บค้นหารูปนักเรียนด้วยใบหน้า — ฝั่ง Google Apps Script
 * ----------------------------------------------------
 * ไม่ต้องแก้โค้ด ให้ตั้งค่าที่ Project Settings → Script Properties:
 *   ROOT_FOLDER_ID   ID โฟลเดอร์หลักใน Drive (โฟลเดอร์ย่อยข้างใน = แต่ละงาน)
 *   ADMIN_KEY        รหัสเข้าหน้าแอดมิน
 *   SITE_TITLE       (ไม่บังคับ) ชื่อเว็บ
 *   PUBLIC_SITE_URL  (ไม่บังคับ) ลิงก์หน้าเว็บผู้ปกครองบน GitHub Pages
 ******************************************************/

/* ---- ไม่ต้องแก้ส่วนล่างนี้ ---- */
const THUMB_SIZE = 1600;  // ขนาดรูปที่ใช้หาใบหน้าตอนสร้างดัชนี (px ด้านยาว)

function cfg_(name, fallback) {
  const v = PropertiesService.getScriptProperties().getProperty(name);
  return v ? v.trim() : (fallback || '');
}
function rootId_() {
  const id = cfg_('ROOT_FOLDER_ID');
  if (!id) throw new Error('ยังไม่ได้ตั้ง ROOT_FOLDER_ID ใน Script Properties');
  return id;
}
function siteTitle_() { return cfg_('SITE_TITLE', 'ค้นหารูปลูกด้วยใบหน้า'); }

/**
 * ?action=events          → JSON รายชื่องาน (หน้าเว็บผู้ปกครองเรียก)
 * ?action=index&id=...    → JSON ดัชนีใบหน้าของงาน
 * ไม่มี action            → หน้าแอดมิน
 */
function doGet(e) {
  const p = (e && e.parameter) || {};
  if (p.action) {
    let body;
    try {
      if (p.action === 'events') body = JSON.stringify(listEvents());
      else if (p.action === 'index') body = getIndex(p.id);
      else throw new Error('unknown action');
    } catch (err) {
      body = JSON.stringify({ error: String(err && err.message || err) });
    }
    return ContentService.createTextOutput(body).setMimeType(ContentService.MimeType.JSON);
  }
  const t = HtmlService.createTemplateFromFile('Admin');
  t.siteTitle = siteTitle_();
  return t.evaluate()
    .setTitle(siteTitle_() + ' (แอดมิน)')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

function include(name) {
  return HtmlService.createHtmlOutputFromFile(name).getContent();
}

/* ================= ส่วนที่ผู้ปกครองเรียกใช้ ================= */

/** รายชื่องานที่สร้างดัชนีแล้ว (ใหม่สุดก่อน) */
function listEvents() {
  const events = allEvents_().filter(function (ev) { return !!indexFile_(ev.id, false); });
  return { title: siteTitle_(), events: events.map(function (ev) { return { id: ev.id, name: ev.name }; }) };
}

/** ดัชนีใบหน้าของงาน (ส่งกลับเป็นข้อความ JSON) */
function getIndex(eventId) {
  eventFolder_(eventId); // ตรวจว่าเป็นงานที่อยู่ในโฟลเดอร์หลักจริง
  const f = indexFile_(eventId, false);
  return f ? f.getBlob().getDataAsString() : JSON.stringify(emptyIndex_());
}

/* ================= ส่วนแอดมิน ================= */

function adminListEvents(key) {
  checkKey_(key);
  const out = allEvents_().map(function (ev) {
    const folder = eventFolder_(ev.id);
    const images = listImages_(folder);
    const idx = readIndex_(ev.id);
    const ids = {};
    images.forEach(function (im) { ids[im.id] = true; });
    let done = 0, faces = 0;
    Object.keys(idx.files).forEach(function (id) {
      if (ids[id]) { done++; faces += idx.files[id].f.length; }
    });
    let shared = true;
    try {
      const a = folder.getSharingAccess();
      shared = (a === DriveApp.Access.ANYONE_WITH_LINK || a === DriveApp.Access.ANYONE);
    } catch (e) {}
    return { id: ev.id, name: ev.name, total: images.length, done: done, pending: images.length - done, faces: faces, shared: shared };
  });
  return { events: out, url: cfg_('PUBLIC_SITE_URL'), api: ScriptApp.getService().getUrl() };
}

/** รายการรูปที่ยังไม่ได้ทำดัชนี + ลบรายการของรูปที่ถูกลบออกจากโฟลเดอร์แล้ว */
function adminPending(key, eventId) {
  checkKey_(key);
  const images = listImages_(eventFolder_(eventId));
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const idx = readIndex_(eventId);
    const ids = {};
    images.forEach(function (im) { ids[im.id] = true; });
    let changed = false;
    Object.keys(idx.files).forEach(function (id) {
      if (!ids[id]) { delete idx.files[id]; changed = true; }
    });
    if (changed) writeIndex_(eventId, idx);
    return images.filter(function (im) { return !idx.files[im.id]; });
  } finally {
    lock.releaseLock();
  }
}

/** ดึงรูป (ย่อขนาด) มาเป็น data URL เพื่อให้เบราว์เซอร์หาใบหน้า */
function adminGetImage(key, fileId) {
  checkKey_(key);
  const token = ScriptApp.getOAuthToken();
  const headers = { Authorization: 'Bearer ' + token };
  try {
    const meta = UrlFetchApp.fetch(
      'https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(fileId) + '?fields=thumbnailLink&supportsAllDrives=true',
      { headers: headers, muteHttpExceptions: true });
    if (meta.getResponseCode() === 200) {
      const link = JSON.parse(meta.getContentText()).thumbnailLink;
      if (link) {
        const url = link.replace(/=s\d+[^=\/]*$/, '') + '=s' + THUMB_SIZE;
        const r = UrlFetchApp.fetch(url, { headers: headers, muteHttpExceptions: true });
        if (r.getResponseCode() === 200) {
          const bytes = r.getContent();
          if (bytes.length > 15000) {
            const type = (r.getHeaders()['Content-Type'] || 'image/jpeg').split(';')[0];
            return 'data:' + type + ';base64,' + Utilities.base64Encode(bytes);
          }
        }
      }
    }
  } catch (e) { /* ถ้าดึงรูปย่อไม่ได้ ใช้ไฟล์จริงแทน */ }
  const blob = DriveApp.getFileById(fileId).getBlob();
  return 'data:' + blob.getContentType() + ';base64,' + Utilities.base64Encode(blob.getBytes());
}

/** บันทึกผลใบหน้าเป็นชุด: entries = { fileId: { n: ชื่อไฟล์, f: [[128 ตัวเลข], ...] } } */
function adminSaveBatch(key, eventId, entries) {
  checkKey_(key);
  eventFolder_(eventId);
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const idx = readIndex_(eventId);
    Object.keys(entries).forEach(function (id) { idx.files[id] = entries[id]; });
    idx.updated = new Date().toISOString();
    writeIndex_(eventId, idx);
    return Object.keys(idx.files).length;
  } finally {
    lock.releaseLock();
  }
}

/** ล้างดัชนีของงาน เพื่อทำใหม่ทั้งหมด */
function adminResetEvent(key, eventId) {
  checkKey_(key);
  const f = indexFile_(eventId, false);
  if (f) f.setTrashed(true);
  return true;
}

/* ================= ฟังก์ชันภายใน ================= */

function checkKey_(key) {
  const k = cfg_('ADMIN_KEY');
  if (!k) throw new Error('ยังไม่ได้ตั้ง ADMIN_KEY ใน Script Properties');
  if (!key || key !== k) throw new Error('รหัสแอดมินไม่ถูกต้อง');
}

function root_() {
  return DriveApp.getFolderById(rootId_());
}

/** งาน = โฟลเดอร์ย่อยในโฟลเดอร์หลัก (+ โฟลเดอร์หลักเอง ถ้ามีรูปอยู่ตรงนั้น) */
function allEvents_() {
  const root = root_();
  const out = [];
  const it = root.getFolders();
  while (it.hasNext()) {
    const f = it.next();
    out.push({ id: f.getId(), name: f.getName(), created: f.getDateCreated().getTime() });
  }
  out.sort(function (a, b) { return b.created - a.created; });
  if (root.searchFiles("mimeType contains 'image/' and trashed = false").hasNext()) {
    out.push({ id: root.getId(), name: root.getName(), created: 0 });
  }
  return out;
}

function eventFolder_(id) {
  const root = rootId_();
  if (!id) throw new Error('ไม่พบงานนี้');
  if (id === root) return root_();
  const f = DriveApp.getFolderById(id);
  const parents = f.getParents();
  while (parents.hasNext()) {
    if (parents.next().getId() === root) return f;
  }
  throw new Error('ไม่พบงานนี้');
}

function listImages_(folder) {
  const out = [];
  const it = folder.searchFiles("mimeType contains 'image/' and trashed = false");
  while (it.hasNext()) {
    const f = it.next();
    if (/^image\/(jpeg|png|webp)$/.test(f.getMimeType())) out.push({ id: f.getId(), name: f.getName() });
  }
  out.sort(function (a, b) { return a.name.localeCompare(b.name); });
  return out;
}

/** ดัชนีเก็บแยกไว้ในโฟลเดอร์ส่วนตัว (ไม่อยู่ในโฟลเดอร์ที่แชร์ให้ผู้ปกครอง) */
function indexFolder_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('INDEX_FOLDER_ID');
  if (id) {
    try {
      const f = DriveApp.getFolderById(id);
      if (!f.isTrashed()) return f;
    } catch (e) {}
  }
  const folder = DriveApp.createFolder('ดัชนีใบหน้า (ห้ามแชร์)');
  props.setProperty('INDEX_FOLDER_ID', folder.getId());
  return folder;
}

function indexFile_(eventId, create) {
  const name = 'face_index_' + eventId + '.json';
  const folder = indexFolder_();
  const it = folder.getFilesByName(name);
  while (it.hasNext()) {
    const f = it.next();
    if (!f.isTrashed()) return f;
  }
  return create ? folder.createFile(name, JSON.stringify(emptyIndex_()), 'application/json') : null;
}

function emptyIndex_() {
  return { v: 1, model: 'face-api-1.7-ssd', files: {} };
}

function readIndex_(eventId) {
  const f = indexFile_(eventId, false);
  if (!f) return emptyIndex_();
  try {
    const obj = JSON.parse(f.getBlob().getDataAsString());
    if (!obj.files) obj.files = {};
    return obj;
  } catch (e) {
    return emptyIndex_();
  }
}

function writeIndex_(eventId, idx) {
  indexFile_(eventId, true).setContent(JSON.stringify(idx));
}
