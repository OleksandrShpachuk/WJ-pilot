"use strict";

(() => {
  const panel = find("map-panel");
  const fileInput = find("map-file");
  const status = find("map-status");
  const viewer = find("map-viewer");
  const pages = find("map-pages");
  const renderStatus = find("map-render-status");
  const download = find("map-download");
  const root = new URL("./vendor/pdfjs-5.6.205/", document.baseURI).href;
  const pdfModule = root + "pdf.min.mjs";
  const pdfWorker = root + "pdf.worker.min.mjs";
  let dbPromise;
  let generation = 0;
  let selectedKey = null;
  let current = null;
  let canUpload = false;
  let rendererReady = false;
  let currentPdf;
  let zoom = 1;
  let renderQueue = Promise.resolve();
  let objectUrl;

  function database() {
    if (!dbPromise) dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open("weld-journal-maps", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("maps");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return dbPromise;
  }

  async function cacheMap(key, value) {
    const db = await database();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("maps", value === undefined ? "readonly" : "readwrite");
      const maps = tx.objectStore("maps");
      const request = value === undefined ? maps.get(key) :
        value === null ? maps.delete(key) : maps.put(value, key);
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
    });
  }

  async function prepareRenderer() {
    const pdfjs = await import(pdfModule);
    pdfjs.GlobalWorkerOptions.workerSrc = pdfWorker;
    return pdfjs;
  }

  async function mapRequest(connection, id, fields) {
    const response = await fetch(connection.url, {
      method: "POST",
      body: JSON.stringify({key: connection.secret, project: id, ...fields}),
      cache: "no-store",
      signal: AbortSignal.timeout(30000)
    });
    if (!response.ok) throw new Error("Сервер карты недоступен.");
    const result = await response.json();
    if (result.error) throw new Error(result.error);
    if (!Object.hasOwn(result, "map")) throw new Error("Обновите Apps Script для работы с картой.");
    return result.map;
  }

  function showMap(message = "") {
    find("map-open").disabled = !current;
    find("map-upload-panel").hidden = !project || archived.has(project);
    find("map-upload").disabled = !canUpload || !fileInput.files.length || !navigator.onLine || archived.has(project);
    status.textContent = message || (current
      ? current.name + (rendererReady ? " · PDF и просмотрщик загружены" : " · PDF сохранён на устройстве")
      : "Карта не прикреплена.");
  }

  async function refreshMap() {
    const sequence = ++generation;
    const id = project;
    const connection = config;
    panel.hidden = !id;
    const key = id && connection ? JSON.stringify([connection.url, id]) : null;
    if (key !== selectedKey) {
      selectedKey = key;
      fileInput.value = "";
      if (viewer.open) viewer.close();
    }
    current = null;
    canUpload = false;
    rendererReady = false;
    showMap(id ? "Загрузка карты…" : "");
    if (!key) {
      showMap("Подключите синхронизацию, чтобы загрузить карту.");
      return;
    }
    try {
      let saved = await cacheMap(key);
      if (sequence !== generation) return;
      current = saved;
      if (saved) {
        const ready = Boolean(await prepareRenderer().catch(() => false));
        if (sequence !== generation) return;
        rendererReady = ready;
        showMap();
      }
      if (!navigator.onLine) {
        if (!saved) showMap("Карта ещё не загружена на это устройство.");
        return;
      }
      const map = await mapRequest(connection, id, {mapAction: "get", revision: saved?.revision});
      if (sequence !== generation) return;
      if (map?.data) {
        saved = {
          name: map.name, revision: map.revision,
          file: new Blob([Uint8Array.from(atob(map.data), char => char.charCodeAt(0))], {type: "application/pdf"})
        };
        await cacheMap(key, saved);
      } else if (!map && saved) {
        saved = null;
        await cacheMap(key, null);
      } else if (map && saved) {
        saved = {...saved, name: map.name};
        await cacheMap(key, saved);
      }
      if (sequence !== generation) return;
      current = saved;
      const ready = saved ? Boolean(await prepareRenderer().catch(() => false)) : false;
      if (sequence !== generation) return;
      rendererReady = ready;
      canUpload = true;
      showMap();
    } catch (error) {
      if (sequence === generation) showMap(current ? current.name + " · " + error.message : error.message);
    }
  }

  fileInput.onchange = () => showMap();
  find("map-upload").onclick = async () => {
    const file = fileInput.files[0];
    const id = project;
    const connection = config;
    const previousRevision = current?.revision ?? null;
    if (!canUpload || !file || !connection || !id || archived.has(id)) return;
    if (!/\.pdf$/i.test(file.name) || file.name.length > 150 || file.size > 5 * 1024 * 1024 ||
        await file.slice(0, 5).text() !== "%PDF-") {
      showMap("Выберите корректный PDF размером до 5 МБ.");
      return;
    }
    if (project !== id || config !== connection || fileInput.files[0] !== file || !canUpload) return;
    const sequence = ++generation;
    canUpload = false;
    showMap("Отправка PDF…");
    try {
      const data = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(",", 2)[1]);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      });
      const map = await mapRequest(connection, id, {
        mapAction: "put", name: file.name, data, expectedRevision: previousRevision
      });
      if (!map?.revision) throw new Error("Сервер не подтвердил загрузку.");
      await cacheMap(JSON.stringify([connection.url, id]), {file, ...map});
      if (generation === sequence) {
        fileInput.value = "";
        await refreshMap();
      }
    } catch (error) {
      if (generation === sequence) {
        canUpload = true;
        showMap(error.message);
      }
    }
  };

  function renderPages(pdf) {
    const scale = zoom;
    renderQueue = renderQueue.catch(() => {}).then(async () => {
      if (currentPdf !== pdf || !viewer.open || scale !== zoom) return;
      pages.replaceChildren();
      for (let index = 1; index <= pdf.numPages; index++) {
        const page = await pdf.getPage(index);
        if (currentPdf !== pdf || !viewer.open || scale !== zoom) return;
        const original = page.getViewport({scale: 1});
        const displayScale = Math.max(100, pages.clientWidth - 8) / original.width * scale;
        const density = Math.min(window.devicePixelRatio || 1, 2);
        const rasterScale = Math.min(displayScale * density, Math.sqrt(10000000 / (original.width * original.height)));
        const viewport = page.getViewport({scale: rasterScale});
        const canvas = document.createElement("canvas");
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        canvas.style.width = Math.round(original.width * displayScale) + "px";
        pages.append(canvas);
        await page.render({canvas, viewport}).promise;
      }
      if (currentPdf === pdf && scale === zoom) renderStatus.textContent = "";
    }).catch(error => {
      console.error("Weld map rendering", error);
      if (currentPdf === pdf && viewer.open) renderStatus.textContent = "Ошибка отображения: " + (error?.message || String(error)) + ". Можно скачать файл.";
    });
  }

  find("map-open").onclick = async () => {
    const saved = current;
    if (!saved || viewer.open) return;
    zoom = 1;
    pages.replaceChildren();
    renderStatus.textContent = "Открытие карты…";
    objectUrl = URL.createObjectURL(saved.file);
    const openedUrl = objectUrl;
    download.href = objectUrl;
    download.download = saved.name;
    viewer.showModal();
    let stage = "загрузка библиотеки";
    try {
      const pdfjs = await prepareRenderer();
      stage = "открытие PDF / запуск worker";
      const pdf = await pdfjs.getDocument({
        data: await saved.file.arrayBuffer(), isEvalSupported: false, useSystemFonts: true,
        cMapUrl: root + "cmaps/", cMapPacked: true,
        standardFontDataUrl: root + "standard_fonts/",
        wasmUrl: root + "wasm/", iccUrl: root + "iccs/"
      }).promise;
      if (objectUrl !== openedUrl || !viewer.open) {
        await pdf.destroy();
        return;
      }
      currentPdf = pdf;
      renderPages(pdf);
    } catch (error) {
      console.error("Weld map PDF", stage, error);
      if (viewer.open && objectUrl === openedUrl) {
        renderStatus.textContent = "Ошибка (" + stage + "): " + (error?.message || String(error)) + ". PDF можно скачать.";
      }
    }
  };

  find("map-plus").onclick = () => { if (currentPdf && zoom < 8) { zoom *= 1.4; renderPages(currentPdf); } };
  find("map-minus").onclick = () => { if (currentPdf && zoom > 1) { zoom = Math.max(1, zoom / 1.4); renderPages(currentPdf); } };
  find("map-close").onclick = () => viewer.close();
  viewer.addEventListener("close", () => {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = null;
    const pdf = currentPdf;
    currentPdf = null;
    renderQueue.finally(() => pdf?.destroy()).catch(() => {});
    pages.replaceChildren();
  });
  window.addEventListener("weld-map-context", refreshMap);
  window.addEventListener("online", refreshMap);
  find("sync-now").addEventListener("click", refreshMap);
  refreshMap();
})();
