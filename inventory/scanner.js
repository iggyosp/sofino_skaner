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
function accept(barcode) {
  missingSince = null;
  if (!barcode || barcode === last) return;
  const scan = {id: scanId(), time: new Date().toISOString(), employee: employeeId, barcode};
  try {
    localStorage.setItem(prefix + scan.time + '.' + scan.id, JSON.stringify(scan));
  } catch {
    result.textContent = 'Память телефона недоступна. Скан не сохранён.';
    return;
  }
  last = barcode;
  feedback.classList.remove('accepted');
  void feedback.offsetWidth; // Restart the pulse even for two quick consecutive scans.
  feedback.classList.add('accepted');
  result.textContent = 'Считан ' + barcode;
  if (navigator.vibrate) navigator.vibrate(60);
  repeatButton(true);
  sync();
}
function missed() {
  if (!last) return;
  if (missingSince === null) missingSince = performance.now();
  if (performance.now() - missingSince > 900) last = '';
}
repeat.onclick = () => { last = ''; repeatButton(false); result.textContent = 'Наведите камеру на следующий товар'; };
async function sync() {
  if (sending || !window.INVENTORY_ENDPOINT) return;
  sending = true;
  try {
    for (let keys = pending(); keys.length; keys = pending()) {
      delivery.textContent = 'Ожидают записи: ' + keys.length;
      const body = localStorage.getItem(keys[0]);
      if (!body) continue;
      const scan = JSON.parse(body);
      const timeout = new AbortController();
      const timer = setTimeout(() => timeout.abort(), 30000);
      try {
        const response = await fetch(window.INVENTORY_ENDPOINT, {method:'POST', body, signal:timeout.signal});
        const ack = await response.json();
        if (!response.ok || ack.id !== scan.id || !ack.ok) throw Error();
      } finally { clearTimeout(timer); }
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
    if (!video || video.readyState < 2 || !video.videoWidth || performance.now() - primaryReadAt < 400) {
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
  if (camera.disabled) return;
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
window.addEventListener('online', sync);
setInterval(sync, 15000);
sync();
