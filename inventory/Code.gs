// Отдельный проект Apps Script, привязанный к целевой таблице.
// В редакторе включите сервис Google Sheets API (идентификатор Sheets).
function setup() {
  const book = SpreadsheetApp.getActiveSpreadsheet();
  if (!book || !book.getSheetByName('Данные сканирования')) throw Error('Откройте проект из целевой таблицы');
  PropertiesService.getScriptProperties().setProperty('BOOK', book.getId());
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    const scan = JSON.parse(e.postData.contents);
    if (!/^[a-f0-9-]{36}$/i.test(scan.id) || typeof scan.employee !== 'string' ||
        !scan.employee.trim() || scan.employee.length > 80 || typeof scan.barcode !== 'string' ||
        !scan.barcode || scan.barcode.length > 4096) throw Error('Некорректный скан');
    const time = new Date(scan.time);
    if (!Number.isFinite(time.getTime())) throw Error('Некорректное время');
    lock.waitLock(25000);
    const book = SpreadsheetApp.openById(PropertiesService.getScriptProperties().getProperty('BOOK'));
    const sheet = book.getSheetByName('Данные сканирования');
    const last = sheet.getLastRow();
    const seen = last > 1 && sheet.getRange(2, 6, last - 1).createTextFinder(scan.id).matchEntireCell(true).findNext();
    if (!seen) {
      // Серийное число даты в часовом поясе таблицы.
      const wall = Utilities.formatDate(time, book.getSpreadsheetTimeZone(), "yyyy-MM-dd'T'HH:mm:ss");
      const dateNumber = Date.parse(wall + 'Z') / 86400000 + 25569;
      const row = last + 1;
      const text = s => ({userEnteredValue:{stringValue:s}});
      const match = range => ({userEnteredValue:{formulaValue:
        '=SUMPRODUCT(--((' + range + '&"")=(C' + row + '&"")))'}});
      const values = [
        {userEnteredValue:{numberValue:dateNumber},userEnteredFormat:{numberFormat:{type:'DATE_TIME',pattern:'dd.MM.yyyy HH:mm:ss'}}},
        text(scan.employee), text(scan.barcode), match("'ПМ'!M$2:M"), match("'Магистраль'!H$2:H"), text(scan.id)
      ];
      Sheets.Spreadsheets.batchUpdate({requests:[{appendCells:{sheetId:sheet.getSheetId(),
        rows:[{values}],fields:'userEnteredValue,userEnteredFormat'}}]}, book.getId());
    }
    return reply({ok:true,id:scan.id});
  } catch (error) {
    console.error(error.message);
    return reply({ok:false});
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}
function reply(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}
