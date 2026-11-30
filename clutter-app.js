const STORAGE_KEY = "asheville-clutter-clear-v2";
const LEGACY_KEY = "asheville-clutter-clear-v1";
const PB_URL = "https://pocketbase-production-3bdd.up.railway.app";
const PB_COLLECTION = "tracker_data";
const CLUTTER_RECORD_ID = "yxsmakutx6w4akl";
const TRACKER_RECORD_ID = "daixq15tx1rljkk";
const TASK_SOURCE = "asheville-clutter-clear";
const pb = new PocketBase(PB_URL);

let pbRecordId = CLUTTER_RECORD_ID;
let data = {
  title: "Clutter Clear",
  items: []
};
let sentIds = {};
let sendInFlight = {};

function setSyncStatus(msg) {
  const el = document.getElementById("sync-status");
  if (el) el.textContent = msg;
}

function readLocal() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY) || localStorage.getItem(LEGACY_KEY);
    if (saved) return JSON.parse(saved);
  } catch (e) {}
  return null;
}

function writeLocal() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch (e) {}
}

function normalizeItems(items) {
  if (!Array.isArray(items)) return [];
  var seen = {};
  var max = 0;
  items.forEach(function (item) {
    var n = Number(item && item.id);
    if (n > max) max = n;
  });
  var next = max + 1;
  return items.map(function (item) {
    var id = Number(item && item.id);
    if (!id || !isFinite(id) || id < 1 || seen[id]) {
      id = next++;
    }
    seen[id] = true;
    return {
      id: id,
      name: (item && item.name) || "Unnamed item",
      location: (window.NCMoveLists && window.NCMoveLists.normalize)
        ? (window.NCMoveLists.normalize(item.location) || (item && item.location) || "")
        : ((item && item.location) || ""),
      notes: (item && item.notes) || "",
      completed: !!(item && item.completed),
      completedDate: (item && item.completedDate) || null
    };
  });
}


function hasDuplicateIds(items) {
  var seen = {};
  if (!Array.isArray(items)) return false;
  for (var i = 0; i < items.length; i++) {
    var id = Number(items[i] && items[i].id);
    if (!id || !isFinite(id) || id < 1 || seen[id]) return true;
    seen[id] = true;
  }
  return false;
}

function itemKey(item) {
  return (item.name || "").trim().toLowerCase() + "|" + (item.location || "").trim().toLowerCase();
}

function mergeLists(primary, secondary) {
  const map = new Map();
  (primary || []).concat(secondary || []).forEach(function (item) {
    const key = itemKey(item);
    if (!key.replace("|", "")) return;
    const prev = map.get(key);
    if (!prev) {
      map.set(key, Object.assign({}, item));
      return;
    }
    if (item.completed && !prev.completed) map.set(key, Object.assign({}, item));
  });
  return normalizeItems(Array.from(map.values()));
}

function clutterPayload() {
  return {
    app: "asheville-clutter-clear",
    title: data.title || "Clutter Clear",
    items: data.items || []
  };
}

async function findClutterRecord() {
  try {
    const record = await pb.collection(PB_COLLECTION).getOne(CLUTTER_RECORD_ID);
    if (record && record.state && record.state.app === "asheville-clutter-clear") return record;
  } catch (e) {}
  try {
    const records = await pb.collection(PB_COLLECTION).getList(1, 50, { sort: "-updated" });
    return (records.items || []).find(function (r) {
      return r.state && r.state.app === "asheville-clutter-clear";
    }) || null;
  } catch (e) {
    return null;
  }
}

async function save() {
  writeLocal();
  try {
    const payload = { state: clutterPayload() };
    if (pbRecordId) {
      await pb.collection(PB_COLLECTION).update(pbRecordId, payload);
    } else {
      const record = await pb.collection(PB_COLLECTION).create(payload);
      pbRecordId = record.id;
    }
    setSyncStatus("Synced just now");
  } catch (err) {
    console.warn("PocketBase save failed (data still saved on this device)", err);
    setSyncStatus("Saved on this device - cloud sync paused");
  }
}

