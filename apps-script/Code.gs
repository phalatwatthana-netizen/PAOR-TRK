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
  RESPONSES: 'Responses',
  RELIABILITY: 'ReliabilityPairs',
  GLOSSARY: 'Glossary',
  EXPERTS: 'Experts'
};

var HEADERS = {
  Instruments: ['instrument_id', 'name', 'type', 'category', 'scale', 'phase', 'status', 'current_version', 'updated_at'],
  Versions:    ['instrument_id', 'version', 'status', 'author', 'note', 'created_at'],
  Items:       ['instrument_id', 'version', 'section', 'item_no', 'text', 'domain', 'scale_type', 'options', 'required'],
  Interpretations: ['instrument_id', 'rule_no', 'scope', 'condition', 'result', 'note'],
  // cvi_rating = คะแนนความสอดคล้องมาตรา 4 ระดับจากผู้ทรงคุณวุฒิ (1-4) สำหรับคำนวณ I-CVI/S-CVI
  ExpertReviews: ['instrument_id', 'version', 'expert_id', 'item_no', 'cvi_rating', 'comment', 'timestamp'],
  Responses:   ['instrument_id', 'version', 'respondent_id', 'group', 'phase', 'round', 'answers_json', 'mean_score', 'timestamp'],
  // คู่คะแนน try-out สำหรับหา Cohen's kappa (เช่น ชุด 5: ผู้ป่วยตอบเอง vs พยาบาลประเมิน)
  ReliabilityPairs: ['instrument_id', 'version', 'case_id', 'item_no', 'rater_patient', 'rater_nurse', 'timestamp'],
  // อภิธานศัพท์/นิยามศัพท์เฉพาะของการวิจัย (บทที่ 1)
  Glossary: ['term_no', 'term', 'definition'],
  // ทะเบียนผู้ทรงคุณวุฒิ: จับคู่รหัส/สลอตผู้ทรง (จากลิงก์แยกคน) กับชื่อที่กรอกไว้ แสดงตามลำดับที่บันทึกคงที่
  Experts: ['expert_id', 'name', 'updated_at']
};

// ความตรงเชิงเนื้อหา (CVI) ตามบทที่ 3: ผู้ทรง 3 ท่าน มาตรา 4 ระดับ (3-4 = สอดคล้อง)
var CVI_ITEM_PASS = 1.00;  // I-CVI ผ่านรายข้อ (ผู้ทรง 3 ท่านต้องเห็นสอดคล้องครบ) (Polit & Beck, 2006)
var CVI_SCALE_PASS = 0.90; // S-CVI/Ave ผ่านทั้งฉบับ
var KAPPA_PASS = 0.60;     // Cohen's kappa ผ่าน (Landis & Koch, 1977)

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
      case 'glossary':    return _json({ status: 'ok', data: readTable(SHEETS.GLOSSARY) });
      case 'status':      return _json({ status: 'ok', data: getStatus() });
      case 'reviewStatus':return _json({ status: 'ok', data: getReviewStatus(p.expert_id) });
      case 'experts':     return _json({ status: 'ok', data: getExperts() });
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
      case 'saveFront':       return _json({ status: 'ok', data: saveInstrumentFront(body) });
      case 'saveGlossary':    return _json({ status: 'ok', data: saveGlossary(body) });
      case 'sendToReview':    return _json({ status: 'ok', data: freezeVersion(body.id, 'review', body.author, body.note) });
      case 'publish':         return _json({ status: 'ok', data: freezeVersion(body.id, 'published', body.author, body.note) });
      case 'unfreeze':        return _json({ status: 'ok', data: unfreezeVersion(body.id, body.author, body.note) });
      case 'submitReview':    return _json({ status: 'ok', data: submitReview(body) });
      case 'saveExpert':      return _json({ status: 'ok', data: saveExpert(body.expert_id, body.name) });
      case 'submitResponse':  return _json({ status: 'ok', data: submitResponse(body) });
      case 'submitKappaPair': return _json({ status: 'ok', data: submitKappaPair(body) });
      case 'reseedFrontMatter': return _json({ status: 'ok', data: reseedFrontMatter() });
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
  return { reviews: rows, cvi: computeCVI(rows), experts: getExperts() };
}

