/******************************************************
 * เว็บค้นหารูปนักเรียนด้วยใบหน้า — ฝั่ง Google Apps Script
 * ----------------------------------------------------
 * มีไฟล์นี้ไฟล์เดียว ไม่ต้องแก้โค้ด
 * ตั้งค่าทุกอย่างจากหน้า "สำหรับแอดมิน" บนเว็บ GitHub Pages
 *  - เข้าครั้งแรกจะให้ตั้งรหัสแอดมิน
 *  - เพิ่มกิจกรรมด้วยชื่อ + ลิงก์โฟลเดอร์ Google Drive
 *
 * (ไม่บังคับ) Script Properties ที่รองรับ:
 *   SITE_TITLE       ชื่อเว็บ
 *   PUBLIC_SITE_URL  ลิงก์หน้าเว็บผู้ปกครองบน GitHub Pages
 ******************************************************/

const THUMB_SIZE = 1600;  // ขนาดรูปที่ใช้หาใบหน้าตอนสร้างดัชนี (px ด้านยาว)

function props_() { return PropertiesService.getScriptProperties(); }
function cfg_(name, fallback) {
  const v = props_().getProperty(name);
  return v ? v.trim() : (fallback || '');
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
  const site = cfg_('PUBLIC_SITE_URL', 'https://fluknapas-lab.github.io/face-photo-search/');
  return HtmlService.createHtmlOutput(
    '<p style="font-family:sans-serif">ระบบทำงานอยู่ — หน้าแอดมินอยู่ที่ <a target="_blank" href="' + site + 'admin.html">' + site + 'admin.html</a></p>')
    .setTitle(siteTitle_());
}

/** API สำหรับหน้าแอดมินบน GitHub Pages (POST ข้อความ JSON) */
function doPost(e) {
  let out;
  try {
    const b = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const k = b.key;
    let data;
    switch (b.action) {
      case 'status':       data = adminStatus(); break;
      case 'setup':        data = adminSetup(b.newKey); break;
      case 'list':         data = adminListEvents(k); break;
      case 'addFolder':    data = adminAddFolder(k, b.link, b.name); break;
      case 'removeFolder': data = adminRemoveFolder(k, b.id); break;
      case 'share':        data = adminShareFolder(k, b.id); break;
      case 'pending':      data = adminPending(k, b.id); break;
      case 'image':        data = adminGetImage(k, b.fileId); break;
      case 'save':         data = adminSaveBatch(k, b.id, b.entries); break;
      case 'reset':        data = adminResetEvent(k, b.id); break;
      default: throw new Error('unknown action');
    }
    out = { data: data };
  } catch (err) {
    out = { error: String(err && err.message || err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

/* ================= ส่วนที่ผู้ปกครองเรียกใช้ ================= */

function listEvents() {
  const events = allEvents_().filter(function (ev) { return !!indexFile_(ev.id, false); });
  return { title: siteTitle_(), events: events.map(function (ev) { return { id: ev.id, name: ev.name }; }) };
}

function getIndex(eventId) {
  eventFolder_(eventId);
  const f = indexFile_(eventId, false);
  return f ? f.getBlob().getDataAsString() : JSON.stringify(emptyIndex_());
}

/* ================= ส่วนแอดมิน ================= */

/** หน้าแอดมินถามว่าต้องตั้งรหัสครั้งแรกหรือยัง */
function adminStatus() {
  return { needSetup: !cfg_('ADMIN_KEY') };
}

/** ตั้งรหัสแอดมินครั้งแรก (ทำได้เฉพาะตอนที่ยังไม่มีรหัส) */
function adminSetup(newKey) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    if (cfg_('ADMIN_KEY')) throw new Error('ตั้งรหัสแอดมินไปแล้ว');
    newKey = String(newKey || '').trim();
    if (newKey.length < 6) throw new Error('รหัสต้องยาวอย่างน้อย 6 ตัวอักษร');
    props_().setProperty('ADMIN_KEY', newKey);
    return true;
  } finally {
    lock.releaseLock();
  }
}

function adminListEvents(key) {
  checkKey_(key);
  const out = allEvents_().map(function (ev) {
    const folder = DriveApp.getFolderById(ev.id);
    const images = listImages_(folder);
    const idx = readIndex_(ev.id);
    const ids = {};
    images.forEach(function (im) { ids[im.id] = true; });
    let done = 0, faces = 0;
    Object.keys(idx.files).forEach(function (id) {
      if (ids[id]) { done++; faces += idx.files[id].f.length; }
    });
    return { id: ev.id, name: ev.name, total: images.length, done: done, pending: images.length - done, faces: faces, shared: isShared_(folder), removable: ev.source === ev.id };
  });
  const sources = sources_().map(function (s) {
    let name = '(เปิดโฟลเดอร์ไม่ได้)';
    try { name = DriveApp.getFolderById(s.id).getName(); } catch (e) {}
    return { id: s.id, type: s.type, name: s.name || name };
  });
  return { events: out, sources: sources, url: cfg_('PUBLIC_SITE_URL'), api: ScriptApp.getService().getUrl() };
}

/**
 * เพิ่มโฟลเดอร์จากลิงก์ Google Drive
 *  - ถ้าในโฟลเดอร์มีรูป → นับเป็น 1 งาน
 *  - ถ้าไม่มีรูปแต่มีโฟลเดอร์ย่อย → เป็นโฟลเดอร์หลัก (โฟลเดอร์ย่อยแต่ละอัน = 1 งาน ระบบเจองานใหม่เอง)
 */
function adminAddFolder(key, link, name) {
  checkKey_(key);
  const id = parseFolderId_(link);
  if (!id) throw new Error('ลิงก์ไม่ถูกต้อง ให้คัดลอกลิงก์โฟลเดอร์จาก Google Drive');
  let folder;
  try { folder = DriveApp.getFolderById(id); }
  catch (e) { throw new Error('เปิดโฟลเดอร์นี้ไม่ได้ ตรวจว่าเป็นโฟลเดอร์ใน Drive ของบัญชีนี้ หรือแชร์ให้บัญชีนี้แล้ว'); }
  const hasImages = folder.searchFiles("mimeType contains 'image/' and trashed = false").hasNext();
  const hasSub = folder.getFolders().hasNext();
  if (!hasImages && !hasSub) throw new Error('โฟลเดอร์ "' + folder.getName() + '" ยังไม่มีรูป');
  const type = hasImages ? 'event' : 'root';
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const list = sources_().filter(function (s) { return s.id !== id; });
    const entry = { id: id, type: type };
    name = String(name || '').trim().slice(0, 100);
    if (name) entry.name = name;
    list.push(entry);
    props_().setProperty('FOLDERS', JSON.stringify(list));
  } finally {
    lock.releaseLock();
  }
  return { id: id, name: name || folder.getName(), type: type, shared: isShared_(folder) };
}

function adminRemoveFolder(key, id) {
  checkKey_(key);
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    if (id === cfg_('ROOT_FOLDER_ID')) props_().deleteProperty('ROOT_FOLDER_ID');
    const list = sources_(true).filter(function (s) { return s.id !== id; });
    props_().setProperty('FOLDERS', JSON.stringify(list));
  } finally {
    lock.releaseLock();
  }
  return true;
}

