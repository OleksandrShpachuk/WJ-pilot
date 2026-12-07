"use strict";

const find = id => document.getElementById(id);
const key = "weld-journal:26118/01:sync-v1";
const LEGACY = "26118-01";
const stateKey = project => project === LEGACY ? key : "weld-journal:" + project + ":sync-v2";
const catalogKey = key + ":catalog";
const journal = find("journal");
const checks = new Map();
let project = LEGACY;
let catalog = {[LEGACY]: legacyWelds};
let welds = legacyWelds;
let template = null;
try {
  Object.assign(catalog, JSON.parse(localStorage.getItem(catalogKey) || "{}"));
} catch {
  // The legacy journal remains available if the cached catalog cannot be read.
}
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
    state = JSON.parse(localStorage.getItem(stateKey(project)) || '{"records":{},"pending":[]}');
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
function showCatalog() {
  journal.replaceChildren(...Object.keys(catalog).sort().map(id => new Option(id, id)));
  journal.value = project;
}

function showJournal(id) {
  project = id;
  welds = catalog[id];
  records = {};
  state = {records: {}, pending: []};
  load();
  checks.clear();
  rows.clear();
  const list = find("welds");
  list.replaceChildren();
  for (const {id} of welds) {
    const row = document.createElement("label");
    row.className = "weld";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.setAttribute("aria-label", id);
    checkbox.addEventListener("change", update);
    const detail = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = id;
    const values = document.createElement("small");
    detail.append(title, values);
    const badge = document.createElement("span");
    row.append(checkbox, detail, badge);
    list.append(row);
    checks.set(id, checkbox);
    rows.set(id, {badge, values});
  }
  update();
}

journal.onchange = () => {
  find("feedback").textContent = "";
  showJournal(journal.value);
  synchronize();
};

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
  const matches = template && template.project === project && sameWelds(welds, template.welds);
  find("export").disabled = done === 0 || !matches || state.pending.length > 0;
  find("register").disabled = !template || !config || !navigator.onLine || Boolean(catalog[template.project]);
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
    localStorage.setItem(stateKey(project), JSON.stringify(next));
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

find("template").onchange = async event => {
  const file = event.currentTarget.files[0];
  const status = find("template-status");
  template = null;
  update();
  status.textContent = "";
  if (!file) return;
  try {
    const parsed = await inspectWorkbook(file);
    if (find("template").files[0] !== file) return;
    if (catalog[parsed.project] && !sameWelds(catalog[parsed.project], parsed.welds)) {
      throw new Error("Список швов отличается от зарегистрированного журнала.");
    }
    template = parsed;
    if (catalog[parsed.project]) {
      showJournal(parsed.project);
      showCatalog();
    }
    status.textContent = parsed.project + " · " + parsed.welds.length + " швов";
  } catch (error) {
    if (find("template").files[0] === file) status.textContent = error.message;
  }
  update();
};

find("register").onclick = async () => {
  const selectedTemplate = template;
  const status = find("template-status");
  if (!config || !selectedTemplate) return;
  find("register").disabled = true;
  try {
    const result = await requestJournal(config, selectedTemplate.project, [], selectedTemplate.welds);
    saveCatalog(result);
    if (!catalog[selectedTemplate.project]) throw new Error("Обновите развёртывание Apps Script.");
    showCatalog();
    if (template === selectedTemplate) {
      journal.value = selectedTemplate.project;
      showJournal(selectedTemplate.project);
      status.textContent = selectedTemplate.project + " добавлен в общий список.";
    }
    synchronize();
  } catch (error) {
    status.textContent = error.message;
  }
  update();
};

find("export").onclick = async () => {
  if (!load() || state.pending.length || template?.project !== project ||
      !sameWelds(welds, template.welds)) return;
  try {
    const url = URL.createObjectURL(workbookFor(records, template));
    const link = document.createElement("a");
    link.href = url;
    link.download = project + "-WJ-filled.xlsx";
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
  update();
}

window.addEventListener("online", () => {
  connection();
  synchronize();
});
window.addEventListener("offline", connection);
window.addEventListener("storage", event => {
  if (event.key === stateKey(project) || event.key === null) {
    load();
    update();
  }
});

showCatalog();
showJournal(project);
connection();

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
    update();
    event.currentTarget.reset();
    synchronize();
  } catch {
    find("sync-status").textContent = "Не удалось сохранить подключение в браузере.";
  }
};

async function requestJournal(connection, id, changes, register) {
  const response = await fetch(connection.url, {
    method: "POST",
    body: JSON.stringify({project: id, key: connection.secret, changes, register}),
    cache: "no-store",
    signal: AbortSignal.timeout(25000)
  });
  if (!response.ok) throw new Error("Сервер недоступен.");
  const result = await response.json();
  if (result.error || !result.records || typeof result.records !== "object") {
    throw new Error(result.error || "Ответ сервера не распознан.");
  }
  return result;
}

function saveCatalog(result) {
  if (!Array.isArray(result.journals)) return;
  for (const item of result.journals) catalog[item.project] = item.welds;
  const { [LEGACY]: legacy, ...registered } = catalog;
  localStorage.setItem(catalogKey, JSON.stringify(registered));
  showCatalog();
}

function stored(id) {
  return JSON.parse(localStorage.getItem(stateKey(id)) || '{"records":{},"pending":[]}');
}

async function synchronize() {
  const status = find("sync-status");
  if (syncing) {
    repeatSync = true;
    return;
  }
  if (!config || !navigator.onLine || !load()) {
    status.textContent = !config ? "Синхронизация не настроена." :
      "Синхронизация ожидает подключения. В очереди журнала: " + state.pending.length;
    return;
  }
  syncing = true;
  const active = project;
  try {
    const connection = config;
    const queued = Object.keys(catalog).filter(id => id !== active && stored(id).pending.length);
    status.textContent = "Синхронизация…";
    for (const id of [active, ...queued]) {
      const batch = stored(id).pending.slice(0, 200);
      const result = await requestJournal(connection, id, batch);
      if (config !== connection) return;
      const acknowledged = new Set(batch.map(item => item.operation));
      const remaining = stored(id).pending.filter(item => !acknowledged.has(item.operation));
      localStorage.setItem(stateKey(id), JSON.stringify({records: result.records, pending: remaining}));
      saveCatalog(result);
      repeatSync ||= remaining.length > 0;
    }
    load();
    update();
    status.textContent = "Синхронизировано в " + new Date().toLocaleTimeString("ru-RU", {hour: "2-digit", minute: "2-digit"});
  } catch (error) {
    status.textContent = "Синхронизация не завершена. " + error.message;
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
