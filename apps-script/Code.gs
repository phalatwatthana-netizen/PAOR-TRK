/**
 * PAOR-TRK — Google Apps Script backend (Phase 1)
 * ============================================================
 * Data-driven research instruments + versioning + REST-ish API
 *
 * โมเดลข้อมูล (แต่ละชีต = 1 ตาราง):
 *   Instruments    ทะเบียนเครื่องมือ (1 แถว/เครื่องมือ)
 *   Versions       ประวัติเวอร์ชันของแต่ละเครื่องมือ (draft/review/published)
 *   Items          ข้อคำถามรายข้อ ผูกกับ (instrument_id, version)
 *   ExpertReviews  คำตอบผู้ทรงคุณวุฒิ (IOC รายข้อ)
 *   Responses      คำตอบกลุ่มตัวอย่าง
 *
 * เรียกผ่าน:
 *   GET  ?action=...   (อ่านข้อมูล)
 *   POST {action:...}  (เขียน/แก้ไข)  — ส่ง body เป็น JSON (Content-Type อะไรก็ได้)
 * ============================================================
 */

var SHEETS = {
  INSTRUMENTS: 'Instruments',
  VERSIONS: 'Versions',
  ITEMS: 'Items',
  INTERPRETATIONS: 'Interpretations',
  REVIEWS: 'ExpertReviews',
  RESPONSES: 'Responses'
};

var HEADERS = {
  Instruments: ['instrument_id', 'name', 'type', 'category', 'scale', 'phase', 'status', 'current_version', 'updated_at'],
  Versions:    ['instrument_id', 'version', 'status', 'author', 'note', 'created_at'],
  Items:       ['instrument_id', 'version', 'section', 'item_no', 'text', 'domain', 'scale_type', 'options', 'required'],
  Interpretations: ['instrument_id', 'rule_no', 'scope', 'condition', 'result', 'note'],
  ExpertReviews: ['instrument_id', 'version', 'expert_id', 'item_no', 'ioc_score', 'comment', 'timestamp'],
  Responses:   ['instrument_id', 'version', 'respondent_id', 'group', 'phase', 'round', 'answers_json', 'mean_score', 'timestamp']
};

var IOC_PASS_THRESHOLD = 0.5; // เกณฑ์ IOC ผ่านรายข้อ (>= 0.5 ตาม Rovinelli & Hambleton)

// ============================================================
// ENTRY POINTS
// ============================================================

function doGet(e) {
  try {
    var p = (e && e.parameter) || {};
    var action = p.action || 'ping';

    switch (action) {
      case 'ping':        return _json({ status: 'ok', message: 'PAOR-TRK Web App is running', api: 'phase1' });
      case 'instruments': return _json({ status: 'ok', data: listInstruments() });
      case 'instrument':  return _json({ status: 'ok', data: getInstrument(p.id, p.version) });
      case 'reviews':     return _json({ status: 'ok', data: getReviews(p.id, p.version) });
      case 'responses':   return _json({ status: 'ok', data: getResponses(p.id, p.version) });
      case 'analysis':    return _json({ status: 'ok', data: getAnalysis(p.id, p.version) });
      default:            return _json({ status: 'error', message: 'Unknown action: ' + action });
    }
  } catch (err) {
    return _json({ status: 'error', message: String(err) });
  }
}

function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return _json({ status: 'error', message: 'No POST data. ต้องเรียกผ่าน HTTP POST จากหน้าเว็บ ไม่ใช่กด Run ใน editor' });
    }
    var body = JSON.parse(e.postData.contents);
    var action = body.action;

    switch (action) {
      case 'setup':           return _json({ status: 'ok', data: setup(body.seedDemo === true) });
      case 'seedFrontMatter': return _json({ status: 'ok', data: seedFrontMatter() });
      case 'saveInstrument':  return _json({ status: 'ok', data: saveInstrument(body) });
      case 'saveItems':       return _json({ status: 'ok', data: saveItems(body) });
      case 'sendToReview':    return _json({ status: 'ok', data: freezeVersion(body.id, 'review', body.author, body.note) });
      case 'publish':         return _json({ status: 'ok', data: freezeVersion(body.id, 'published', body.author, body.note) });
      case 'submitReview':    return _json({ status: 'ok', data: submitReview(body) });
      case 'submitResponse':  return _json({ status: 'ok', data: submitResponse(body) });
      default:                return _json({ status: 'error', message: 'Unknown action: ' + action });
    }
  } catch (err) {
    return _json({ status: 'error', message: String(err) });
  }
}