async function load(fromRefresh) {
  var idsNeedSave = false;
  const local = readLocal();
  if (local && Array.isArray(local.items)) {
    idsNeedSave = idsNeedSave || hasDuplicateIds(local.items);
    data.title = local.title || data.title;
    data.items = normalizeItems(local.items);
  }
  try {
    const record = await findClutterRecord();
    if (record) {
      pbRecordId = record.id;
      const cloudRaw = (record.state && record.state.items) || [];
      idsNeedSave = idsNeedSave || hasDuplicateIds(cloudRaw);
      const cloudItems = normalizeItems(cloudRaw);
      const localItems = data.items || [];
      if (cloudItems.length === 0 && localItems.length > 0) {
        data.items = localItems;
        await save();
        setSyncStatus("Uploaded this device's list to the cloud");
      } else if (cloudItems.length > 0 && localItems.length > 0 && !fromRefresh) {
        data.title = (record.state && record.state.title) || data.title;
        data.items = mergeLists(cloudItems, localItems);
        await save();
        setSyncStatus("Merged phone and laptop lists");
      } else {
        data.title = (record.state && record.state.title) || data.title;
        data.items = cloudItems;
        if (idsNeedSave) {
          await save();
          setSyncStatus("Synced with cloud");
        } else {
          writeLocal();
          setSyncStatus("Synced with cloud");
        }
      }
    } else if (localItemsHaveData(local)) {
      await save();
      setSyncStatus("Uploaded this device's list to the cloud");
    } else {
      setSyncStatus("Cloud ready - no items yet");
    }
  } catch (err) {
    console.warn("PocketBase load failed, using this device", err);
    setSyncStatus("Offline - using this device's copy");
  }
  data.items = normalizeItems(data.items);
  render();
  refreshSentFromTracker();
}

function localItemsHaveData(local) {
  return !!(local && Array.isArray(local.items) && local.items.length);
}

function showToast(msg) {
  const t = document.getElementById("toast");
  t.textContent = msg;
  t.classList.add("show");
  setTimeout(function () { t.classList.remove("show"); }, 1600);
}

function addItem() {
  const nameInput = document.getElementById("new-name");
  const locInput = document.getElementById("new-location");
  const name = nameInput.value.trim();
  if (!name) {
    nameInput.focus();
    return;
  }
  const nextId = data.items.length ? Math.max.apply(null, data.items.map(function (i) { return i.id || 0; })) + 1 : 1;
  data.items.push({
    id: nextId,
    name: name,
    location: (window.NCMoveLists && window.NCMoveLists.normalize)
      ? window.NCMoveLists.normalize(locInput.value)
      : locInput.value.trim(),
    notes: "",
    completed: false,
    completedDate: null
  });
  nameInput.value = "";
  locInput.value = "";
  nameInput.focus();
  save();
  render();
}

document.getElementById("new-name").addEventListener("keydown", function (e) {
  if (e.key === "Enter") addItem();
});
if (window.NCMoveLists) {
  window.NCMoveLists.fillSelect(document.getElementById("new-location"), "", { placeholder: "Location" });
}

function toggleItem(id) {
  id = Number(id);
  const item = data.items.find(function (i) { return Number(i.id) === id; });
  if (!item) return;
  item.completed = !item.completed;
  item.completedDate = item.completed
    ? new Date().toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" })
    : null;
  save();
  render();
  if (isOnMyList(item.id)) syncDoneToTracker(item);
}

function clearList() {
  if (confirm("Clear the entire list?")) {
    data.items = [];
    save();
    render();
  }
}

function copyList() {
  const text = JSON.stringify(data, null, 2);
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(function () {
      showToast("List copied");
    }).catch(function () {
      fallbackCopy(text);
    });
  } else {
    fallbackCopy(text);
  }
}

function fallbackCopy(text) {
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.left = "-9999px";
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand("copy");
    showToast("List copied");
  } catch (e) {
    showToast("Copy failed");
  }
  document.body.removeChild(ta);
}

