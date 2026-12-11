'use strict';
const byId = id => document.getElementById(id);
const employee = byId('employee'), camera = byId('camera'), repeat = byId('repeat');
const result = byId('result'), delivery = byId('delivery');
const entry = byId('employee-entry'), changeEmployee = byId('change-employee');
const feedback = byId('scan-feedback');
let employeeId = (localStorage.getItem('inventory.employee') || '').trim();
entry.hidden = Boolean(employeeId);
changeEmployee.hidden = !employeeId;
changeEmployee.onclick = () => {
  employee.value = employeeId;
  entry.hidden = false;
  changeEmployee.hidden = true;
  employee.focus();
  employee.select();
};
const prefix = 'inventory.pending.';
let running = false, sending = false, last = '', missingSince = null;
const pending = () => Object.keys(localStorage).filter(key => key.startsWith(prefix)).sort();
function repeatButton(show) {
  repeat.hidden = !show;
  repeat.style.display = show ? 'block' : 'none';
}
function scanId() {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 15) | 64;
  b[8] = (b[8] & 63) | 128;
  const h = Array.from(b, n => n.toString(16).padStart(2, '0')).join('');
  return [h.slice(0,8), h.slice(8,12), h.slice(12,16), h.slice(16,20), h.slice(20)].join('-');
}
const taskKey = 'inventory.pickup.v1';
const cacheKey = 'inventory.catalog.v1';
const modal = byId('pickup');
const confirmButton = byId('confirm-pickup');
const retryButton = byId('retry-pickup');
const taskNote = byId('pickup-note');
let task = JSON.parse(localStorage.getItem(taskKey) || 'null');
let catalogData = JSON.parse(localStorage.getItem(cacheKey) || 'null');
let barcodeKeys = null;
let loading = false, inFlight = false, audio;

function fingerprint(code) {
  let hash = 2166136261;
  for (let i = 0; i < code.length; i++) hash = Math.imul(hash ^ code.charCodeAt(i), 16777619);
  return hash >>> 0;
}
async function request(payload) {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), 45000);
  try {
    const response = await fetch(window.INVENTORY_ENDPOINT, {
      method:'POST', body:JSON.stringify(payload), signal:timeout.signal
    });
    const data = await response.json();
    if (!response.ok || !data.ok || (payload.id && data.id !== payload.id)) throw Error('Нет подтверждения');
    return data;
  } finally { clearTimeout(timer); }
}
async function refreshCatalog() {
  if (loading || !window.INVENTORY_ENDPOINT) return;
  loading = true;
  if (!barcodeKeys) byId('base-status').textContent = 'Загружаем базу баркодов…';
  try {
    const data = await request({op:'catalog',version:catalogData && catalogData.version});
    if (!data.version) throw Error();
    if (Array.isArray(data.keys)) {
      localStorage.setItem(cacheKey,JSON.stringify(data));
      catalogData = data;
      barcodeKeys = new Set(data.keys);
    }
    if (!catalogData || data.version !== catalogData.version) throw Error();
    if (!barcodeKeys) barcodeKeys = new Set(catalogData.keys);
    byId('base-status').textContent = '';
  } catch {
    if (!barcodeKeys && catalogData) barcodeKeys = new Set(catalogData.keys);
    byId('base-status').textContent = barcodeKeys
      ? 'Работаем по сохранённой базе. Обновим её при восстановлении связи.'
      : 'Нет связи с базой. Сканирование начнётся после загрузки.';
  } finally { loading = false; }
}
function enableAudio() {
  try {
    if (!audio) audio = new (window.AudioContext || window.webkitAudioContext)();
    audio.resume().catch(() => {});
  } catch { audio = null; }
}
function alertEmployee() {
  if (navigator.vibrate) navigator.vibrate([180,80,180]);
  if (!audio || audio.state !== 'running') return;
  for (const delay of [0,0.22]) {
    const oscillator = audio.createOscillator(), gain = audio.createGain();
    const start = audio.currentTime + delay;
    oscillator.frequency.value = 880;
    gain.gain.setValueAtTime(0.18,start);
    gain.gain.exponentialRampToValueAtTime(0.001,start + 0.16);
    oscillator.connect(gain);
    gain.connect(audio.destination);
    oscillator.start(start);
    oscillator.stop(start + 0.17);
  }
}
function showTask() {
  modal.hidden = !task;
  byId('work').inert = Boolean(task);
  if (!task) return;
  const waiting = task.sku && task.op !== 'confirm';
  byId('pickup-title').textContent = waiting ? 'Достаньте товар' :
    task.op === 'confirm' ? 'Сохраняем подтверждение' : 'Проверяем баркод';
  byId('pickup-barcode').textContent = task.barcode;
  byId('pickup-sku').textContent = task.sku || '';
  byId('sku-block').hidden = !task.sku;
  confirmButton.hidden = !waiting;
  retryButton.hidden = true;
  taskNote.textContent = waiting ? '1 штука' : 'Дождитесь ответа. Сканирование приостановлено.';
  if (waiting) confirmButton.focus();
}
function saveTask(next) {
  localStorage.setItem(taskKey, JSON.stringify(next));
  task = next;
  showTask();
}
async function resolveTask() {
  if (!task || inFlight || (task.sku && task.op !== 'confirm')) return;
  const sent = task;
  inFlight = true;
  showTask();
  try {
    const response = await request(sent);
    if (task !== sent) return;
    if (sent.op === 'reserve' && response.state === 'reserved' && response.sku) {
      saveTask({...sent,sku:response.sku});
      alertEmployee();
      return;
    }
    if (sent.op === 'confirm' && (response.state !== 'done' || response.sku !== sent.sku)) throw Error();
    if (!['ordinary','done'].includes(response.state)) throw Error();
    localStorage.removeItem(taskKey);
    task = null;
    showTask();
    last = sent.barcode;
    missingSince = null;
    if (response.state === 'ordinary') indicate(sent.barcode);
    else result.textContent = 'Подтверждено · ШК ' + response.sku;
    repeatButton(running);
  } catch {
    taskNote.textContent = 'Нет ответа. Сканирование на паузе. Повторим автоматически.';
    retryButton.hidden = false;
  } finally { inFlight = false; }
}
confirmButton.onclick = () => {
  if (!task || !task.sku || task.op === 'confirm') return;
  try { saveTask({...task,op:'confirm',confirmedAt:new Date().toISOString()}); }
  catch { taskNote.textContent = 'Не удалось сохранить подтверждение. Освободите память телефона.'; return; }
  resolveTask();
};
retryButton.onclick = resolveTask;
window.addEventListener('storage', event => {
  if (event.key !== taskKey) return;
  task = JSON.parse(localStorage.getItem(taskKey) || 'null');
  showTask();
});

