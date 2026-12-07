"use strict";

const find = id => document.getElementById(id);
const key = "weld-journal:26118/01:sync-v1";
const checks = new Map();
const editor = find("editor");
const form = find("form");
let records = {};
let state = {records: {}, pending: []};
let config = null;
let syncing = false;
let repeatSync = false;
let editing = [];

function load() {
  try {
    state = JSON.parse(localStorage.getItem(key) || '{"records":{},"pending":[]}');
    records = {...state.records};
    for (const {weld, stamp, date} of state.pending) records[weld] = {stamp, date};
    return true;
  } catch {
    find("feedback").textContent = "Не удалось прочитать записи на телефоне.";
    return false;
  }
}

load();
try {
  config = JSON.parse(localStorage.getItem(key + ":config") || "null");
} catch {
  config = null;
}

const rows = new Map();
for (const {id, wps, thickness, diameter} of welds) {
  const row = document.createElement("label");
  row.className = "weld";
  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.setAttribute("aria-label", id);
  checkbox.addEventListener("change", update);
  const detail = document.createElement("div");
  const title = document.createElement("strong");
  title.textContent = id;
  const spec = document.createElement("small");
  spec.textContent = [wps ? "WPS " + wps : "", thickness, diameter === "" ? "" : "Ø " + diameter].filter(Boolean).join(" · ");
  const values = document.createElement("small");
  detail.append(title, spec, values);
  const badge = document.createElement("span");
  row.append(checkbox, detail, badge);
  find("welds").append(row);
  checks.set(id, checkbox);
  rows.set(id, {badge, values});
}

function selected() {
  return [...checks].filter(([, checkbox]) => checkbox.checked).map(([id]) => id);
}

function update() {
  const selection = selected().length;
  const done = welds.filter(({id}) => records[id]).length;
  find("count").textContent = "Заполнено " + done + " из " + welds.length;
  find("progress").value = done;
  find("progress").max = welds.length;
  find("edit").disabled = selection === 0;
  find("edit").textContent = selection ? "Заполнить (" + selection + ")" : "Заполнить выбранные";
  find("export").disabled = done === 0 || !find("template").files.length || state.pending.length > 0;
  find("all").textContent = selection === welds.length ? "Снять выбор" : "Выбрать все";
  for (const [id, {badge, values}] of rows) {
    const record = records[id];
    badge.className = record ? "badge done" : "badge";
    badge.textContent = state.pending.some(change => change.weld === id) ? "На устройстве" : record ? "В общем журнале" : "Пусто";
    values.textContent = record ? [record.stamp, record.date.split("-").reverse().join(".")].join(" · ") : "";
  }
}

find("all").onclick = () => {
  const checked = selected().length < welds.length;
  for (const checkbox of checks.values()) checkbox.checked = checked;
  update();
};

find("edit").onclick = () => {
  if (!load()) return;
  editing = selected();
  form.reset();
  const existing = editing.length === 1 ? records[editing[0]] : null;
  if (existing) {
    for (const name of ["stamp", "date"]) form.elements[name].value = existing[name];
  }
  find("selection").textContent = editing.join(", ");
  const filled = editing.filter(id => records[id]).length;
  find("replace").textContent = filled ? "Сохранение заменит данные в " + filled + " заполненных строках." : "";
  find("form-error").textContent = "";
  editor.showModal();
};
find("cancel").onclick = () => editor.close();
form.onsubmit = event => {
  event.preventDefault();
  const data = new FormData(form);
  const record = {
    stamp: data.get("stamp").trim(),
    date: data.get("date")
  };
  if (!record.stamp) {
    find("form-error").textContent = "Введите клеймо сварщика.";
    return;
  }
  if (!load()) {
    find("form-error").textContent = "Не удалось прочитать записи. Попробуйте открыть журнал заново.";
    return;
  }
  const next = {
    ...state,
    pending: [...state.pending, ...editing.map(weld => ({weld, operation: crypto.randomUUID(), ...record}))]
  };
  try {
    localStorage.setItem(key, JSON.stringify(next));
  } catch {
    find("form-error").textContent = "Телефон не смог сохранить записи. Данные остались в форме.";
    return;
  }
  load();
  for (const id of editing) checks.get(id).checked = false;
  editor.close();
  find("feedback").textContent = editing.join(", ") + " сохранены на телефоне.";
  update();
  synchronize();
};