// ============================================================
// SETUP — สร้างชีตทั้งหมดพร้อมหัวตาราง (idempotent เรียกซ้ำได้)
// ============================================================

/**
 * กด Run ฟังก์ชันนี้ในตัว editor ได้เลย (ครั้งเดียว) เพื่อสร้างชีตทั้งหมด + ข้อมูลตัวอย่าง
 * ไม่ต้องมี HTTP request จึงไม่ error — ดูผลได้ที่ "บันทึกการดำเนินการ"
 */
function runSetup() {
  var result = setup(true);
  Logger.log(JSON.stringify(result));
  return result;
}

function setup(seedDemo) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var created = [];
  Object.keys(HEADERS).forEach(function (name) {
    var sheet = ss.getSheetByName(name);
    if (!sheet) {
      sheet = ss.insertSheet(name);
      created.push(name);
    }
    // ตั้งหัวตารางถ้าแถวแรกยังว่าง
    if (sheet.getLastRow() === 0) {
      sheet.appendRow(HEADERS[name]);
      sheet.setFrozenRows(1);
    }
  });

  var seeded = false;
  if (seedDemo && getSheet(SHEETS.INSTRUMENTS).getLastRow() <= 1) {
    seedAll(); // นิยามใน Seed.gs — เครื่องมือจริงครบ 10 ชุด
    seeded = true;
  }
  return { createdSheets: created, seeded: seeded };
}

// ============================================================
// READ
// ============================================================

function listInstruments() {
  return readTable(SHEETS.INSTRUMENTS);
}

function getInstrument(id, version) {
  if (!id) throw new Error('missing id');
  var instruments = readTable(SHEETS.INSTRUMENTS);
  var meta = instruments.filter(function (r) { return r.instrument_id === id; })[0];
  if (!meta) throw new Error('instrument not found: ' + id);

  var v = version || meta.current_version;
  var items = readTable(SHEETS.ITEMS).filter(function (r) {
    return r.instrument_id === id && String(r.version) === String(v);
  }).sort(function (a, b) { return Number(a.item_no) - Number(b.item_no); });

  var versions = readTable(SHEETS.VERSIONS).filter(function (r) { return r.instrument_id === id; });
  var interps = readTable(SHEETS.INTERPRETATIONS).filter(function (r) { return r.instrument_id === id; });

  return { meta: meta, version: v, items: items, versions: versions, interpretations: interps };
}

function getReviews(id, version) {
  var rows = readTable(SHEETS.REVIEWS).filter(function (r) {
    return r.instrument_id === id && (!version || String(r.version) === String(version));
  });
  return { reviews: rows, ioc: computeIOC(rows) };
}

function getResponses(id, version) {
  return readTable(SHEETS.RESPONSES).filter(function (r) {
    return r.instrument_id === id && (!version || String(r.version) === String(version));
  });
}

// ============================================================
// WRITE
// ============================================================

/** สร้าง/แก้ metadata ของเครื่องมือ (สถานะ draft) */
function saveInstrument(body) {
  var sheet = getSheet(SHEETS.INSTRUMENTS);
  var all = readTable(SHEETS.INSTRUMENTS);
  var id = body.instrument_id || _genId('INS');
  var now = new Date();

  var existingIdx = -1;
  for (var i = 0; i < all.length; i++) { if (all[i].instrument_id === id) { existingIdx = i; break; } }

  if (existingIdx === -1) {
    // ใหม่ → เริ่มที่ version 1 (draft)
    sheet.appendRow([id, body.name || '', body.type || '', body.category || 'rating', body.scale || 'Likert5', body.phase || '', 'draft', 1, now]);
    getSheet(SHEETS.VERSIONS).appendRow([id, 1, 'draft', body.author || '', body.note || 'สร้างเครื่องมือ', now]);
  } else {
    var rowNum = existingIdx + 2; // +1 header +1 index
    var cur = all[existingIdx];
    sheet.getRange(rowNum, 1, 1, HEADERS.Instruments.length).setValues([[
      id,
      body.name != null ? body.name : cur.name,
      body.type != null ? body.type : cur.type,
      body.category != null ? body.category : cur.category,
      body.scale != null ? body.scale : cur.scale,
      body.phase != null ? body.phase : cur.phase,
      cur.status,
      cur.current_version,
      now
    ]]);
  }
  return { instrument_id: id };
}

