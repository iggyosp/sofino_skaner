'use strict';
const byId = id => document.getElementById(id);
const employee = byId('employee'), camera = byId('camera'), repeat = byId('repeat');
const result = byId('result'), delivery = byId('delivery');
const prefix = 'inventory.pending.';
let running = false, sending = false, last = '', missingSince = null;
const pending = () => Object.keys(localStorage).filter(key => key.startsWith(prefix)).sort();
function repeatButton(show) {
  repeat.hidden = !show;
  repeat.style.display = show ? 'block' : 'none';
}
function accept(barcode) {
  missingSince = null;
  if (!barcode || barcode === last) return;
  const scan = {id: crypto.randomUUID(), time: new Date().toISOString(), employee: employee.value.trim(), barcode};
  try {
    localStorage.setItem(prefix + scan.time + '.' + scan.id, JSON.stringify(scan));
  } catch {
    result.textContent = 'Память телефона недоступна. Скан не сохранён.';
    return;
  }
  last = barcode;
  result.textContent = 'Считан ' + barcode;
  navigator.vibrate?.(60);
  repeatButton(true);
  sync();
}
function missed() {
  if (!last) return;
  missingSince ??= performance.now();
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
      const response = await fetch(window.INVENTORY_ENDPOINT, {method:'POST', body, signal:AbortSignal.timeout(30000)});
      const ack = await response.json();
      if (!response.ok || ack.id !== scan.id || !ack.ok) throw Error();
      localStorage.removeItem(keys[0]);
    }
    delivery.textContent = 'Очередь пуста';
  } catch {
    delivery.textContent = 'Ожидают записи: ' + pending().length + '. Отправка повторится автоматически.';
  } finally { sending = false; }
}
let scanner;
camera.onclick = async () => {
  if (!employee.value.trim()) { employee.focus(); result.textContent = 'Введите ID сотрудника'; return; }
  camera.disabled = true;
  try {
    if (running) {
      await scanner.stop(); running = false; repeatButton(false);
    } else {
      localStorage.setItem('inventory.employee', employee.value.trim());
      scanner ??= new Html5Qrcode('reader');
      last = ''; missingSince = null;
      await scanner.start({facingMode:'environment'}, {fps:10}, accept, missed);
      running = true;
    }
    result.textContent = running ? 'Наведите камеру на баркод' : 'Камера выключена';
  } catch { result.textContent = 'Не удалось переключить камеру. Проверьте доступ к камере и подключение.'; }
  finally {
    employee.disabled = running; camera.disabled = false;
    camera.textContent = running ? 'Выключить камеру' : 'Включить камеру';
  }
};
employee.value = localStorage.getItem('inventory.employee') || '';
if (!window.INVENTORY_ENDPOINT) { camera.disabled = true; delivery.textContent = 'Ещё не подключена запись в таблицу'; }
window.addEventListener('online', sync);
setInterval(sync, 15000);
sync();