function importJSON() {
  const raw = document.getElementById("json-input").value.trim();
  if (!raw) {
    alert("Paste some JSON first.");
    return;
  }
  try {
    const parsed = JSON.parse(raw);
    let items = [];
    if (Array.isArray(parsed)) {
      items = parsed;
    } else if (parsed.items && Array.isArray(parsed.items)) {
      items = parsed.items;
      if (parsed.title) data.title = parsed.title;
    } else {
      alert("JSON needs an array of items (or an object with an items array).");
      return;
    }
    data.items = normalizeItems(items);
    document.getElementById("json-input").value = "";
    save();
    render();
    showToast("Imported");
  } catch (e) {
    alert("Could not read that JSON.");
  }
}

function printCompleted() {
  const completed = data.items.filter(function (i) { return i.completed; });
  if (completed.length === 0) {
    alert("No completed items yet.");
    return;
  }
  document.getElementById("print-date").textContent =
    "Printed " + new Date().toLocaleDateString("en-US", {
      weekday: "long", year: "numeric", month: "long", day: "numeric"
    });
  document.getElementById("print-title").textContent = data.title;
  document.getElementById("print-items").innerHTML = completed.map(function (item) {
    return '<div class="print-item"><strong>' +
      escapeHtml(item.name) + '</strong>' +
      (item.location ? " \u2014 " + escapeHtml(item.location) : "") +
      '<br><span style="font-size:0.9rem; color:#555;">Cleared: ' +
      (item.completedDate || "\u2014") + '</span></div>';
  }).join("");
  window.print();
}

function updateSentCounter() {
  const el = document.getElementById("sent-counter");
  if (!el) return;
  const n = sentCountFromCache();
  el.textContent = n === 1 ? "1 sent to my list" : n + " sent to my list";
}

function render() {
  const list = document.getElementById("item-list");
  const total = data.items.length;
  const done = data.items.filter(function (i) { return isItemDone(i); }).length;
  const pct = total === 0 ? 0 : Math.round((done / total) * 100);
  document.getElementById("progress-fill").style.width = pct + "%";
  document.getElementById("progress-text").textContent = done + " of " + total + " cleared";
  updateSentCounter();
  if (total === 0) {
    list.innerHTML = '<li class="empty">No items yet. Add one above.</li>';
    return;
  }
  list.innerHTML = data.items.map(function (item) {
    var onList = isOnMyList(item.id);
    var itemDone = isItemDone(item);
    var sending = !!sendInFlight[String(item.id)];
    var action;
    if (onList) {
      action = '<span class="on-my-list">On my list</span>';
    } else if (sending) {
      action = '<button type="button" class="send-to-list" disabled>Sending…</button>';
    } else {
      action = '<button type="button" class="send-to-list" onclick="sendItemToMyList(' + item.id + ')">Send to my list</button>';
    }
    var classes = "item";
    if (itemDone) classes += " completed";
    if (onList) classes += " on-list";
    if (itemDone || onList) classes += " dimmed";
    return '<li class="' + classes + '">' +
      '<button type="button" class="done-toggle' + (itemDone ? " is-done" : "") + '" aria-pressed="' + (itemDone ? "true" : "false") + '" onclick="toggleItem(' + item.id + ')">Done</button>' +
      '<div class="item-main"><div class="item-name">' + escapeHtml(item.name) + '</div>' +
      '<div class="item-meta">' +
      (item.location ? escapeHtml(item.location) : "") +
      (itemDone && item.completedDate ? " \u2022 Cleared " + item.completedDate : "") +
      '</div></div>' + action + '</li>';
  }).join("");
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "\u0026amp;")
    .replace(/</g, "\u0026lt;")
    .replace(/>/g, "\u0026gt;")
    .replace(/"/g, "\u0026quot;");
}

// --- send-to-list helpers (pure) ---
function collectTrackerUsedIds(state) {
  const used = {};
  function add(id) {
    if (id !== undefined && id !== null && id !== "") used[String(id)] = true;
  }
  ((state && state.categories) || []).forEach(function (cat) {
    (cat && cat.tasks || []).forEach(function (task) { add(task && task.id); });
  });
  ((state && state.archive) || []).forEach(function (item) { add(item && item.id); });
  return used;
}

