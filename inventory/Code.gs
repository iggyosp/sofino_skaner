// Проект веб-приложения. Укажите ID таблицы в закрытом проекте Apps Script.
const BOOK = 'SPREADSHEET_ID';
const WAITING = 'Ожидает подтверждения';
const PICKED = 'Достали';

function reply(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
}

// The phone only needs a membership test. A collision triggers an exact server lookup.
function fingerprint(code) {
  let hash = 2166136261;
  for (let i = 0; i < code.length; i++) hash = Math.imul(hash ^ code.charCodeAt(i), 16777619);
  return hash >>> 0;
}
function readBase(book) {
  const base = book.getSheetByName('_База сканера');
  const data = base.getRange(1,1,base.getLastRow(),5).getValues();
  const version = data.shift()[0];
  if (!version) throw Error('База не готова');
  return {version, rows:data.map(row => row.map(v => String(v).trim()))};
}
function catalog(book, known) {
  const base = book.getSheetByName('_База сканера');
  if (known && base.getRange('A1').getValue() === known) return {version:known};
  const {version, rows} = readBase(book);
  const keys = new Set();
  for (const [sku, ...codes] of rows) {
    if (sku) for (const code of codes) if (code) keys.add(fingerprint(code));
  }
  return {version, keys:Array.from(keys)};
}
function availableSku(book, log, last, barcode) {
  const used = new Set();
  if (last > 1) {
    for (const [sku] of log.getRange(2,7,last-1,1).getValues()) {
      if (sku) used.add(String(sku).trim());
    }
  }
  for (const [sku,...codes] of readBase(book).rows) {
    if (sku && !used.has(sku) && codes.includes(barcode)) return sku;
  }
  return '';
}
function literal(text) {
  return /^[=']/.test(text) ? "'" + text : text;
}
function handleScan(book, scan) {
  const log = book.getSheetByName('Данные сканирования');
  const last = log.getLastRow();
  if (last < 1 || log.getRange('G1').getValue() !== 'ШК') throw Error('Проверьте журнал');
  const found = last > 1 && log.getRange(2,6,last-1,1).createTextFinder(scan.id).matchEntireCell(true).findNext();
  if (found) {
    const row = found.getRow();
    const [employee, barcode,,,id,sku,status] = log.getRange(row,2,1,7).getValues()[0].map(String);
    if (id !== scan.id || employee !== scan.employee || barcode !== scan.barcode) throw Error('Конфликт записи');
    if (scan.op === 'confirm') {
      if (!sku || scan.sku !== sku || ![WAITING,PICKED].includes(status)) throw Error('Проверьте ШК');
      if (status === WAITING) {
        const when = new Date(scan.confirmedAt);
        if (!Number.isFinite(when.getTime())) throw Error('Проверьте время');
        log.getRange(row,8,1,2).setValues([[PICKED,when]]);
      }
      return {state:'done',sku};
    }
    return {state:sku ? (status === PICKED ? 'done' : 'reserved') : 'ordinary',sku};
  }
  if (scan.op === 'confirm') throw Error('Нет резерва');
  // Older phones can flush pre-upgrade scans without creating unattended tasks.
  const sku = scan.op === 'reserve' ? availableSku(book,log,last,scan.barcode.trim()) : '';
  const row = last + 1;
  if (row > log.getMaxRows()) log.insertRowsAfter(last,100);
  const match = range => '=SUMPRODUCT(--((' + range + '&"")=(C' + row + '&"")))';
  const range = log.getRange(row,1,1,9);
  range.setNumberFormats([['dd.MM.yyyy HH:mm:ss','@','@','0','0','@','@','@','dd.MM.yyyy HH:mm:ss']]);
  range.setValues([[new Date(scan.time),literal(scan.employee),literal(scan.barcode),
    match("'ПМ'!M$2:M"),match("'Магистраль'!H$2:H"),scan.id,literal(sku),sku ? WAITING : 'Обычный','']]);
  return {state:sku ? 'reserved' : 'ordinary',sku};
}
function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    const scan = JSON.parse(e.postData.contents);
    const book = SpreadsheetApp.openById(BOOK);
    if (scan.op === 'catalog') return reply({ok:true,...catalog(book,scan.version)});
    if (![undefined,'plain','reserve','confirm'].includes(scan.op) ||
        typeof scan.id !== 'string' || !/^[a-f0-9-]{36}$/i.test(scan.id) ||
        typeof scan.employee !== 'string' || !scan.employee.trim() || scan.employee.length > 80 ||
        typeof scan.barcode !== 'string' || !scan.barcode.trim() || scan.barcode.length > 4096 ||
        !Number.isFinite(Date.parse(scan.time))) throw Error('Некорректная запись');
    lock.waitLock(25000);
    const response = handleScan(book,scan);
    SpreadsheetApp.flush();
    return reply({ok:true,id:scan.id,...response});
  } catch (error) {
    console.error(error.message);
    return reply({ok:false});
  } finally { if (lock.hasLock()) lock.releaseLock(); }
}