/**
 * บันทึกข้อคำถามของเวอร์ชัน draft ปัจจุบัน
 * body.items = [{item_no, text, construct, scale_type}, ...]
 * ถ้าเวอร์ชันปัจจุบันไม่ใช่ draft (เคย freeze แล้ว) จะสร้าง draft เวอร์ชันใหม่อัตโนมัติ
 */
function saveItems(body) {
  var id = body.instrument_id;
  if (!id) throw new Error('missing instrument_id');
  var meta = _instrumentMeta(id);
  var version = Number(meta.current_version);

  // ถ้าเวอร์ชันปัจจุบันถูก freeze แล้ว → เปิด draft ใหม่
  if (meta.status !== 'draft') {
    version = version + 1;
    getSheet(SHEETS.VERSIONS).appendRow([id, version, 'draft', body.author || '', body.note || 'แก้ไขสร้างเวอร์ชันใหม่', new Date()]);
    _updateInstrument(id, { status: 'draft', current_version: version });
  }

  // ลบ items เดิมของ (id, version) นี้ก่อน แล้วเขียนใหม่
  _deleteItems(id, version);
  var sheet = getSheet(SHEETS.ITEMS);
  (body.items || []).forEach(function (it, idx) {
    sheet.appendRow([
      id, version,
      it.section || '',
      it.item_no || (idx + 1),
      it.text || '',
      it.domain || it.construct || '',
      it.scale_type || meta.scale || 'likert5',
      it.options || '',
      it.required === false ? false : true
    ]);
  });
  _updateInstrument(id, { updated_at: new Date() });
  return { instrument_id: id, version: version, itemCount: (body.items || []).length };
}

/** freeze เวอร์ชัน draft ปัจจุบันเป็น review หรือ published (ล็อกไม่ให้แก้) */
function freezeVersion(id, newStatus, author, note) {
  if (!id) throw new Error('missing id');
  var meta = _instrumentMeta(id);
  _updateInstrument(id, { status: newStatus });
  // อัปเดตสถานะใน Versions row ของเวอร์ชันปัจจุบัน
  _updateVersionStatus(id, meta.current_version, newStatus, author, note);
  return { instrument_id: id, version: meta.current_version, status: newStatus };
}

/** บันทึกคำตอบผู้ทรง: body.reviews = [{item_no, ioc_score, comment}] */
function submitReview(body) {
  var sheet = getSheet(SHEETS.REVIEWS);
  var now = new Date();
  var id = body.instrument_id, version = body.version, expert = body.expert_id || _genId('EXP');
  (body.reviews || []).forEach(function (r) {
    sheet.appendRow([id, version, expert, r.item_no, r.ioc_score, r.comment || '', now]);
  });
  return { instrument_id: id, version: version, expert_id: expert, count: (body.reviews || []).length };
}

/** บันทึกคำตอบกลุ่มตัวอย่าง: body.answers = {item_no: value, ...} หรือ array */
function submitResponse(body) {
  var sheet = getSheet(SHEETS.RESPONSES);
  var now = new Date();
  var answers = body.answers || {};
  var vals = Array.isArray(answers) ? answers : Object.keys(answers).map(function (k) { return answers[k]; });
  var nums = vals.map(Number).filter(function (n) { return !isNaN(n); });
  var mean = body.meanScore != null ? body.meanScore : (nums.length ? _round(nums.reduce(function (a, b) { return a + b; }, 0) / nums.length, 3) : '');

  sheet.appendRow([
    body.instrument_id || '',
    body.version || '',
    body.respondent_id || _genId('R'),
    body.group || '',
    body.phase || '',
    body.round || '',
    JSON.stringify(answers),
    mean,
    now
  ]);
  return { status: 'success', mean_score: mean };
}

// ============================================================
// ANALYSIS
// ============================================================

