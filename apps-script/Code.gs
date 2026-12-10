function doPost(e) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const data = JSON.parse(e.postData.contents);
  const sheetName = data.sheet || 'PAOR_Responses';
  let sheet = ss.getSheetByName(sheetName);
  if (!sheet) {
    sheet = ss.insertSheet(sheetName);
    sheet.appendRow(['Timestamp', 'GroupCode', 'Phase', 'Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'MeanScore']);
  }
  sheet.appendRow([
    new Date(),
    data.groupCode,
    data.phase,
    ...data.scores,
    data.meanScore
  ]);
  return ContentService
    .createTextOutput(JSON.stringify({ status: 'success' }))
    .setMimeType(ContentService.MimeType.JSON);
}