/** เปิดแชร์โฟลเดอร์งานแบบ "ทุกคนที่มีลิงก์ดูได้" เพื่อให้ผู้ปกครองเห็นรูป */
function adminShareFolder(key, eventId) {
  checkKey_(key);
  const folder = eventFolder_(eventId);
  try {
    folder.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  } catch (e) {
    throw new Error('เปิดแชร์ไม่ได้ (บัญชีองค์กรอาจไม่อนุญาตให้แชร์ออกนอกโรงเรียน): ' + e.message);
  }
  return isShared_(folder);
}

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
  } catch (e) { /* ใช้ไฟล์จริงแทน */ }
  const blob = DriveApp.getFileById(fileId).getBlob();
  return 'data:' + blob.getContentType() + ';base64,' + Utilities.base64Encode(blob.getBytes());
}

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

function adminResetEvent(key, eventId) {
  checkKey_(key);
  const f = indexFile_(eventId, false);
  if (f) f.setTrashed(true);
  return true;
}

/* ================= ฟังก์ชันภายใน ================= */

function checkKey_(key) {
  const k = cfg_('ADMIN_KEY');
  if (!k) throw new Error('ยังไม่ได้ตั้งรหัสแอดมิน');
  if (!key || key !== k) { Utilities.sleep(1000); throw new Error('รหัสแอดมินไม่ถูกต้อง'); }
}

function parseFolderId_(link) {
  link = String(link || '').trim();
  let m = link.match(/\/folders\/([A-Za-z0-9_-]{10,})/) || link.match(/[?&]id=([A-Za-z0-9_-]{10,})/);
  if (m) return m[1];
  if (/^[A-Za-z0-9_-]{10,}$/.test(link)) return link;
  return '';
}

/** รายการโฟลเดอร์ที่แอดมินเพิ่มไว้ [{id, type: 'event'|'root'}] */
function sources_(withoutLegacy) {
  let list = [];
  try { list = JSON.parse(cfg_('FOLDERS', '[]')) || []; } catch (e) { list = []; }
  const legacy = cfg_('ROOT_FOLDER_ID');
  if (!withoutLegacy && legacy && !list.some(function (s) { return s.id === legacy; })) {
    list.push({ id: legacy, type: 'root' });
  }
  return list;
}

function allEvents_() {
  const out = [];
  const seen = {};
  function add(f, source, customName) {
    const id = f.getId();
    if (seen[id]) return;
    seen[id] = true;
    out.push({ id: id, name: customName || f.getName(), created: f.getDateCreated().getTime(), source: source });
  }
  sources_().forEach(function (s) {
    let folder;
    try { folder = DriveApp.getFolderById(s.id); if (folder.isTrashed()) return; } catch (e) { return; }
    if (s.type === 'event') { add(folder, s.id, s.name); return; }
    const it = folder.getFolders();
    while (it.hasNext()) {
      const sub = it.next();
      if (!sub.isTrashed()) add(sub, s.id);
    }
    if (folder.searchFiles("mimeType contains 'image/' and trashed = false").hasNext()) add(folder, s.id, s.name);
  });
  out.sort(function (a, b) { return b.created - a.created; });
  return out;
}

function eventFolder_(id) {
  if (!id) throw new Error('ไม่พบงานนี้');
  const ok = allEvents_().some(function (ev) { return ev.id === id; });
  if (!ok) throw new Error('ไม่พบงานนี้');
  return DriveApp.getFolderById(id);
}

function isShared_(folder) {
  try {
    const a = folder.getSharingAccess();
    return a === DriveApp.Access.ANYONE_WITH_LINK || a === DriveApp.Access.ANYONE;
  } catch (e) {
    return true;
  }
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
  const id = cfg_('INDEX_FOLDER_ID');
  if (id) {
    try {
      const f = DriveApp.getFolderById(id);
      if (!f.isTrashed()) return f;
    } catch (e) {}
  }
  const folder = DriveApp.createFolder('ดัชนีใบหน้า (ห้ามแชร์)');
  props_().setProperty('INDEX_FOLDER_ID', folder.getId());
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