function newTrackerTaskId(used) {
  used = used || {};
  let id = Date.now();
  while (used[String(id)]) id += 1;
  used[String(id)] = true;
  return id;
}

function findSentSourceItemIds(state) {
  const ids = {};
  function scan(tasks) {
    (tasks || []).forEach(function (task) {
      if (task && task.source === TASK_SOURCE && task.sourceItemId !== undefined && task.sourceItemId !== null && task.sourceItemId !== "") {
        ids[String(task.sourceItemId)] = true;
      }
    });
  }
  ((state && state.categories) || []).forEach(function (cat) {
    scan(cat && cat.tasks);
  });
  scan((state && state.archive) || []);
  return ids;
}

function alreadyOnList(state, clutterItemId) {
  return !!findSentSourceItemIds(state)[String(clutterItemId)];
}

function isOnMyList(clutterItemId) {
  return !!sentIds[String(clutterItemId)];
}

function countSentToTracker(state) {
  return Object.keys(findSentSourceItemIds(state)).length;
}

function sentCountFromCache() {
  return Object.keys(sentIds).length;
}

function isItemDone(item) {
  return !!(item && (item.completed || item.done));
}

function setDoneOnTrackerState(state, clutterItemId, done) {
  if (!state || !Array.isArray(state.categories)) {
    return { ok: false, found: false, message: "Couldn't update the master list right now. Your Clutter Clear change was still saved.", state: null };
  }
  const next = JSON.parse(JSON.stringify(state));
  var found = 0;
  function apply(tasks) {
    (tasks || []).forEach(function (task) {
      if (task && task.source === TASK_SOURCE && task.sourceItemId !== undefined && task.sourceItemId !== null && task.sourceItemId !== "" && String(task.sourceItemId) === String(clutterItemId)) {
        task.done = !!done;
        found += 1;
      }
    });
  }
  (next.categories || []).forEach(function (cat) { apply(cat && cat.tasks); });
  apply(next.archive);
  if (!found) {
    return { ok: true, found: false, message: "Not on the master list yet", state: next };
  }
  return { ok: true, found: true, state: next };
}

function categorySendScore(name) {
  const n = String(name || "").toLowerCase();
  if (/clutter|declutter/.test(n)) return 3;
  if (/\bclear\b/.test(n)) return 2;
  if (/prep/.test(n)) return 1;
  return 0;
}

function pickSendCategoryIndex(state) {
  const cats = (state && state.categories) || [];
  if (!cats.length) return -1;
  let bestIdx = 0;
  let bestScore = -1;
  cats.forEach(function (cat, i) {
    const score = categorySendScore(cat && cat.name);
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  });
  return bestIdx;
}

function buildSentTaskName(item) {
  const name = String((item && item.name) || "Unnamed item").trim() || "Unnamed item";
  const location = String((item && item.location) || "").trim();
  return location ? name + " (" + location + ")" : name;
}

function appendItemToTrackerState(state, item) {
  if (!item) {
    return { ok: false, already: false, message: "That item is no longer on this list. Nothing was sent.", state: null };
  }
  if (!state || !Array.isArray(state.categories) || state.categories.length === 0) {
    return { ok: false, already: false, message: "Task Tracker doesn't have a list to add this to yet. Nothing was sent.", state: null };
  }
  const next = JSON.parse(JSON.stringify(state));
  if (alreadyOnList(next, item.id)) {
    return { ok: true, already: true, message: "Already on your list", state: next };
  }
  const catIndex = pickSendCategoryIndex(next);
  if (catIndex < 0) {
    return { ok: false, already: false, message: "Task Tracker doesn't have a list to add this to yet. Nothing was sent.", state: null };
  }
  const cat = next.categories[catIndex];
  if (!Array.isArray(cat.tasks)) cat.tasks = [];
  const used = collectTrackerUsedIds(next);
  const task = {
    id: newTrackerTaskId(used),
    name: buildSentTaskName(item),
    due: "",
    abc: "C",
    notes: (item.location ? "From Clutter Clear — " + item.location : "From Clutter Clear"),
    source: TASK_SOURCE,
    sourceItemId: item.id,
    done: isItemDone(item)
  };
  cat.tasks.push(task);
  return { ok: true, already: false, message: "Sent to your list", state: next, categoryName: cat.name, task: task };
}