function getAnalysis(id, version) {
  if (!id) throw new Error('missing id');
  var meta = _instrumentMeta(id);
  var v = version || meta.current_version;
  var category = meta.category || 'rating';

  // IOC ใช้ได้กับทุกชนิดเครื่องมือ (ความตรงเชิงเนื้อหาจากผู้ทรง)
  var reviews = readTable(SHEETS.REVIEWS).filter(function (r) { return r.instrument_id === id && String(r.version) === String(v); });
  var ioc = computeIOC(reviews);

  var responses = readTable(SHEETS.RESPONSES).filter(function (r) { return r.instrument_id === id && String(r.version) === String(v); });

  var out = { instrument_id: id, version: v, category: category, ioc: ioc, response_n: responses.length };

  if (category === 'rating') {
    // แบบสอบถามมาตรวัด → mean/SD + Cronbach + แปลผลตามเกณฑ์
    var matrix = responses.map(function (r) {
      var a; try { a = JSON.parse(r.answers_json); } catch (e) { a = {}; }
      var arr = Array.isArray(a) ? a : Object.keys(a).map(function (k) { return a[k]; });
      return arr.map(Number).filter(function (n) { return !isNaN(n); });
    }).filter(function (row) { return row.length > 0; });
    out.cronbach_alpha = matrix.length > 1 ? cronbachAlpha(matrix) : null;
    out.item_stats = itemStats(matrix);
    var allvals = matrix.reduce(function (acc, r) { return acc.concat(r); }, []);
    out.overall_mean = allvals.length ? _round(mean(allvals), 3) : null;
    out.interpretation = out.overall_mean != null ? _interpretBand(id, out.overall_mean) : null;
  } else if (category === 'screening') {
    // สรุปผลคัดกรองตามกฎ (นับจากฟิลด์ result ที่ผู้ตอบ/ระบบบันทึก)
    out.screening_summary = _countBy(responses, 'phase'); // ช่วงคัดกรอง
    out.note = 'ผลคัดกรองรายคนดูได้จาก responses (answers_json มีผล มี/ไม่มี/ไม่ทราบ ต่อข้อ)';
  } else {
    // record / registry / audit / qualitative → ยังไม่สรุปอัตโนมัติเต็มรูป
    out.note = 'เครื่องมือชนิด ' + category + ': เก็บคำตอบไว้ครบ ใช้ IOC ตรวจความตรงเนื้อหาได้ การสรุปเชิงลึกทำเพิ่มในเฟสถัดไป';
  }
  return out;
}

/** แปลผลค่าเฉลี่ยตามเกณฑ์ใน Interpretations (scope=band) */
function _interpretBand(id, value) {
  var bands = readTable(SHEETS.INTERPRETATIONS).filter(function (r) { return r.instrument_id === id && r.scope === 'band'; });
  for (var i = 0; i < bands.length; i++) {
    var m = String(bands[i].condition).match(/([\d.]+)\s*-\s*([\d.]+)/);
    if (m && value >= Number(m[1]) && value <= Number(m[2])) return bands[i].result;
  }
  return null;
}

function _countBy(rows, key) {
  var out = {};
  rows.forEach(function (r) { var k = r[key] || '(ว่าง)'; out[k] = (out[k] || 0) + 1; });
  return out;
}

/** IOC รายข้อ = ค่าเฉลี่ยคะแนน (+1/0/-1) ต่อข้อ, ผ่านถ้า >= threshold */
function computeIOC(reviews) {
  var byItem = {};
  reviews.forEach(function (r) {
    var k = String(r.item_no);
    if (!byItem[k]) byItem[k] = [];
    var s = Number(r.ioc_score);
    if (!isNaN(s)) byItem[k].push(s);
  });
  var items = Object.keys(byItem).map(function (k) {
    var arr = byItem[k];
    var avg = arr.reduce(function (a, b) { return a + b; }, 0) / arr.length;
    return { item_no: k, ioc: _round(avg, 3), n_experts: arr.length, pass: avg >= IOC_PASS_THRESHOLD };
  }).sort(function (a, b) { return Number(a.item_no) - Number(b.item_no); });

  var passCount = items.filter(function (i) { return i.pass; }).length;
  var overall = items.length ? _round(items.reduce(function (s, i) { return s + i.ioc; }, 0) / items.length, 3) : null;
  return { items: items, overall: overall, pass_count: passCount, total_items: items.length };
}