find("template").onchange = update;
find("export").onclick = async () => {
  if (!load() || state.pending.length) return;
  try {
    const url = URL.createObjectURL(await workbookFor(records, find("template").files[0]));
    const link = document.createElement("a");
    link.href = url;
    link.download = "26118.01-WJ1-pilot.xlsx";
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    find("feedback").textContent = "Файл Excel передан на скачивание.";
  } catch (error) {
    find("feedback").textContent = "Не удалось подготовить Excel. " + error.message;
  }
};

function connection() {
  find("connection").textContent = navigator.onLine ? "В сети" : "Без связи";
}

window.addEventListener("online", () => {
  connection();
  synchronize();
});
window.addEventListener("offline", connection);
window.addEventListener("storage", event => {
  if (event.key === key || event.key === null) {
    load();
    update();
  }
});

connection();
update();

async function prepareOffline() {
  const status = find("offline");
  if (!("serviceWorker" in navigator)) {
    status.textContent = "Офлайн-режим недоступен в этом браузере.";
    return;
  }
  try {
    await navigator.serviceWorker.register("./sw.js");
    await navigator.serviceWorker.ready;
    status.textContent = "Готов к работе без связи. Записи отправятся при подключении к сети, пока журнал открыт.";
  } catch {
    status.textContent = "Офлайн-режим не настроился. Обновите страницу в зоне Wi-Fi.";
  }
}

prepareOffline();

find("sync-config").onsubmit = event => {
  event.preventDefault();
  const values = new FormData(event.currentTarget);
  const candidate = {url: values.get("url").trim(), secret: values.get("secret").trim()};
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(candidate.url) ||
      !/^[a-f0-9-]{72}$/.test(candidate.secret)) {
    find("sync-status").textContent = "Введите адрес развёртывания /exec и ключ из Apps Script.";
    return;
  }
  try {
    localStorage.setItem(key + ":config", JSON.stringify(candidate));
    config = candidate;
    event.currentTarget.reset();
    synchronize();
  } catch {
    find("sync-status").textContent = "Не удалось сохранить подключение в браузере.";
  }
};

async function synchronize() {
  const status = find("sync-status");
  if (syncing) {
    repeatSync = true;
    return;
  }
  if (!config || !navigator.onLine || !load()) {
    status.textContent = !config ? "Синхронизация не настроена." :
      "Синхронизация ожидает подключения. В очереди: " + state.pending.length;
    return;
  }
  syncing = true;
  try {
    const connection = config;
    const batch = state.pending.slice(0, 200);
    status.textContent = "Синхронизация…";
    const response = await fetch(connection.url, {
      method: "POST",
      body: JSON.stringify({project: "26118-01", key: connection.secret, changes: batch}),
      cache: "no-store",
      signal: AbortSignal.timeout(25000)
    });
    if (!response.ok) throw new Error("Сервер недоступен.");
    const result = await response.json();
    if (result.error || !result.records || typeof result.records !== "object") {
      throw new Error(result.error || "Ответ сервера не распознан.");
    }
    if (config !== connection || !load()) return;
    const acknowledged = new Set(batch.map(item => item.operation));
    const remaining = state.pending.filter(item => !acknowledged.has(item.operation));
    localStorage.setItem(key, JSON.stringify({records: result.records, pending: remaining}));
    load();
    update();
    status.textContent = remaining.length ? "В очереди: " + remaining.length :
      "Синхронизировано в " + new Date().toLocaleTimeString("ru-RU", {hour: "2-digit", minute: "2-digit"});
    repeatSync ||= remaining.length > 0;
  } catch (error) {
    status.textContent = "Синхронизация не завершена. В очереди: " + state.pending.length + ". " + error.message;
  } finally {
    syncing = false;
    if (repeatSync) {
      repeatSync = false;
      synchronize();
    }
  }
}

find("sync-now").onclick = synchronize;
window.addEventListener("offline", synchronize);
window.addEventListener("focus", synchronize);
setInterval(() => {
  if (!document.hidden) synchronize();
}, 30000);
synchronize();
