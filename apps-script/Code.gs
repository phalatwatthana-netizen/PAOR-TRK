/**
 * PAOR-TRK — Google Apps Script backend
 * รับข้อมูลจากหน้าเว็บ (index.html) ไปบันทึกลง Google Sheets
 */

// เปิด URL ในเบราว์เซอร์เพื่อทดสอบว่าเว็บแอปทำงาน (GET)
function doGet() {
  return ContentService
    .createTextOutput(JSON.stringify({ status: 'ok', message: 'PAOR-TRK Web App is running' }))
    .setMimeType(ContentService.MimeType.JSON);
}

// รับข้อมูลที่ส่งเข้ามา (POST)
function doPost(e) {
  try {
    // กัน error กรณีกด Run เองใน editor (ไม่มี request)
    if (!e || !e.postData || !e.postData.contents) {
      return _json({ status: 'error', message: 'No POST data. ฟังก์ชันนี้ต้องถูกเรียกผ่าน HTTP POST จากหน้าเว็บ ไม่ใช่กด Run ใน editor' });
    }

    var data = JSON.parse(e.postData.contents);
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheetName = data.sheet || 'PAOR_Responses';
    var sheet = ss.getSheetByName(sheetName);

    if (!sheet) {
      sheet = ss.insertSheet(sheetName);
      sheet.appendRow(['Timestamp', 'GroupCode', 'Phase', 'Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'MeanScore']);
    }

    var scores = data.scores || [];
    sheet.appendRow([
      new Date(),
      data.groupCode || '',
      data.phase || '',
      scores[0], scores[1], scores[2], scores[3], scores[4],
      data.meanScore
    ]);

    return _json({ status: 'success' });
  } catch (err) {
    return _json({ status: 'error', message: String(err) });
  }
}

function _json(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