/** Cronbach's alpha จาก matrix [[ข้อ1,ข้อ2,...], ...] (แถว=ผู้ตอบ) */
function cronbachAlpha(matrix) {
  var k = matrix[0].length;
  if (k < 2) return null;
  var itemVars = 0;
  for (var j = 0; j < k; j++) {
    var col = matrix.map(function (row) { return row[j]; });
    itemVars += variance(col);
  }
  var totals = matrix.map(function (row) { return row.reduce(function (a, b) { return a + b; }, 0); });
  var totalVar = variance(totals);
  if (totalVar === 0) return null;
  return _round((k / (k - 1)) * (1 - itemVars / totalVar), 3);
}

function itemStats(matrix) {
  if (!matrix.length) return [];
  var k = matrix[0].length, out = [];
  for (var j = 0; j < k; j++) {
    var col = matrix.map(function (row) { return row[j]; }).filter(function (n) { return !isNaN(n); });
    out.push({ item_no: j + 1, n: col.length, mean: _round(mean(col), 3), sd: _round(Math.sqrt(variance(col)), 3) });
  }
  return out;
}

// ============================================================
// HELPERS
// ============================================================

function getSheet(name) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
    sheet.appendRow(HEADERS[name] || []);
    sheet.setFrozenRows(1);
  }
  return sheet;
}

/** อ่านชีตเป็น array ของ object โดยใช้แถวแรกเป็น key */
function readTable(name) {
  var sheet = getSheet(name);
  var values = sheet.getDataRange().getValues();
  if (values.length < 2) return [];
  var head = values[0];
  var out = [];
  for (var i = 1; i < values.length; i++) {
    var obj = {};
    for (var j = 0; j < head.length; j++) obj[head[j]] = values[i][j];
    out.push(obj);
  }
  return out;
}

function _instrumentMeta(id) {
  var meta = readTable(SHEETS.INSTRUMENTS).filter(function (r) { return r.instrument_id === id; })[0];
  if (!meta) throw new Error('instrument not found: ' + id);
  return meta;
}

function _updateInstrument(id, patch) {
  var sheet = getSheet(SHEETS.INSTRUMENTS);
  var values = sheet.getDataRange().getValues();
  var head = values[0];
  for (var i = 1; i < values.length; i++) {
    if (values[i][head.indexOf('instrument_id')] === id) {
      Object.keys(patch).forEach(function (key) {
        var c = head.indexOf(key);
        if (c >= 0) sheet.getRange(i + 1, c + 1).setValue(patch[key]);
      });
      return;
    }
  }
}

function _updateVersionStatus(id, version, status, author, note) {
  var sheet = getSheet(SHEETS.VERSIONS);
  var values = sheet.getDataRange().getValues();
  var head = values[0];
  var iId = head.indexOf('instrument_id'), iV = head.indexOf('version'),
      iS = head.indexOf('status'), iA = head.indexOf('author'), iN = head.indexOf('note');
  for (var i = 1; i < values.length; i++) {
    if (values[i][iId] === id && String(values[i][iV]) === String(version)) {
      sheet.getRange(i + 1, iS + 1).setValue(status);
      if (author) sheet.getRange(i + 1, iA + 1).setValue(author);
      if (note) sheet.getRange(i + 1, iN + 1).setValue(note);
      return;
    }
  }
  // ไม่พบ → เพิ่มใหม่
  sheet.appendRow([id, version, status, author || '', note || '', new Date()]);
}

function _deleteItems(id, version) {
  var sheet = getSheet(SHEETS.ITEMS);
  var values = sheet.getDataRange().getValues();
  var head = values[0];
  var iId = head.indexOf('instrument_id'), iV = head.indexOf('version');
  for (var i = values.length - 1; i >= 1; i--) {
    if (values[i][iId] === id && String(values[i][iV]) === String(version)) {
      sheet.deleteRow(i + 1);
    }
  }
}

function _genId(prefix) {
  return prefix + '-' + Utilities.getUuid().slice(0, 8);
}

function mean(arr) { return arr.length ? arr.reduce(function (a, b) { return a + b; }, 0) / arr.length : 0; }
function variance(arr) {
  if (arr.length < 2) return 0;
  var m = mean(arr);
  return arr.reduce(function (s, x) { return s + (x - m) * (x - m); }, 0) / (arr.length - 1);
}
function _round(n, d) { var p = Math.pow(10, d); return Math.round(n * p) / p; }

function _json(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// เครื่องมือจริงครบ 10 ชุด: ดู seedAll() ใน Seed.gs