async function refreshSentFromTracker() {
  try {
    const record = await pb.collection(PB_COLLECTION).getOne(TRACKER_RECORD_ID);
    sentIds = findSentSourceItemIds(record && record.state);
    render();
  } catch (err) {
    console.warn("Could not check Task Tracker for sent items", err);
  }
}

async function sendItemToMyList(itemId) {
  itemId = Number(itemId);
  const key = String(itemId);
  if (sendInFlight[key] || isOnMyList(itemId)) return;
  const item = data.items.find(function (i) { return Number(i.id) === itemId; });
  if (!item) {
    alert("That item is no longer on this list. Nothing was sent.");
    return;
  }
  sendInFlight[key] = true;
  render();
  try {
    const first = await pb.collection(PB_COLLECTION).getOne(TRACKER_RECORD_ID);
    if (!first || !first.state || !Array.isArray(first.state.categories)) {
      alert("Couldn't reach Task Tracker right now. Nothing was sent. Please try again.");
      return;
    }
    let result = appendItemToTrackerState(first.state, item);
    if (result.already) {
      sentIds[key] = true;
      showToast("Already on your list");
      return;
    }
    if (!result.ok) {
      alert(result.message || "Couldn't send that item right now. Nothing was sent.");
      return;
    }
    const fresh = await pb.collection(PB_COLLECTION).getOne(TRACKER_RECORD_ID);
    if (!fresh || fresh.updated !== first.updated) {
      if (fresh && fresh.state && alreadyOnList(fresh.state, item.id)) {
        sentIds[key] = true;
        showToast("Already on your list");
        return;
      }
      alert("Task Tracker was just updated somewhere else. Nothing was sent. Please try again.");
      if (fresh && fresh.state) sentIds = Object.assign(sentIds, findSentSourceItemIds(fresh.state));
      return;
    }
    await pb.collection(PB_COLLECTION).update(TRACKER_RECORD_ID, { state: result.state });
    sentIds[key] = true;
    showToast("Sent to your list");
  } catch (err) {
    console.warn("Send to Task Tracker failed", err);
    alert("Couldn't send that item right now. Nothing was sent. Please try again.");
  } finally {
    delete sendInFlight[key];
    render();
  }
}

async function syncDoneToTracker(item) {
  if (!item) return;
  try {
    const first = await pb.collection(PB_COLLECTION).getOne(TRACKER_RECORD_ID);
    if (!first || !first.state) return;
    const result = setDoneOnTrackerState(first.state, item.id, isItemDone(item));
    if (!result.ok) {
      alert(result.message || "Couldn't update the master list right now. Your Clutter Clear change was still saved.");
      return;
    }
    if (!result.found) return;
    const fresh = await pb.collection(PB_COLLECTION).getOne(TRACKER_RECORD_ID);
    if (!fresh || fresh.updated !== first.updated) {
      alert("Task Tracker was just updated somewhere else. Your Clutter Clear change was still saved. Please tap Done again to update the master list.");
      if (fresh && fresh.state) sentIds = Object.assign(sentIds, findSentSourceItemIds(fresh.state));
      render();
      return;
    }
    await pb.collection(PB_COLLECTION).update(TRACKER_RECORD_ID, { state: result.state });
  } catch (err) {
    console.warn("Could not update done flag on Task Tracker", err);
    alert("Couldn't update the master list right now. Your Clutter Clear change was still saved.");
  }
}
// --- end send-to-list helpers ---


document.addEventListener("visibilitychange", function () {
  if (document.visibilityState === "visible") load(true);
});

load(false);
if (window.NCMoveLists) {
  window.NCMoveLists.fillSelect(document.getElementById("new-location"), "", { placeholder: "Location" });
}