/** ทะเบียนผู้ทรงคุณวุฒิ (รหัส → ชื่อ) ตามลำดับที่บันทึกไว้ในชีต (คงที่ทุกครั้ง) */
function getExperts() {
  return readTable(SHEETS.EXPERTS).map(function (r) {
    return { expert_id: String(r.expert_id || ''), name: String(r.name || '') };
  }).filter(function (r) { return r.expert_id; });
}

/** บันทึก/อัปเดตชื่อผู้ทรงคุณวุฒิของรหัส/สลอตหนึ่ง (upsert) */
function saveExpert(expertId, name) {
  var id = String(expertId == null ? '' : expertId).trim();
  var nm = String(name == null ? '' : name).trim();
  if (!id || !nm) return { saved: false };
  var sheet = getSheet(SHEETS.EXPERTS);
  var values = sheet.getDataRange().getValues();
  var head = values[0];
  var iId = head.indexOf('expert_id'), iNm = head.indexOf('name'), iAt = head.indexOf('updated_at');
  for (var i = 1; i < values.length; i++) {
    if (String(values[i][iId]) === id) {
      sheet.getRange(i + 1, iNm + 1).setValue(nm);
      if (iAt >= 0) sheet.getRange(i + 1, iAt + 1).setValue(new Date());
      return { saved: true, expert_id: id, name: nm, updated: true };
    }
  }
  sheet.appendRow([id, nm, new Date()]);
  return { saved: true, expert_id: id, name: nm, updated: false };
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

/**
 * แก้ไข "ส่วนนำ" ของเครื่องมือแบบไดนามิก: ข้อมูลเครื่องมือ (ชื่อ/ประเภท/ระยะ)
 * และส่วนนำในชีต Interpretations (objective/definition/measure/maps/instruction/rights)
 * body = { instrument_id, meta:{name,category,phase}, front:{scope:text,...} }
 * เขียนทับเฉพาะ scope ที่ส่งมา — มีผลกับชีตและหน้าเว็บทันที
 */
var FRONT_RULE = { objective: 'F1', definition: 'F2', measure: 'F3', maps: 'F4', instruction: 'F5', rights: 'F6' };
function saveInstrumentFront(body) {
  var id = body.instrument_id;
  if (!id) throw new Error('missing instrument_id');
  _instrumentMeta(id); // ตรวจว่ามีเครื่องมือจริง

  if (body.meta) {
    saveInstrument({ instrument_id: id, name: body.meta.name, category: body.meta.category, phase: body.meta.phase });
  }

  var front = body.front || {};
  var scopes = Object.keys(front);
  if (scopes.length) {
    var sheet = getSheet(SHEETS.INTERPRETATIONS);
    var values = sheet.getDataRange().getValues();
    var head = values[0];
    var iId = head.indexOf('instrument_id'), iScope = head.indexOf('scope');
    for (var i = values.length - 1; i >= 1; i--) {
      if (values[i][iId] === id && scopes.indexOf(values[i][iScope]) >= 0) sheet.deleteRow(i + 1);
    }
    scopes.forEach(function (sc) {
      var txt = front[sc];
      if (txt != null && String(txt).trim() !== '') sheet.appendRow([id, FRONT_RULE[sc] || 'F', sc, '', txt, '']);
    });
  }
  _updateInstrument(id, { updated_at: new Date() });
  return { instrument_id: id, savedScopes: scopes };
}

/** แก้ไขอภิธานศัพท์ (Glossary) ทั้งชุด: body.rows = [{term, definition}, ...] */
function saveGlossary(body) {
  var sheet = getSheet(SHEETS.GLOSSARY);
  var last = sheet.getLastRow();
  if (last > 1) sheet.deleteRows(2, last - 1);
  var rows = (body.rows || []).filter(function (r) { return (r.term || r.definition); });
  rows.forEach(function (r, i) { sheet.appendRow([i + 1, r.term || '', r.definition || '']); });
  return { count: rows.length };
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

/** ยกเลิกการเผยแพร่/ส่งผู้ทรง: ปลดล็อกเวอร์ชันปัจจุบันกลับเป็น draft เพื่อแก้ไขแล้วเผยแพร่ใหม่ */
function unfreezeVersion(id, author, note) {
  if (!id) throw new Error('missing id');
  var meta = _instrumentMeta(id);
  _updateInstrument(id, { status: 'draft' });
  _updateVersionStatus(id, meta.current_version, 'draft', author, note || 'ยกเลิกการเผยแพร่เพื่อแก้ไข');
  return { instrument_id: id, version: meta.current_version, status: 'draft' };
}

/** บันทึกคำตอบผู้ทรง: body.reviews = [{item_no, cvi_rating(1-4), comment}] */
function submitReview(body) {
  var sheet = getSheet(SHEETS.REVIEWS);
  var now = new Date();
  var id = body.instrument_id, version = body.version, expert = body.expert_id || _genId('EXP');
  // ลบคะแนนเดิมของผู้ทรงคนนี้ในเครื่องมือ+ฉบับนี้ก่อน เพื่อให้ส่งซ้ำ (แก้ไขฉบับร่าง) ไม่ซ้อนทับ/นับซ้ำ
  var values = sheet.getDataRange().getValues();
  var head = values[0];
  var iId = head.indexOf('instrument_id'), iVer = head.indexOf('version'), iExp = head.indexOf('expert_id');
  for (var i = values.length - 1; i >= 1; i--) {
    if (values[i][iId] === id && String(values[i][iVer]) === String(version) && String(values[i][iExp]) === String(expert)) {
      sheet.deleteRow(i + 1);
    }
  }
  (body.reviews || []).forEach(function (r) {
    var rating = r.cvi_rating != null ? r.cvi_rating : r.ioc_score; // รองรับ key เดิม
    sheet.appendRow([id, version, expert, r.item_no, rating, r.comment || '', now]);
  });
  // เก็บชื่อผู้ทรงลงทะเบียน (ถ้าส่งมา) เพื่อแสดงตามลำดับคงที่ทุกครั้ง
  if (body.expert_name) saveExpert(expert, body.expert_name);
  return { instrument_id: id, version: version, expert_id: expert, count: (body.reviews || []).length };
}

/**
 * สถานะการตรวจของผู้ทรงรายคน: รายเครื่องมือว่าให้คะแนนแล้วกี่ข้อ/ทั้งหมดกี่ข้อ
 * และคะแนนความสอดคล้องของผู้ทรงคนนั้น (สัดส่วนข้อที่ให้ 3-4)
 */
function getReviewStatus(expertId) {
  var instruments = readTable(SHEETS.INSTRUMENTS);
  var items = readTable(SHEETS.ITEMS);
  var reviews = readTable(SHEETS.REVIEWS);
  return instruments.map(function (m) {
    var v = String(m.current_version);
    var total = items.filter(function (it) {
      return it.instrument_id === m.instrument_id && String(it.version) === v;
    }).length;
    var mine = reviews.filter(function (r) {
      return r.instrument_id === m.instrument_id && String(r.version) === v && String(r.expert_id) === String(expertId);
    });
    var rel = mine.filter(function (r) { return Number(r.cvi_rating) >= 3; }).length;
    return {
      instrument_id: m.instrument_id, name: m.name, category: m.category, phase: m.phase,
      version: m.current_version, status: m.status,
      totalItems: total, ratedItems: mine.length, relevant: rel,
      scviAve: mine.length ? _round(rel / mine.length, 3) : null
    };
  });
}

/**
 * บันทึกคู่คะแนน try-out เพื่อคำนวณ Cohen's kappa (เช่น ชุด 5)
 * body = {instrument_id, version, case_id, pairs:[{item_no, patient, nurse}]}
 */
function submitKappaPair(body) {
  var sheet = getSheet(SHEETS.RELIABILITY);
  var now = new Date();
  var id = body.instrument_id, version = body.version, caseId = body.case_id || _genId('C');
  (body.pairs || []).forEach(function (p) {
    sheet.appendRow([id, version, caseId, p.item_no, p.patient != null ? p.patient : '', p.nurse != null ? p.nurse : '', now]);
  });
  return { instrument_id: id, version: version, case_id: caseId, count: (body.pairs || []).length };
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

  // ความตรงเชิงเนื้อหา (CVI) ใช้ได้กับทุกชนิดเครื่องมือ (ผู้ทรงคุณวุฒิ)
  var reviews = readTable(SHEETS.REVIEWS).filter(function (r) { return r.instrument_id === id && String(r.version) === String(v); });
  var cvi = computeCVI(reviews);

  var responses = readTable(SHEETS.RESPONSES).filter(function (r) { return r.instrument_id === id && String(r.version) === String(v); });

  var out = { instrument_id: id, version: v, category: category, cvi: cvi, response_n: responses.length };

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
    // สรุปผลคัดกรอง + ความเชื่อมั่นระหว่างผู้ประเมิน (Cohen's kappa) จากคู่ try-out
    out.screening_summary = _countBy(responses, 'phase'); // ช่วงคัดกรอง
    var pairsRaw = readTable(SHEETS.RELIABILITY).filter(function (r) { return r.instrument_id === id && String(r.version) === String(v); });
    out.kappa = cohenKappa(pairsRaw.map(function (r) {
      return { a: _isPresent(r.rater_patient) ? 1 : 0, b: _isPresent(r.rater_nurse) ? 1 : 0 };
    }));
    out.kappa_threshold = KAPPA_PASS;
    out.note = 'ผลคัดกรองรายคนดูได้จาก responses (answers_json มีผล มี/ไม่มี/ไม่ทราบ ต่อข้อ) · ความเชื่อมั่นใช้ร้อยละความสอดคล้องและ Cohen’s kappa จากคู่ try-out';
  } else {
    // record / registry / audit / qualitative → ยังไม่สรุปอัตโนมัติเต็มรูป
    out.note = 'เครื่องมือชนิด ' + category + ': เก็บคำตอบไว้ครบ ใช้ CVI ตรวจความตรงเนื้อหาได้ การสรุปเชิงลึกทำเพิ่มในเฟสถัดไป';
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

/**
 * ความตรงเชิงเนื้อหารายข้อ (I-CVI) และทั้งฉบับ (S-CVI/Ave)
 * ผู้ทรงให้คะแนนมาตรา 4 ระดับ (3-4 = สอดคล้อง); I-CVI = สัดส่วนผู้ทรงที่ให้ 3-4
 */
function computeCVI(reviews) {
  var byItem = {};
  reviews.forEach(function (r) {
    var k = String(r.item_no);
    if (!byItem[k]) byItem[k] = [];
    var s = Number(r.cvi_rating);
    if (!isNaN(s)) byItem[k].push(s);
  });
  var items = Object.keys(byItem).map(function (k) {
    var arr = byItem[k];
    var relevant = arr.filter(function (s) { return s >= 3; }).length;
    var icvi = arr.length ? relevant / arr.length : null;
    return { item_no: k, i_cvi: icvi == null ? null : _round(icvi, 3), n_experts: arr.length, n_relevant: relevant,
             pass: icvi != null && icvi >= CVI_ITEM_PASS };
  }).sort(function (a, b) { return Number(a.item_no) - Number(b.item_no); });

  var passCount = items.filter(function (i) { return i.pass; }).length;
  var scvi = items.length ? _round(items.reduce(function (s, i) { return s + (i.i_cvi || 0); }, 0) / items.length, 3) : null;
  return { items: items, s_cvi_ave: scvi, pass_count: passCount, total_items: items.length,
           item_threshold: CVI_ITEM_PASS, scale_threshold: CVI_SCALE_PASS, scale_pass: scvi != null && scvi >= CVI_SCALE_PASS };
}

/** Cohen's kappa + ร้อยละความสอดคล้อง จากคู่คะแนนทวิภาค pairs=[{a,b}] (0/1) */
function cohenKappa(pairs) {
  var n = pairs.length;
  if (!n) return null;
  var a11 = 0, a10 = 0, a01 = 0, a00 = 0;
  pairs.forEach(function (p) {
    if (p.a && p.b) a11++; else if (p.a && !p.b) a10++; else if (!p.a && p.b) a01++; else a00++;
  });
  var po = (a11 + a00) / n;
  var pYesA = (a11 + a10) / n, pYesB = (a11 + a01) / n;
  var pe = pYesA * pYesB + (1 - pYesA) * (1 - pYesB);
  var kappa = pe === 1 ? null : (po - pe) / (1 - pe);
  return { n: n, agree_pct: _round(po * 100, 1), kappa: kappa == null ? null : _round(kappa, 3),
           pass: kappa != null && kappa >= KAPPA_PASS };
}

function _isPresent(v) {
  var s = String(v == null ? '' : v).trim();
  return s === 'มี' || s === '1' || s === 'พบ' || s === 'true';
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