function accept(barcode) {
  if (!running || task || !barcodeKeys || !barcode || !barcode.trim()) return;
  missingSince = null;
  if (barcode === last) return;
  const match = barcodeKeys.has(fingerprint(barcode.trim()));
  const scan = {op:match ? 'reserve' : 'plain', id: scanId(), time: new Date().toISOString(), employee: employeeId, barcode};
  try {
    if (match) {
      saveTask(scan);
      last = barcode;
      repeatButton(false);
      resolveTask();
      return;
    }
    localStorage.setItem(prefix + scan.time + '.' + scan.id, JSON.stringify(scan));
  } catch {
    result.textContent = 'Память телефона недоступна. Скан не сохранён.';
    return;
  }
  last = barcode;
  indicate(barcode);
  sync();
}
function indicate(barcode) {
  feedback.classList.remove('accepted');
  void feedback.offsetWidth; // Restart the pulse even for two quick consecutive scans.
  feedback.classList.add('accepted');
  result.textContent = 'Считан ' + barcode;
  if (navigator.vibrate) navigator.vibrate(60);
  repeatButton(running);
}
function missed() {
  if (task || !last) return;
  if (missingSince === null) missingSince = performance.now();
  if (performance.now() - missingSince > 900) last = '';
}
repeat.onclick = () => { if (task) return; last = ''; repeatButton(false); result.textContent = 'Наведите камеру на следующий товар'; };
async function sync() {
  if (sending || !window.INVENTORY_ENDPOINT) return;
  sending = true;
  try {
    for (let keys = pending(); keys.length; keys = pending()) {
      delivery.textContent = 'Ожидают записи: ' + keys.length;
      const body = localStorage.getItem(keys[0]);
      if (!body) continue;
      const scan = JSON.parse(body);
      await request(scan);
      localStorage.removeItem(keys[0]);
    }
    delivery.textContent = 'Очередь пуста';
  } catch {
    delivery.textContent = 'Ожидают записи: ' + pending().length + '. Отправка повторится автоматически.';
  } finally { sending = false; }
}
let scanner, worker, detailTimer, detailDeadline, previewTimer, primaryReadAt = -Infinity;
function stopDetail() {
  clearTimeout(detailTimer);
  clearTimeout(detailDeadline);
  if (worker) worker.terminate();
  worker = null;
}
function startDetail() {
  if (typeof Worker === 'undefined' || typeof WebAssembly === 'undefined') return;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', {willReadFrequently:true});
  if (!ctx) return;
  function sample() {
    const video = document.querySelector('#reader video');
    if (task || !barcodeKeys || !video || video.readyState < 2 || !video.videoWidth || performance.now() - primaryReadAt < 400) {
      detailTimer = setTimeout(sample, 250);
      return;
    }
    const scale = Math.min(1, 1920 / Math.max(video.videoWidth, video.videoHeight));
    const w = Math.round(video.videoWidth * scale), h = Math.round(video.videoHeight * scale);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    try {
      ctx.drawImage(video, 0, 0, w, h);
      const frame = ctx.getImageData(0, 0, w, h);
      worker.postMessage(frame, [frame.data.buffer]);
      detailDeadline = setTimeout(stopDetail, 12000);
    } catch { stopDetail(); }
  }
  try {
    worker = new Worker('detail-worker.js?v=2');
    worker.onerror = stopDetail;
    worker.onmessage = ({data}) => {
      clearTimeout(detailDeadline);
      if (data.failed) { stopDetail(); return; }
      if (performance.now() - primaryReadAt >= 400) {
        if (data.code) accept(data.code); else missed();
      }
      detailTimer = setTimeout(sample, 200);
    };
    sample();
  } catch { stopDetail(); }
}
function primarySuccess(code) { primaryReadAt = performance.now(); accept(code); }
function primaryMiss() { if (!worker) missed(); }
const cameraOptions = {
  fps: 20,
  videoConstraints: {facingMode:{ideal:"environment"}, width:{ideal:1920}, height:{ideal:1080}, advanced:[{focusMode:"continuous"}]},
  qrbox: (width,height) => {
    const side = Math.min(250, Math.floor(Math.min(width,height) * 0.9));
    return {width:side, height:side};
  }
};
byId('camera-form').onsubmit = async event => {
  event.preventDefault();
  if (camera.disabled || task) return;
  if (!entry.hidden) {
    const id = employee.value.trim();
    if (!id) { employee.focus(); result.textContent = 'Введите ID сотрудника'; return; }
    try { localStorage.setItem('inventory.employee', id); }
    catch { result.textContent = 'Не удалось сохранить ID в памяти телефона.'; return; }
    employeeId = id;
    entry.hidden = true;
  }
  changeEmployee.hidden = true;
  camera.disabled = true;
  try {
    if (running) {
      await scanner.stop(); clearTimeout(previewTimer); stopDetail(); running = false; repeatButton(false);
    } else {
      enableAudio();
      refreshCatalog();
      if (!scanner) scanner = new Html5Qrcode('reader', {useBarCodeDetectorIfSupported:false, verbose:false});
      last = ''; missingSince = null;
      primaryReadAt = -Infinity;
      await scanner.start({facingMode:'environment'}, cameraOptions, primarySuccess, primaryMiss);
      running = true;
      startDetail();
      const video = document.querySelector('#reader video');
      if (video) {
        video.muted = true;
        video.setAttribute('playsinline', '');
        if (video.paused) video.play().catch(() => {});
        previewTimer = setTimeout(() => {
          if (running && (!video.videoWidth || video.readyState < 2)) {
            result.textContent = 'Камера открылась, но кадры не поступают. Выключите камеру и включите снова.';
          }
        }, 5000);
      }
    }
    result.textContent = running ? 'Наведите камеру на баркод' : 'Камера выключена';
  } catch (error) {
    console.error('Камера:', error);
    const reason = String(error);
    if (/NotAllowed|Permission|denied/i.test(reason)) result.textContent = 'Разрешите этому сайту доступ к камере в настройках браузера.';
    else if (/NotFound|no camera/i.test(reason)) result.textContent = 'Браузер не видит камеру. Откройте ссылку в Safari или Chrome.';
    else result.textContent = 'Не удалось включить или остановить камеру. ' + (error.message || reason);
  }
  finally {
    changeEmployee.hidden = running; camera.disabled = false;
    camera.textContent = running ? 'Выключить камеру' : 'Включить камеру';
  }
};
if (!window.INVENTORY_ENDPOINT) { camera.disabled = true; delivery.textContent = 'Ещё не подключена запись в таблицу'; }
showTask();
resolveTask();
refreshCatalog();
window.addEventListener('online', () => { refreshCatalog(); resolveTask(); sync(); });
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) { refreshCatalog(); resolveTask(); sync(); }
});
setInterval(() => { if (!document.hidden && (running || !barcodeKeys)) refreshCatalog(); }, 60000);
setInterval(resolveTask, 8000);
setInterval(sync, 15000);
sync();
