function doPost(event) {
  const lock = LockService.getScriptLock();
  try {
    const body = JSON.parse(event.postData.contents);
    const props = PropertiesService.getScriptProperties();
    const key = props.getProperty("PAIR_KEY");
    if (!key || body.key !== key || !isProject_(body.project)) {
      return result_({error: "Проверьте адрес и ключ подключения."});
    }
    if (body.mapAction !== undefined) return previousPost_(event);
    const changes = body.changes;
    if (!Array.isArray(changes) || changes.length > 200 ||
        (body.archived !== undefined && typeof body.archived !== "boolean") ||
        (body.register && !validWelds_(body.register))) {
      return result_({error: "Некорректные данные синхронизации."});
    }
    lock.waitLock(10000);
    const book = SpreadsheetApp.openById(props.getProperty("BOOK_ID"));
    const name = body.project === LEGACY ? PREFIX : PREFIX + "-" + body.project;
    let sheet = book.getSheetByName(name);
    const legacy = [...WELDS].map((id, i) => ({id, row: i + 13}));
    const saved = sheet && sheet.getRange("D1").getValue();
    let known = saved ? JSON.parse(saved) : body.project === LEGACY ? legacy : body.register;
    if (body.previous !== undefined) {
      if (!sheet || !body.register || changes.length || body.archived !== undefined ||
          props.getProperty("ARCHIVED_" + body.project) === "1" ||
          !validWelds_(body.previous) || !validWelds_(known)) {
        return result_({error: "Проверьте журнал и синхронизируйте его."});
      }
      const matches = list => list.length === known.length &&
        known.every(({id,row}, i) => list[i].id === id && list[i].row === row);
      const incoming = new Set(body.register.map(item => item.id));
      if ((!matches(body.previous) && !matches(body.register)) || known.some(w => !incoming.has(w.id))) {
        return result_({error: "Список изменился. Синхронизируйте журнал и проверьте номера швов."});
      }
      const existing = new Map(known.map(w => [w.id, w]));
      known = body.register.map(({id, row}) => {
        const old = existing.get(id);
        return !old || old.added ? {id, row, added: true} : {id, row};
      });
      sheet.getRange("D1").setValue(JSON.stringify(known));
      SpreadsheetApp.flush();
    }
    if (!known || (!sheet && body.archived !== undefined) || (body.register && (known.length !== body.register.length ||
        known.some(({id, row}, i) => id !== body.register[i].id || row !== body.register[i].row)))) {
      return result_({error: "Журнал не найден или в этом номере уже зарегистрирован другой список швов."});
    }
    const ids = new Set(known.map(item => item.id));
    if (changes.some(change => !validChange_(change, ids))) {
      return result_({error: "Некорректные записи журнала."});
    }
    if (!sheet) {
      sheet = book.insertSheet(name);
      sheet.appendRow(["Operation", "Weld", "Values", JSON.stringify(known)]);
      SpreadsheetApp.flush();
    }
    const count = sheet.getLastRow() - 1;
    const history = count ? sheet.getRange(2, 1, count, 3).getValues() : [];
    const seen = new Set(history.map(row => row[0]));
    const records = {};
    for (const [, weld, values] of history) records[weld] = JSON.parse(values);
    const additions = [];
    for (const {operation, weld, stamp, date} of changes) {
      if (seen.has(operation)) continue;
      seen.add(operation);
      records[weld] = {stamp, date};
      additions.push([operation, weld, JSON.stringify(records[weld])]);
    }
    if (additions.length) {
      sheet.getRange(count + 2, 1, additions.length, 3).setValues(additions);
      SpreadsheetApp.flush();
    }
    const journals = book.getSheets().map(item => item.getName())
      .filter(name => name.startsWith(PREFIX + "-"))
      .map(name => ({
        project: name.slice(PREFIX.length + 1),
        welds: JSON.parse(book.getSheetByName(name).getRange("D1").getValue())
      }));
    const pilot = book.getSheetByName(PREFIX)?.getRange("D1").getValue();
    if (pilot) journals.push({project: LEGACY, welds: JSON.parse(pilot)});
    const archiveKey = "ARCHIVED_" + body.project;
    if (body.archived === true) props.setProperty(archiveKey, "1");
    if (body.archived === false) props.deleteProperty(archiveKey);
    const settings = props.getProperties();
    const archived = [LEGACY, ...journals.map(item => item.project)]
      .filter(id => settings["ARCHIVED_" + id] === "1");
    return result_({records, journals, archived, revisionSupported: true});
  } catch (error) {
    console.error(error.message);
    return result_({error: "Сервер не смог сохранить или прочитать записи."});
  } finally {
    if (lock.hasLock()) lock.releaseLock();
  }
}


