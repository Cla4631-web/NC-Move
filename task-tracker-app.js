/* NC Move Task Tracker
   Owns record daixq15tx1rljkk in tracker_data.
   Never reads "most recently updated". Never creates a new record.
   Never writes to PocketBase on page load — only when something actually changes.
*/
const PB_URL = window.NC_MOVE_PB_URL || "https://pocketbase-production-3bdd.up.railway.app";
const PB_COLLECTION = "tracker_data";
const TRACKER_RECORD_ID = "daixq15tx1rljkk";
const APP_NAME = "nc-move-task-tracker";
const STORAGE_KEY = "ncMoveTracker_v5";
const PREVIEW_MODE = (typeof window !== "undefined" && window.NC_MOVE_PREVIEW_MODE === true);
const PREVIEW_STORAGE_KEY = "ncMoveTracker_shipping_preview_v1";
const pb = new PocketBase(PB_URL);

let categories = [];
let archive = [];
let overallTargetDate = "";
let bufferDays = 14;
let extraState = {};
let lastLoadedUpdated = null;
let lastLoadedPayload = null;
let dirty = false;
let saveInFlight = false;
let syncMessage = "";

function setSyncStatus(msg) {
  syncMessage = msg || "";
  const el = document.getElementById("sync-status");
  if (el) el.textContent = syncMessage ? " • " + syncMessage : "";
}

function isTyping() {
  const el = document.activeElement;
  if (!el) return false;
  const tag = (el.tagName || "").toLowerCase();
  return tag === "input" || tag === "textarea" || tag === "select" || el.isContentEditable;
}

function deepClone(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

function currentState() {
  const state = Object.assign({}, extraState, {
    app: APP_NAME,
    categories: categories,
    archive: archive,
    overallTargetDate: overallTargetDate,
    bufferDays: bufferDays
  });
  return state;
}

function applyState(data) {
  const src = data && typeof data === "object" ? data : {};
  extraState = Object.assign({}, src);
  delete extraState.app;
  delete extraState.categories;
  delete extraState.archive;
  delete extraState.overallTargetDate;
  delete extraState.bufferDays;
  categories = Array.isArray(src.categories) ? src.categories : [];
  archive = Array.isArray(src.archive) ? src.archive : [];
  overallTargetDate = src.overallTargetDate || "";
  bufferDays = src.bufferDays !== undefined ? src.bufferDays : 14;
  categories.forEach(function (cat) {
    if (!Array.isArray(cat.tasks)) cat.tasks = [];
  });
}

function collectUsedIds() {
  const used = new Set();
  function add(id) {
    if (id !== undefined && id !== null && id !== "") used.add(String(id));
  }
  function addTaskAndSteps(task) {
    add(task && task.id);
    if (task && Array.isArray(task.steps)) {
      task.steps.forEach(function (step) { add(step && step.id); });
    }
  }
  categories.forEach(function (cat) {
    (cat.tasks || []).forEach(addTaskAndSteps);
  });
  archive.forEach(addTaskAndSteps);
  return used;
}

function newStableId(used) {
  let id = Date.now();
  while (used.has(String(id))) id += 1;
  used.add(String(id));
  return id;
}

function taskMatchKey(task) {
  return String((task && task.name) || "").trim() + "\0" + String((task && task.due) || "");
}

function reuseIdsFromLocal(localData) {
  if (!localData || !Array.isArray(localData.categories)) return;
  const localByCat = {};
  localData.categories.forEach(function (cat) {
    const name = (cat && cat.name) || "";
    localByCat[name] = localByCat[name] || [];
    (cat.tasks || []).forEach(function (task) {
      if (task && task.id !== undefined && task.id !== null && task.id !== "") {
        localByCat[name].push(task);
      }
    });
  });
  const used = collectUsedIds();
  categories.forEach(function (cat) {
    const pool = (localByCat[cat.name] || []).slice();
    (cat.tasks || []).forEach(function (task) {
      if (!task || (task.id !== undefined && task.id !== null && task.id !== "")) return;
      const key = taskMatchKey(task);
      const idx = pool.findIndex(function (t) { return taskMatchKey(t) === key && !used.has(String(t.id)); });
      if (idx !== -1) {
        task.id = pool[idx].id;
        used.add(String(task.id));
        pool.splice(idx, 1);
      }
    });
  });
  if (Array.isArray(localData.archive)) {
    const pool = localData.archive.filter(function (item) {
      return item && item.id !== undefined && item.id !== null && item.id !== "";
    }).slice();
    archive.forEach(function (item) {
      if (!item || (item.id !== undefined && item.id !== null && item.id !== "")) return;
      const key = String(item.name || "") + "\0" + String(item.archivedDate || "");
      const idx = pool.findIndex(function (t) {
        return String(t.name || "") + "\0" + String(t.archivedDate || "") === key && !used.has(String(t.id));
      });
      if (idx !== -1) {
        item.id = pool[idx].id;
        used.add(String(item.id));
        pool.splice(idx, 1);
      }
    });
  }
}

function ensureIds() {
  const used = collectUsedIds();
  categories.forEach(function (cat) {
    (cat.tasks || []).forEach(function (task) {
      if (!task) return;
      if (task.id === undefined || task.id === null || task.id === "") {
        task.id = newStableId(used);
      }
    });
  });
  archive.forEach(function (item) {
    if (!item) return;
    if (item.id === undefined || item.id === null || item.id === "") {
      item.id = newStableId(used);
    }
  });
}

function writeLocal() {
  try {
    localStorage.setItem(PREVIEW_MODE ? PREVIEW_STORAGE_KEY : STORAGE_KEY, JSON.stringify(currentState()));
  } catch (err) {
    console.warn("localStorage save failed", err);
  }
}

function readLocal() {
  try {
    const saved = localStorage.getItem(PREVIEW_MODE ? PREVIEW_STORAGE_KEY : STORAGE_KEY);
    if (saved) return JSON.parse(saved);
  } catch (err) {}
  return null;
}

function loadPreviewState() {
  const local = readLocal();
  const seed = (typeof window !== "undefined" && window.NC_MOVE_PREVIEW_SEED) ? window.NC_MOVE_PREVIEW_SEED : null;
  applyState(local || seed || {});
  ensureIds();
  lastLoadedUpdated = "preview";
  lastLoadedPayload = deepClone(currentState());
  dirty = false;
  setSyncStatus("Preview only — not your live list");
}

function snapshotLoaded(updated) {
  lastLoadedUpdated = updated || null;
  lastLoadedPayload = deepClone(currentState());
  dirty = false;
}

function sameJson(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function mergeValues(baseVal, oursVal, theirsVal, path, conflicts) {
  if (sameJson(oursVal, theirsVal)) return deepClone(oursVal);
  if (sameJson(oursVal, baseVal)) return deepClone(theirsVal);
  if (sameJson(theirsVal, baseVal)) return deepClone(oursVal);
  conflicts.push(path);
  return deepClone(theirsVal);
}

function indexByIdOrName(list, nameKey) {
  const byId = new Map();
  const byName = new Map();
  (list || []).forEach(function (item, i) {
    if (item && item.id !== undefined && item.id !== null && item.id !== "") {
      byId.set(String(item.id), { item: item, index: i });
    }
    const n = item && item[nameKey];
    if (n !== undefined && n !== null && !byName.has(String(n))) {
      byName.set(String(n), { item: item, index: i });
    }
  });
  return { byId: byId, byName: byName };
}

function findMatch(item, indexers, nameKey) {
  if (item && item.id !== undefined && item.id !== null && item.id !== "" && indexers.byId.has(String(item.id))) {
    return indexers.byId.get(String(item.id));
  }
  const n = item && item[nameKey];
  if (n !== undefined && n !== null && indexers.byName.has(String(n))) {
    return indexers.byName.get(String(n));
  }
  return null;
}

function mergeTaskLists(baseTasks, ourTasks, theirTasks, path, conflicts) {
  const baseIdx = indexByIdOrName(baseTasks, "name");
  const ourIdx = indexByIdOrName(ourTasks, "name");
  const theirIdx = indexByIdOrName(theirTasks, "name");
  const seenTheirs = new Set();
  const seenOurs = new Set();
  const merged = [];

  function mark(set, item, i) {
    set.add(item && item.id != null && item.id !== "" ? "id:" + item.id : "i:" + i);
  }

  (theirTasks || []).forEach(function (theirTask, i) {
    const baseMatch = findMatch(theirTask, baseIdx, "name");
    const ourMatch = findMatch(theirTask, ourIdx, "name") || (baseMatch ? findMatch(baseMatch.item, ourIdx, "name") : null);
    if (ourMatch) {
      merged.push(mergeObjects(baseMatch ? baseMatch.item : {}, ourMatch.item, theirTask, path + "/task", conflicts, ["id", "source"]));
      mark(seenTheirs, theirTask, i);
      mark(seenOurs, ourMatch.item, ourMatch.index);
    } else if (!baseMatch) {
      merged.push(deepClone(theirTask));
      mark(seenTheirs, theirTask, i);
    } else {
      // Present in base and theirs, missing from ours — we deleted it.
      // If theirs changed the task vs base, that's a conflict.
      if (!sameJson(normalizedTask(baseMatch.item), normalizedTask(theirTask))) {
        conflicts.push(path + "/task-deleted-but-changed-elsewhere");
      }
      mark(seenTheirs, theirTask, i);
    }
  });

  (ourTasks || []).forEach(function (ourTask, i) {
    const token = ourTask && ourTask.id != null && ourTask.id !== "" ? "id:" + ourTask.id : "i:" + i;
    if (seenOurs.has(token)) return;
    const baseMatch = findMatch(ourTask, baseIdx, "name");
    const theirMatch = findMatch(ourTask, theirIdx, "name") || (baseMatch ? findMatch(baseMatch.item, theirIdx, "name") : null);
    if (theirMatch) return;
    if (!baseMatch) {
      merged.push(deepClone(ourTask));
    } else if (!sameJson(normalizedTask(baseMatch.item), normalizedTask(ourTask))) {
      conflicts.push(path + "/task-changed-but-deleted-elsewhere");
    }
  });

  return merged;
}

function normalizedTask(task) {
  const copy = deepClone(task || {});
  return copy;
}

function mergeObjects(baseObj, oursObj, theirsObj, path, conflicts, preferKeep) {
  const keys = {};
  [baseObj, oursObj, theirsObj].forEach(function (obj) {
    Object.keys(obj || {}).forEach(function (k) { keys[k] = true; });
  });
  const out = {};
  Object.keys(keys).forEach(function (k) {
    if (k === "tasks") return;
    out[k] = mergeValues(
      baseObj ? baseObj[k] : undefined,
      oursObj ? oursObj[k] : undefined,
      theirsObj ? theirsObj[k] : undefined,
      path + "." + k,
      conflicts
    );
  });
  (preferKeep || []).forEach(function (k) {
    if (out[k] === undefined || out[k] === null || out[k] === "") {
      out[k] = (oursObj && oursObj[k] != null && oursObj[k] !== "") ? oursObj[k]
        : (theirsObj && theirsObj[k] != null && theirsObj[k] !== "") ? theirsObj[k]
        : (baseObj && baseObj[k]);
    }
  });
  return out;
}

function mergeArchives(baseArchive, ourArchive, theirArchive, conflicts) {
  if (sameJson(ourArchive, theirArchive)) return deepClone(ourArchive);
  if (sameJson(ourArchive, baseArchive)) return deepClone(theirArchive);
  if (sameJson(theirArchive, baseArchive)) return deepClone(ourArchive);
  // Both changed: keep all unique entries (append-only friendly).
  const out = [];
  const seen = new Set();
  function addAll(list) {
    (list || []).forEach(function (item) {
      const key = item && item.id != null && item.id !== ""
        ? "id:" + item.id
        : JSON.stringify({
            name: item && item.name,
            archivedDate: item && item.archivedDate,
            categoryName: item && item.categoryName,
            originalDue: item && item.originalDue
          });
      if (seen.has(key)) return;
      seen.add(key);
      out.push(deepClone(item));
    });
  }
  addAll(theirArchive);
  addAll(ourArchive);
  return out;
}

function tryMerge(baseState, ourState, theirState) {
  const conflicts = [];
  const merged = Object.assign({}, theirState, ourState, theirState);
  merged.app = APP_NAME;
  merged.overallTargetDate = mergeValues(baseState.overallTargetDate, ourState.overallTargetDate, theirState.overallTargetDate, "overallTargetDate", conflicts);
  merged.bufferDays = mergeValues(baseState.bufferDays, ourState.bufferDays, theirState.bufferDays, "bufferDays", conflicts);
  merged.archive = mergeArchives(baseState.archive, ourState.archive, theirState.archive, conflicts);

  const baseIdx = indexByIdOrName(baseState.categories, "name");
  const ourIdx = indexByIdOrName(ourState.categories, "name");
  const theirIdx = indexByIdOrName(theirState.categories, "name");
  const seenOurs = new Set();
  const categoriesMerged = [];

  (theirState.categories || []).forEach(function (theirCat) {
    const baseMatch = findMatch(theirCat, baseIdx, "name");
    const ourMatch = findMatch(theirCat, ourIdx, "name") || (baseMatch ? findMatch(baseMatch.item, ourIdx, "name") : null);
    if (ourMatch) {
      const cat = mergeObjects(baseMatch ? baseMatch.item : {}, ourMatch.item, theirCat, "category:" + (theirCat.name || ""), conflicts, ["id"]);
      cat.tasks = mergeTaskLists(
        baseMatch ? baseMatch.item.tasks : [],
        ourMatch.item.tasks || [],
        theirCat.tasks || [],
        "category:" + (theirCat.name || ""),
        conflicts
      );
      categoriesMerged.push(cat);
      seenOurs.add(ourMatch.index);
    } else if (!baseMatch) {
      categoriesMerged.push(deepClone(theirCat));
    } else if (!sameJson(baseMatch.item, theirCat)) {
      conflicts.push("category-deleted-but-changed-elsewhere:" + (theirCat.name || ""));
    }
  });

  (ourState.categories || []).forEach(function (ourCat, i) {
    if (seenOurs.has(i)) return;
    const baseMatch = findMatch(ourCat, baseIdx, "name");
    const theirMatch = findMatch(ourCat, theirIdx, "name") || (baseMatch ? findMatch(baseMatch.item, theirIdx, "name") : null);
    if (theirMatch) return;
    if (!baseMatch) {
      categoriesMerged.push(deepClone(ourCat));
    } else if (!sameJson(baseMatch.item, ourCat)) {
      conflicts.push("category-changed-but-deleted-elsewhere:" + (ourCat.name || ""));
    }
  });

  merged.categories = categoriesMerged;
  return { ok: conflicts.length === 0, conflicts: conflicts, state: merged };
}

async function getPinnedRecord() {
  if (PREVIEW_MODE) {
    throw new Error("Preview mode does not read or write the live Task Tracker record");
  }
  return await pb.collection(PB_COLLECTION).getOne(TRACKER_RECORD_ID);
}

async function loadFromCloud() {
  const record = await getPinnedRecord();
  applyState(record.state || {});
  const local = readLocal();
  reuseIdsFromLocal(local);
  ensureIds();
  writeLocal();
  snapshotLoaded(record.updated);
  setSyncStatus("Synced with cloud");
  return record;
}

async function loadData() {
  if (PREVIEW_MODE) {
    loadPreviewState();
    return;
  }
  try {
    await loadFromCloud();
    return;
  } catch (err) {
    console.warn("PocketBase load failed, falling back to localStorage", err);
  }
  const local = readLocal();
  if (local) {
    applyState(local);
    ensureIds();
    lastLoadedUpdated = null;
    lastLoadedPayload = deepClone(currentState());
    dirty = false;
    setSyncStatus("Offline — using this device's copy");
    return;
  }
  categories = [];
  archive = [];
  overallTargetDate = "";
  bufferDays = 14;
  extraState = {};
  lastLoadedUpdated = null;
  lastLoadedPayload = deepClone(currentState());
  dirty = false;
  setSyncStatus("Couldn't load the list from the cloud, and there's no copy on this device");
}

async function saveData() {
  ensureIds();
  writeLocal();
  dirty = true;
  if (saveInFlight) return;
  saveInFlight = true;
  try {
    await saveDataOnce();
  } finally {
    saveInFlight = false;
  }
}

async function saveDataOnce() {
  if (PREVIEW_MODE) {
    writeLocal();
    setSyncStatus("Preview only — saved on this device, not your live list");
    dirty = false;
    return;
  }
  const payload = currentState();
  let record;
  try {
    record = await getPinnedRecord();
  } catch (err) {
    console.warn("PocketBase save failed (data still saved on this device)", err);
    setSyncStatus("Saved on this device — cloud sync paused");
    return;
  }

  if (!lastLoadedUpdated || record.updated !== lastLoadedUpdated) {
    var merge;
    try {
      merge = tryMerge(lastLoadedPayload || {}, payload, record.state || {});
    } catch (mergeErr) {
      console.warn("Conflict merge failed", mergeErr);
      merge = { ok: false, conflicts: [String(mergeErr && mergeErr.message || mergeErr)], state: null };
    }
    if (merge.ok) {
      applyState(merge.state);
      ensureIds();
      writeLocal();
      lastLoadedUpdated = record.updated;
      lastLoadedPayload = deepClone(record.state || {});
      lastLoadedPayload.app = APP_NAME;
      renderAll();
      setSyncStatus("Updated from another device, then kept your change");
    } else {
      applyState(record.state || {});
      reuseIdsFromLocal({ categories: payload.categories, archive: payload.archive });
      ensureIds();
      writeLocal();
      snapshotLoaded(record.updated);
      renderAll();
      const message = "This list was updated on another device or tab. I loaded the latest version so nothing was overwritten. Please make your change again.";
      setSyncStatus("Loaded the latest version from the cloud");
      alert(message);
      return;
    }
  }

  try {
    const saved = await pb.collection(PB_COLLECTION).update(TRACKER_RECORD_ID, { state: currentState() });
    writeLocal();
    snapshotLoaded(saved && saved.updated ? saved.updated : (record && record.updated));
    setSyncStatus("Synced just now");
  } catch (err) {
    console.warn("PocketBase save failed (data still saved on this device)", err);
    setSyncStatus("Saved on this device — cloud sync paused");
  }
}

function updateOverallTarget() {
  const input = document.getElementById("overallTargetDate");
  if (input) {
    overallTargetDate = input.value;
    renderAll();
    saveData();
  }
}

function updateBufferDays() {
  const input = document.getElementById("bufferDays");
  if (input) {
    bufferDays = parseInt(input.value, 10) || 0;
    if (bufferDays < 0) bufferDays = 0;
    if (bufferDays > 90) bufferDays = 90;
    input.value = bufferDays;
    renderAll();
    saveData();
  }
}

const TRACKER_TIMEZONE = "America/Los_Angeles";

function calendarDateInZone(date, timeZone) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(date);
  const map = {};
  parts.forEach(function (p) {
    if (p.type !== "literal") map[p.type] = p.value;
  });
  return {
    year: parseInt(map.year, 10),
    month: parseInt(map.month, 10),
    day: parseInt(map.day, 10)
  };
}

function parseDueCalendarDate(due) {
  if (due === undefined || due === null || due === "") return null;
  const s = String(due).trim();
  const plain = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (plain) {
    return {
      year: parseInt(plain[1], 10),
      month: parseInt(plain[2], 10),
      day: parseInt(plain[3], 10)
    };
  }
  const instant = new Date(s);
  if (isNaN(instant.getTime())) return null;
  return calendarDateInZone(instant, TRACKER_TIMEZONE);
}

function todayCalendarDate(now) {
  return calendarDateInZone(now || new Date(), TRACKER_TIMEZONE);
}

function formatCalendarDate(d) {
  const pad = function (n) { return String(n).padStart(2, "0"); };
  return d.year + "-" + pad(d.month) + "-" + pad(d.day);
}

function addCalendarDays(d, days) {
  const utc = new Date(Date.UTC(d.year, d.month - 1, d.day));
  utc.setUTCDate(utc.getUTCDate() + (days || 0));
  return { year: utc.getUTCFullYear(), month: utc.getUTCMonth() + 1, day: utc.getUTCDate() };
}

function daysBetweenCalendar(from, to) {
  const a = Date.UTC(from.year, from.month - 1, from.day);
  const b = Date.UTC(to.year, to.month - 1, to.day);
  return Math.round((b - a) / 86400000);
}

// Days until the due date, plus the buffer. Negative means expired.
// Plain YYYY-MM-DD values are calendar dates in PST, not midnight UTC.
// ISO instants are converted to their America/Los_Angeles calendar date.
function daysLeftForTask(task, now) {
  const due = parseDueCalendarDate(task && task.due);
  if (!due) return null;
  return daysBetweenCalendar(todayCalendarDate(now), due) + (bufferDays || 0);
}

function sortTasks(tasks) {
  return tasks.sort(function (a, b) {
    const priorityOrder = { A: 1, B: 2, C: 3 };
    const prioA = priorityOrder[a.abc] || 4;
    const prioB = priorityOrder[b.abc] || 4;
    if (prioA !== prioB) return prioA - prioB;
    const dueA = parseDueCalendarDate(a.due);
    const dueB = parseDueCalendarDate(b.due);
    if (!dueA) return 1;
    if (!dueB) return -1;
    return daysBetweenCalendar(dueA, dueB);
  });
}

function sortCategoryTasks(catIndex) {
  if (categories[catIndex] && categories[catIndex].tasks) {
    categories[catIndex].tasks = sortTasks(categories[catIndex].tasks);
  }
}

function getTaskSummaryCounts(now) {
  let totalTasks = 0, urgentATasks = 0, expiredTasks = 0, worstScore = 0;
  categories.forEach(function (cat) {
    if (!cat.tasks) return;
    totalTasks += cat.tasks.length;
    cat.tasks.forEach(function (task) {
      const info = getTaskColorAndScore(task, now);
      if (info.label === "Expired") {
        expiredTasks++;
        if (info.score > worstScore) worstScore = info.score;
      }
      if (task.abc === "A") {
        if (info.score >= 60) urgentATasks++;
        if (info.score > worstScore) worstScore = info.score;
      }
    });
  });
  let urgencyText = "All clear", urgencyColor = "#16a34a";
  if (worstScore >= 75) { urgencyText = "High urgency"; urgencyColor = "#7c3aed"; }
  else if (worstScore >= 60) { urgencyText = "Needs attention"; urgencyColor = "#dc2626"; }
  else if (worstScore >= 40) { urgencyText = "Moderate"; urgencyColor = "#ea580c"; }
  let daysToTarget = null;
  if (overallTargetDate) {
    const target = parseDueCalendarDate(overallTargetDate);
    if (target) {
      const buffered = addCalendarDays(target, bufferDays || 0);
      daysToTarget = daysBetweenCalendar(todayCalendarDate(now), buffered);
    }
  }
  return {
    totalTasks: totalTasks,
    urgentATasks: urgentATasks,
    expiredTasks: expiredTasks,
    worstScore: worstScore,
    urgencyText: urgencyText,
    urgencyColor: urgencyColor,
    daysToTarget: daysToTarget
  };
}

function updateSummaryBar() {
  const bar = document.getElementById("summary-bar");
  if (!bar) return;
  const counts = getTaskSummaryCounts();
  const label = counts.daysToTarget === null
    ? ""
    : (counts.daysToTarget < 0 ? "Target passed" : counts.daysToTarget + " days to target (buffered)");
  const overallInfo = label
    ? '<div class="summary-item"><span style="color:#67e8f9; font-weight:700;">' + label + "</span></div>"
    : "";
  bar.innerHTML =
    '<div class="summary-item"><span class="summary-number">' + counts.totalTasks + '</span> <span class="summary-label">Active Tasks</span></div>' +
    '<div class="summary-item"><span class="summary-number" style="color:#7c3aed">' + counts.expiredTasks + '</span> <span class="summary-label">Expired</span></div>' +
    '<div class="summary-item"><span class="summary-number" style="color:#dc2626">' + counts.urgentATasks + '</span> <span class="summary-label">Urgent A Tasks</span></div>' +
    '<div class="summary-item"><span style="color:' + counts.urgencyColor + '; font-weight:700;">' + counts.urgencyText + '</span></div>' +
    overallInfo;
}

function getTaskColorAndScore(task, now) {
  const daysLeft = daysLeftForTask(task, now);
  if (daysLeft === null) return { color: "#64748b", score: 0, label: "No date" };
  if (daysLeft < 0) return { color: "#7c3aed", score: 100, label: "Expired" };
  if (daysLeft <= 7) return { color: "#dc2626", score: 80, label: daysLeft + " days" };
  if (daysLeft <= 14) return { color: "#ea580c", score: 55, label: daysLeft + " days" };
  if (daysLeft <= 30) return { color: "#ca8a04", score: 30, label: daysLeft + " days" };
  return { color: "#16a34a", score: 10, label: daysLeft + " days" };
}

function getCategoryColor(category) {
  if (!category.tasks || category.tasks.length === 0) return { color: "#475569", avgScore: 0 };
  let totalWeighted = 0, totalWeight = 0;
  category.tasks.forEach(function (task) {
    const info = getTaskColorAndScore(task);
    const weight = task.abc === "A" ? 3 : task.abc === "B" ? 2 : 1;
    totalWeighted += info.score * weight;
    totalWeight += weight;
  });
  const avg = totalWeight > 0 ? totalWeighted / totalWeight : 0;
  let color = "#16a34a";
  if (avg >= 75) color = "#7c3aed";
  else if (avg >= 60) color = "#dc2626";
  else if (avg >= 40) color = "#ea580c";
  else if (avg >= 20) color = "#ca8a04";
  return { color: color, avgScore: Math.round(avg) };
}

function getOverallColorAndStatus() {
  let timeScore = 0, daysToTarget = null;
  if (overallTargetDate) {
    const target = parseDueCalendarDate(overallTargetDate);
    if (target) {
      daysToTarget = daysBetweenCalendar(todayCalendarDate(), addCalendarDays(target, bufferDays || 0));
    }
    if (daysToTarget !== null) {
      if (daysToTarget < 0) timeScore = 100;
      else if (daysToTarget <= 30) timeScore = 80;
      else if (daysToTarget <= 90) timeScore = 55;
      else if (daysToTarget <= 180) timeScore = 30;
      else timeScore = 10;
    }
  }
  let catTotal = 0, catCount = 0;
  categories.forEach(function (cat) {
    const info = getCategoryColor(cat);
    if (cat.tasks && cat.tasks.length > 0) {
      catTotal += info.avgScore;
      catCount++;
    }
  });
  const avgCatScore = catCount > 0 ? catTotal / catCount : 0;
  const finalScore = overallTargetDate ? Math.round((timeScore * 0.4) + (avgCatScore * 0.6)) : Math.round(avgCatScore);
  let color = "#16a34a", status = "On track";
  if (finalScore >= 75) { color = "#7c3aed"; status = "Critical"; }
  else if (finalScore >= 60) { color = "#dc2626"; status = "Needs attention"; }
  else if (finalScore >= 40) { color = "#ea580c"; status = "Moderate pressure"; }
  else if (finalScore >= 20) { color = "#ca8a04"; status = "Watch closely"; }
  return { color: color, status: status, finalScore: finalScore, daysToTarget: daysToTarget };
}

function escapeHtml(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function getTaskSteps(task) {
  return (task && Array.isArray(task.steps)) ? task.steps : [];
}

function stepsProgress(task) {
  const steps = getTaskSteps(task);
  let done = 0;
  let nextIndex = -1;
  steps.forEach(function (step, i) {
    if (step && step.done) done += 1;
    else if (nextIndex === -1) nextIndex = i;
  });
  return { total: steps.length, done: done, nextIndex: nextIndex, allDone: steps.length > 0 && done === steps.length };
}

function renderAllPreservingScroll() {
  const x = (typeof window !== "undefined") ? window.scrollX : 0;
  const y = (typeof window !== "undefined") ? window.scrollY : 0;
  const activeId = (typeof document !== "undefined" && document.activeElement) ? document.activeElement.id : "";
  renderAll();
  if (typeof window !== "undefined") window.scrollTo(x, y);
  if (activeId && typeof document !== "undefined") {
    const el = document.getElementById(activeId);
    if (el && typeof el.focus === "function") el.focus();
  }
}

function addTaskStep(catIndex, taskIndex, text) {
  const task = categories[catIndex] && categories[catIndex].tasks[taskIndex];
  if (!task) return;
  const cleaned = String(text || "").trim();
  if (!cleaned) return;
  if (!Array.isArray(task.steps)) task.steps = [];
  task.steps.push({ id: newStableId(collectUsedIds()), text: cleaned, done: false });
  delete task.stepsDoneOfferDismissed;
  renderAllPreservingScroll();
  saveData();
}

function submitNewStep(catIndex, taskIndex) {
  const input = document.getElementById("add-step-" + catIndex + "-" + taskIndex);
  const value = input ? input.value : "";
  addTaskStep(catIndex, taskIndex, value);
  const next = document.getElementById("add-step-" + catIndex + "-" + taskIndex);
  if (next) {
    next.value = "";
    next.focus();
  }
}

function toggleTaskStep(catIndex, taskIndex, stepIndex, checked) {
  const task = categories[catIndex] && categories[catIndex].tasks[taskIndex];
  if (!task || !Array.isArray(task.steps) || !task.steps[stepIndex]) return;
  task.steps[stepIndex].done = !!checked;
  if (task.steps.some(function (s) { return s && !s.done; })) delete task.stepsDoneOfferDismissed;
  renderAllPreservingScroll();
  saveData();
}

function moveTaskStep(catIndex, taskIndex, stepIndex, dir) {
  const task = categories[catIndex] && categories[catIndex].tasks[taskIndex];
  if (!task || !Array.isArray(task.steps)) return;
  const next = stepIndex + dir;
  if (next < 0 || next >= task.steps.length) return;
  const current = task.steps[stepIndex];
  task.steps[stepIndex] = task.steps[next];
  task.steps[next] = current;
  renderAllPreservingScroll();
  saveData();
}

function deleteTaskStep(catIndex, taskIndex, stepIndex) {
  const task = categories[catIndex] && categories[catIndex].tasks[taskIndex];
  if (!task || !Array.isArray(task.steps) || !task.steps[stepIndex]) return;
  if (!confirm("Remove this step?")) return;
  task.steps.splice(stepIndex, 1);
  renderAllPreservingScroll();
  saveData();
}

function resetTaskSteps(catIndex, taskIndex) {
  const task = categories[catIndex] && categories[catIndex].tasks[taskIndex];
  if (!task || !Array.isArray(task.steps) || task.steps.length === 0) return;
  if (!confirm("Uncheck all steps so you can do this routine again?")) return;
  task.steps.forEach(function (step) { if (step) step.done = false; });
  delete task.stepsDoneOfferDismissed;
  renderAllPreservingScroll();
  saveData();
}

function toggleStepsHidden(catIndex, taskIndex) {
  const task = categories[catIndex] && categories[catIndex].tasks[taskIndex];
  if (!task) return;
  task.stepsHidden = !task.stepsHidden;
  renderAllPreservingScroll();
  saveData();
}

function dismissStepsDoneOffer(catIndex, taskIndex) {
  const task = categories[catIndex] && categories[catIndex].tasks[taskIndex];
  if (!task) return;
  task.stepsDoneOfferDismissed = true;
  renderAllPreservingScroll();
  saveData();
}

function completeTaskFromSteps(catIndex, taskIndex) {
  if (!confirm("Move this task off your list? It will go to the archive. You can still find it there.")) return;
  deleteTask(catIndex, taskIndex);
}

function renderTaskSteps(task, catIndex, taskIndex) {
  const progress = stepsProgress(task);
  const steps = getTaskSteps(task);
  let html = '<div class="task-steps">';
  if (progress.total > 0) {
    html += '<div class="steps-header">' +
      '<span class="steps-progress">' + progress.done + " of " + progress.total + "</span>";
    if (progress.nextIndex >= 0 && task.stepsHidden) {
      html += '<span class="steps-next-preview">Next: ' + escapeHtml(steps[progress.nextIndex].text || "") + "</span>";
    }
    html += '<button type="button" class="steps-toggle" onclick="toggleStepsHidden(' + catIndex + ", " + taskIndex + ')">' +
      (task.stepsHidden ? "Show steps" : "Hide steps") + "</button></div>";
  }
  if (!task.stepsHidden) {
    if (progress.total > 0) {
      html += '<ol class="steps-list">';
      steps.forEach(function (step, stepIndex) {
        const isNext = stepIndex === progress.nextIndex;
        const checked = step && step.done;
        const itemClass = "step-row" + (checked ? " step-done" : "") + (isNext ? " step-next" : "");
        html += '<li class="' + itemClass + '">' +
          '<label class="step-check-label">' +
            '<input type="checkbox" class="step-checkbox" ' + (checked ? "checked " : "") +
              'onchange="toggleTaskStep(' + catIndex + ", " + taskIndex + ", " + stepIndex + ', this.checked)">' +
            '<span class="step-box" aria-hidden="true"></span>' +
            '<span class="step-text">' +
              (isNext ? '<span class="next-tag">Next:</span> ' : "") +
              escapeHtml(step && step.text) +
            "</span>" +
          "</label>" +
          '<div class="step-actions">' +
            '<button type="button" class="step-move" ' + (stepIndex === 0 ? "disabled " : "") +
              'onclick="moveTaskStep(' + catIndex + ", " + taskIndex + ", " + stepIndex + ', -1)" aria-label="Move step up">Up</button>' +
            '<button type="button" class="step-move" ' + (stepIndex === steps.length - 1 ? "disabled " : "") +
              'onclick="moveTaskStep(' + catIndex + ", " + taskIndex + ", " + stepIndex + ', 1)" aria-label="Move step down">Down</button>' +
            '<button type="button" class="step-delete" onclick="deleteTaskStep(' + catIndex + ", " + taskIndex + ", " + stepIndex + ')" aria-label="Remove step">Remove</button>' +
          "</div>" +
        "</li>";
      });
      html += "</ol>";
    }
    html += '<div class="step-add-row">' +
      '<input id="add-step-' + catIndex + "-" + taskIndex + '" class="step-add-input" type="text" maxlength="200" placeholder="Add a step" ' +
        'onkeydown="if (event.key === \'Enter\') { event.preventDefault(); submitNewStep(' + catIndex + ", " + taskIndex + "); }\">" +
      '<button type="button" class="step-add-btn" onclick="submitNewStep(' + catIndex + ", " + taskIndex + ')">Add step</button>' +
      (progress.total > 0 ? '<button type="button" class="step-reset-btn" onclick="resetTaskSteps(' + catIndex + ", " + taskIndex + ')">Reset steps</button>' : "") +
    "</div>";
    if (progress.allDone && !task.stepsDoneOfferDismissed) {
      html += '<div class="steps-done-offer">' +
        "<span>All steps are done. Move this task off your list?</span>" +
        '<button type="button" class="step-add-btn" onclick="completeTaskFromSteps(' + catIndex + ", " + taskIndex + ')">Yes, archive it</button>' +
        '<button type="button" class="step-reset-btn" onclick="dismissStepsDoneOffer(' + catIndex + ", " + taskIndex + ')">Not now</button>' +
      "</div>";
    }
  }
  html += "</div>";
  return html;
}

function renderAll() {
  const targetInput = document.getElementById("overallTargetDate");
  if (targetInput) targetInput.value = overallTargetDate || "";
  const bufferInput = document.getElementById("bufferDays");
  if (bufferInput) bufferInput.value = bufferDays;
  const overall = getOverallColorAndStatus();
  const outerCard = document.getElementById("outer-ring-card");
  const statusEl = document.getElementById("outer-ring-status");
  if (outerCard) outerCard.style.borderColor = overall.color;
  if (statusEl) {
    statusEl.textContent = overall.status;
    statusEl.style.background = overall.color;
    statusEl.style.color = (overall.finalScore >= 40) ? "#fff" : "#0f172a";
  }
  const container = document.getElementById("categories-container");
  container.innerHTML = "";
  categories.forEach(function (cat, catIndex) {
    sortCategoryTasks(catIndex);
    const catColor = getCategoryColor(cat);
    const block = document.createElement("div");
    block.className = "category-block";
    block.style.borderColor = catColor.color;
    let tasksHTML = cat.tasks.length === 0 ? '<div class="empty-state">No tasks yet.</div>' : cat.tasks.map(function (task, taskIndex) {
      const info = getTaskColorAndScore(task);
      return '<div class="task-card" style="border-left-color:' + info.color + '">' +
        '<div class="task-name">' + task.name +
        (stepsProgress(task).total > 0 ? '<span class="steps-progress-pill">' + stepsProgress(task).done + " of " + stepsProgress(task).total + "</span>" : "") +
        "</div>" +
        '<div class="task-controls">' +
          '<select onchange="updateTaskABC(' + catIndex + ", " + taskIndex + ', this.value)">' +
            '<option value="A"' + (task.abc === "A" ? " selected" : "") + ">A — Critical</option>" +
            '<option value="B"' + (task.abc === "B" ? " selected" : "") + ">B — Important</option>" +
            '<option value="C"' + (task.abc === "C" ? " selected" : "") + ">C — Nice to have</option>" +
          "</select>" +
          '<input type="date" value="' + (task.due || "") + '" onchange="updateTaskDate(' + catIndex + ", " + taskIndex + ', this.value)">' +
          '<div style="display:flex;gap:4px;">' +
            '<button class="snooze-btn" onclick="snoozeTask(' + catIndex + ", " + taskIndex + ', 7)">+7d</button>' +
            '<button class="snooze-btn" onclick="snoozeTask(' + catIndex + ", " + taskIndex + ', 14)">+14d</button>' +
            '<button class="snooze-btn" onclick="snoozeTask(' + catIndex + ", " + taskIndex + ', 30)">+30d</button>' +
          "</div>" +
          '<div style="display:flex;align-items:center;gap:8px;min-width:110px;">' +
            '<div class="color-dot" style="background:' + info.color + '"></div>' +
            '<span style="font-size:0.9em;">' + info.label + "</span>" +
          "</div>" +
          '<button class="delete-task" onclick="deleteTask(' + catIndex + ", " + taskIndex + ')">×</button>' +
        "</div>" +
        renderTaskSteps(task, catIndex, taskIndex) +
      "</div>";
    }).join("");
    block.innerHTML =
      '<div class="category-header">' +
        "<div>" +
          '<h2 class="category-title" style="color:' + catColor.color + '">' + cat.name + "</h2>" +
          '<div class="stats">Target: ' + (cat.targetDate || "—") + " • Weighted urgency: " + catColor.avgScore + "</div>" +
        "</div>" +
        "<div>" +
          '<button onclick="addTaskToCategory(' + catIndex + ')" class="add-btn" style="padding:8px 16px; font-size:0.95em;">+ Add Task</button>' +
          '<button onclick="deleteCategory(' + catIndex + ')" class="add-btn" style="background:#7f1d1d; padding:8px 14px; font-size:0.95em;">Delete Category</button>' +
        "</div>" +
      "</div>" +
      '<div class="category-color-bar" style="background:' + catColor.color + "; width:" + Math.max(12, catColor.avgScore) + '%;"></div>' +
      "<div>" + tasksHTML + "</div>";
    container.appendChild(block);
  });
  updateSummaryBar();
  renderArchive();
}


const MAX_SHIPPING_BOXES = 7;
let openShippingBoxKey = null;
let shippingBuildAnim = false;
let shippingClearAnim = false;

function prefersReducedMotion() {
  try {
    return typeof window !== "undefined" && window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch (err) {
    return false;
  }
}

function completionDayInfo(item) {
  const raw = item && (item.completedDate || item.archivedDate);
  const d = parseDueCalendarDate(raw);
  if (!d) return { key: "undated", sort: "0000-00-00", label: "Undated" };
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return {
    key: formatCalendarDate(d),
    sort: formatCalendarDate(d),
    label: months[d.month - 1] + " " + d.day
  };
}

function isPackedItem(item) {
  return !!(item && item.boxStatus === "packed");
}

function isShippedItem(item) {
  return !!(item && item.boxStatus === "shipped");
}

function isLooseCompletedItem(item) {
  return !!(item && !isPackedItem(item) && !isShippedItem(item));
}

function buildShippingBoxes(items) {
  const groups = {};
  (items || []).forEach(function (item) {
    if (!isPackedItem(item)) return;
    const day = completionDayInfo(item);
    if (!groups[day.key]) {
      groups[day.key] = { key: day.key, sort: day.sort, label: day.label, dates: [day.label], tasks: [] };
    }
    groups[day.key].tasks.push(item);
  });
  const list = Object.keys(groups).map(function (k) { return groups[k]; });
  list.sort(function (a, b) {
    if (a.sort === b.sort) return 0;
    return a.sort < b.sort ? 1 : -1; // newest first
  });
  if (list.length <= MAX_SHIPPING_BOXES) return list;
  const newest = list.slice(0, MAX_SHIPPING_BOXES - 1);
  const older = list.slice(MAX_SHIPPING_BOXES - 1);
  const olderTasks = [];
  const olderLabels = [];
  older.forEach(function (g) {
    olderTasks.push.apply(olderTasks, g.tasks);
    olderLabels.push(g.label);
  });
  // olderLabels is newest-of-the-old first; range from oldest to newest older
  const range = olderLabels.length > 1
    ? olderLabels[olderLabels.length - 1] + " – " + olderLabels[0]
    : olderLabels[0];
  newest.push({
    key: "older",
    sort: older[older.length - 1].sort,
    label: "Older",
    range: range,
    dates: olderLabels,
    tasks: olderTasks,
    combined: true
  });
  return newest;
}

function packCompletedIntoBoxes() {
  let packedNow = 0;
  archive.forEach(function (item) {
    if (!isLooseCompletedItem(item)) return;
    item.boxStatus = "packed";
    packedNow += 1;
  });
  if (packedNow === 0) {
    alert(archive.some(isPackedItem) ? "No new completed tasks to pack." : "No completed tasks to pack.");
    return;
  }
  shippingBuildAnim = !prefersReducedMotion();
  shippingClearAnim = false;
  renderAll();
  saveData();
  shippingBuildAnim = false;
}

function toggleShippingBox(key) {
  openShippingBoxKey = openShippingBoxKey === key ? null : key;
  renderArchive();
}

function finishClearShippingBoxes() {
  archive.forEach(function (item) {
    if (isPackedItem(item)) item.boxStatus = "shipped";
  });
  openShippingBoxKey = null;
  shippingClearAnim = false;
  renderAll();
  saveData();
}

function clearShippingBoxes() {
  const packed = archive.filter(isPackedItem);
  if (packed.length === 0) {
    alert("There are no boxes to clear.");
    return;
  }
  if (shippingClearAnim) return;
  if (prefersReducedMotion()) {
    finishClearShippingBoxes();
    return;
  }
  shippingClearAnim = true;
  renderArchive();
  window.setTimeout(function () {
    if (shippingClearAnim) finishClearShippingBoxes();
  }, 1400);
}


function crateSvgId(prefix, name) {
  return "crate-" + String(prefix).replace(/[^a-zA-Z0-9_-]/g, "") + "-" + name;
}

function crateVisual(prefix) {
  const g = function (name) { return crateSvgId(prefix, name); };
  const body = '<svg class="ship-crate-body" viewBox="0 0 190 180" overflow="visible" aria-hidden="true" focusable="false">' +
    '<defs>' +
      '<linearGradient id="' + g("top") + '" x1="0" y1="1" x2="0.2" y2="0">' +
        '<stop offset="0" stop-color="#e4c585"/>' +
        '<stop offset="1" stop-color="#f4e2b3"/>' +
      '</linearGradient>' +
      '<linearGradient id="' + g("front") + '" x1="0" y1="0" x2="0" y2="1">' +
        '<stop offset="0" stop-color="#d4b26c"/>' +
        '<stop offset="1" stop-color="#c19654"/>' +
      '</linearGradient>' +
      '<linearGradient id="' + g("side") + '" x1="0" y1="0" x2="1" y2="0.2">' +
        '<stop offset="0" stop-color="#c4a05c"/>' +
        '<stop offset="1" stop-color="#a88544"/>' +
      '</linearGradient>' +
      '<linearGradient id="' + g("brace") + '" x1="0" y1="0" x2="0.15" y2="1">' +
        '<stop offset="0" stop-color="#f3d7a0"/>' +
        '<stop offset="1" stop-color="#dbb66c"/>' +
      '</linearGradient>' +
      '<linearGradient id="' + g("braceSide") + '" x1="0" y1="0" x2="1" y2="0.2">' +
        '<stop offset="0" stop-color="#e8c888"/>' +
        '<stop offset="1" stop-color="#c9a456"/>' +
      '</linearGradient>' +
      '<linearGradient id="' + g("pallet") + '" x1="0" y1="0" x2="0" y2="1">' +
        '<stop offset="0" stop-color="#d2b275"/>' +
        '<stop offset="1" stop-color="#b0894a"/>' +
      '</linearGradient>' +
      '<pattern id="' + g("planksH") + '" width="200" height="15" patternUnits="userSpaceOnUse">' +
        '<rect width="200" height="14" fill="transparent"/>' +
        '<rect y="14" width="200" height="1.2" fill="#7a552c" opacity="0.55"/>' +
      '</pattern>' +
      '<pattern id="' + g("planksTop") + '" width="200" height="13" patternUnits="userSpaceOnUse" patternTransform="rotate(-27)">' +
        '<rect width="200" height="12" fill="transparent"/>' +
        '<rect y="12" width="200" height="1.1" fill="#8a6234" opacity="0.45"/>' +
      '</pattern>' +
      '<filter id="' + g("grain") + '" x="0" y="0" width="1" height="1" filterUnits="objectBoundingBox" color-interpolation-filters="sRGB">' +
        '<feTurbulence type="fractalNoise" baseFrequency="0.9 0.14" numOctaves="2" seed="3" result="n"/>' +
        '<feColorMatrix in="n" type="matrix" values="0 0 0 0 0.52  0 0 0 0 0.38  0 0 0 0 0.18  0 0 0 0.18 0" result="tinted"/>' +
        '<feComposite in="tinted" in2="SourceGraphic" operator="in" result="clipped"/>' +
        '<feBlend in="SourceGraphic" in2="clipped" mode="multiply"/>' +
      '</filter>' +
      '<clipPath id="' + g("frontClip") + '"><polygon points="16,70 148,70 148,150 16,150"/></clipPath>' +
      '<clipPath id="' + g("sideClip") + '"><polygon points="148,70 174,46 174,126 148,150"/></clipPath>' +
      '<clipPath id="' + g("topClip") + '"><polygon points="16,70 148,70 174,46 42,46"/></clipPath>' +
    '</defs>' +
    '<g class="ship-pallet">' +
      '<rect x="10" y="150" width="142" height="7" rx="1" fill="url(#' + g("pallet") + ')"/>' +
      '<rect x="10" y="150" width="142" height="1" fill="#f0ddb0" opacity="0.35"/>' +
      '<rect x="22" y="157" width="22" height="16" rx="1" fill="#b0894a"/>' +
      '<rect x="74" y="157" width="22" height="16" rx="1" fill="#a57e40"/>' +
      '<rect x="126" y="157" width="22" height="16" rx="1" fill="#b0894a"/>' +
    '</g>' +
    '<polygon class="ship-crate-inside" points="20,74 144,74 144,146 20,146" fill="#6b4e28"/>' +
    '<polygon points="20,74 144,74 164,56 40,56" fill="#5a401f"/>' +
    '<g filter="url(#' + g("grain") + ')">' +
      '<polygon points="16,70 148,70 148,150 16,150" fill="url(#' + g("front") + ')"/>' +
      '<polygon points="16,70 148,70 148,150 16,150" fill="url(#' + g("planksH") + ')" clip-path="url(#' + g("frontClip") + ')"/>' +
    '</g>' +
    '<g class="ship-brace-front" clip-path="url(#' + g("frontClip") + ')">' +
      '<g fill="#6b4520" opacity="0.45">' +
        '<polygon points="15.1,80.9 23.5,66.7 151.5,142.7 143.1,156.9"/>' +
        '<polygon points="143.1,66.7 151.5,80.9 23.5,156.9 15.1,142.7"/>' +
      '</g>' +
      '<g fill="url(#' + g("brace") + ')" stroke="#7a4e22" stroke-width="1.2">' +
        '<polygon points="13.8,79.1 22.2,64.9 150.2,140.9 141.8,155.1"/>' +
        '<polygon points="141.8,64.9 150.2,79.1 22.2,155.1 13.8,140.9"/>' +
      '</g>' +
      '<g fill="none" stroke="#f7e6bf" stroke-width="1.5" stroke-linecap="round" opacity="0.85">' +
        '<polyline points="22.2,64.9 150.2,140.9"/>' +
        '<polyline points="141.8,64.9 13.8,140.9"/>' +
      '</g>' +
    '</g>' +
    '<g fill="#d8b878" stroke="#8a6234" stroke-width="0.6">' +
      '<rect x="16" y="70" width="132" height="10"/>' +
      '<rect x="16" y="140" width="132" height="10"/>' +
      '<rect x="16" y="70" width="10" height="80"/>' +
      '<rect x="138" y="70" width="10" height="80"/>' +
    '</g>' +
    '<g class="ship-nails" fill="#5c3d22">' +
      '<circle cx="21" cy="75" r="1.6"/><circle cx="80" cy="75" r="1.6"/><circle cx="143" cy="75" r="1.6"/>' +
      '<circle cx="21" cy="145" r="1.6"/><circle cx="80" cy="145" r="1.6"/><circle cx="143" cy="145" r="1.6"/>' +
      '<circle cx="21" cy="110" r="1.6"/><circle cx="143" cy="110" r="1.6"/>' +
    '</g>' +
    '<g class="ship-brace-nails" fill="#4a3018">' +
      '<circle cx="30" cy="79.1" r="1.8"/><circle cx="36.5" cy="75.4" r="1.8"/>' +
      '<circle cx="134" cy="79.1" r="1.8"/><circle cx="127.5" cy="75.4" r="1.8"/>' +
      '<circle cx="30" cy="140.9" r="1.8"/><circle cx="36.5" cy="144.6" r="1.8"/>' +
      '<circle cx="134" cy="140.9" r="1.8"/><circle cx="127.5" cy="144.6" r="1.8"/>' +
    '</g>' +
    '<g filter="url(#' + g("grain") + ')">' +
      '<polygon points="148,70 174,46 174,126 148,150" fill="url(#' + g("side") + ')"/>' +
      '<polygon points="148,70 174,46 174,126 148,150" fill="url(#' + g("planksH") + ')" clip-path="url(#' + g("sideClip") + ')" opacity="0.7"/>' +
    '</g>' +
    '<g class="ship-brace-side" clip-path="url(#' + g("sideClip") + ')">' +
      '<g fill="#5a3a18" opacity="0.45">' +
        '<polygon points="146.2,74.9 153.4,71.5 177.4,123.5 170.2,126.9"/>' +
        '<polygon points="169.9,48.3 177.7,50.1 153.7,150.1 145.9,148.3"/>' +
      '</g>' +
      '<g fill="url(#' + g("braceSide") + ')" stroke="#6e451c" stroke-width="1.1">' +
        '<polygon points="145.4,73.7 152.6,70.3 176.6,122.3 169.4,125.7"/>' +
        '<polygon points="169.1,47.1 176.9,48.9 152.9,148.9 145.1,147.1"/>' +
      '</g>' +
      '<g fill="none" stroke="#f3dfb0" stroke-width="1.2" stroke-linecap="round" opacity="0.8">' +
        '<polyline points="152.6,70.3 176.6,122.3"/>' +
        '<polyline points="169.1,47.1 145.1,147.1"/>' +
      '</g>' +
    '</g>' +
    '<g fill="#c9a86a" stroke="#7a552c" stroke-width="0.5">' +
      '<polygon points="148,70 174,46 174,54 148,78"/>' +
      '<polygon points="148,142 174,118 174,126 148,150"/>' +
      '<polygon points="148,70 154,70 154,150 148,150"/>' +
      '<polygon points="168,46 174,46 174,126 168,126"/>' +
    '</g>' +
    '<g fill="#4a3018"><circle cx="151" cy="74" r="1.3"/><circle cx="151" cy="146" r="1.3"/><circle cx="171" cy="50" r="1.3"/><circle cx="171" cy="122" r="1.3"/></g>' +
    '<g class="ship-brace-nails-side" fill="#3f2914">' +
      '<circle cx="152.4" cy="79.3" r="1.4"/><circle cx="169.6" cy="116.7" r="1.4"/>' +
      '<circle cx="171.1" cy="55.8" r="1.4"/><circle cx="150.9" cy="140.2" r="1.4"/>' +
    '</g>' +
  '</svg>';

  const lid = '<svg class="ship-crate-lid" viewBox="0 0 190 180" overflow="visible" aria-hidden="true" focusable="false">' +
    '<defs>' +
      '<linearGradient id="' + g("lid") + '" x1="0" y1="1" x2="0.15" y2="0">' +
        '<stop offset="0" stop-color="#e6c98a"/>' +
        '<stop offset="1" stop-color="#f6e6b8"/>' +
      '</linearGradient>' +
      '<pattern id="' + g("planksLid") + '" width="200" height="13" patternUnits="userSpaceOnUse" patternTransform="rotate(-27)">' +
        '<rect width="200" height="12" fill="transparent"/>' +
        '<rect y="12" width="200" height="1.1" fill="#8a6234" opacity="0.4"/>' +
      '</pattern>' +
      '<filter id="' + g("lidgrain") + '" x="0" y="0" width="1" height="1" filterUnits="objectBoundingBox" color-interpolation-filters="sRGB">' +
        '<feTurbulence type="fractalNoise" baseFrequency="0.9 0.14" numOctaves="2" seed="5" result="n"/>' +
        '<feColorMatrix in="n" type="matrix" values="0 0 0 0 0.55  0 0 0 0 0.42  0 0 0 0 0.22  0 0 0 0.14 0" result="tinted"/>' +
        '<feComposite in="tinted" in2="SourceGraphic" operator="in" result="clipped"/>' +
        '<feBlend in="SourceGraphic" in2="clipped" mode="multiply"/>' +
      '</filter>' +
      '<clipPath id="' + g("lidClip") + '"><polygon points="16,70 148,70 174,46 42,46"/></clipPath>' +
    '</defs>' +
    '<g filter="url(#' + g("lidgrain") + ')">' +
      '<polygon points="16,70 148,70 174,46 42,46" fill="url(#' + g("lid") + ')"/>' +
      '<polygon points="16,70 148,70 174,46 42,46" fill="url(#' + g("planksLid") + ')" clip-path="url(#' + g("lidClip") + ')"/>' +
    '</g>' +
    '<g fill="#e0c17a" stroke="#8a6234" stroke-width="0.7">' +
      '<polygon points="32,66 44,67 160,50 148,49"/>' +
      '<polygon points="148,66 160,67 44,50 32,49"/>' +
    '</g>' +
    '<g fill="#ecd9a4" stroke="#8a6234" stroke-width="0.55">' +
      '<polygon points="16,70 148,70 148,62 16,62"/>' +
      '<polygon points="42,46 174,46 174,54 42,54"/>' +
      '<polygon points="16,70 42,46 50,46 24,70"/>' +
      '<polygon points="148,70 174,46 166,46 140,70"/>' +
    '</g>' +
    '<g fill="#5c3d22">' +
      '<circle cx="24" cy="66" r="1.5"/><circle cx="80" cy="66" r="1.5"/><circle cx="140" cy="66" r="1.5"/>' +
      '<circle cx="50" cy="50" r="1.5"/><circle cx="108" cy="50" r="1.5"/><circle cx="166" cy="50" r="1.5"/>' +
    '</g>' +
  '</svg>';

  return '<span class="ship-crate">' + body + lid + "</span>";
}

function renderShippingBox(box, index) {
  const open = openShippingBoxKey === box.key;
  const stamp = box.combined ? "Older" : box.label;
  const count = box.tasks.length;
  const buildClass = shippingBuildAnim ? " build" : "";
  const clearClass = shippingClearAnim ? " ship-away" : "";
  let tasksHtml = box.tasks.slice().reverse().map(function (item) {
    const day = completionDayInfo(item);
    return '<div class="archive-task">' +
      '<div style="flex:1;"><strong>' + escapeHtml(item.name) + "</strong><br>" +
      '<span class="archive-meta">From: ' + escapeHtml(item.categoryName || "—") +
      " • Completed: " + escapeHtml(day.label === "Undated" ? "Undated" : day.label) + "</span></div>" +
      '<div style="color:#64748b; font-size:0.9em;">' + escapeHtml(item.abc || "") + "</div>" +
    "</div>";
  }).join("");
  const rangeNote = box.combined && box.range
    ? '<div class="ship-box-range">Includes ' + escapeHtml(box.range) + "</div>"
    : "";
  return '<div class="ship-box-wrap' + buildClass + clearClass + (open ? " is-open" : "") + '" style="--i:' + index + '">' +
    '<button type="button" class="ship-box" onclick="toggleShippingBox(\'' + box.key + '\')" aria-expanded="' + (open ? "true" : "false") + '" aria-label="Shipping crate ' + escapeHtml(stamp) + ', ' + count + ' completed">' +
      crateVisual(box.key) +
      '<span class="ship-box-label"><span class="ship-box-stamp">' + escapeHtml(stamp) + "</span></span>" +
      '<span class="ship-box-count">' + count + "</span>" +
    "</button>" +
    (open
      ? '<div class="ship-box-contents">' + rangeNote + tasksHtml + "</div>"
      : "") +
  "</div>";
}

function renderArchive() {
  const list = document.getElementById("archive-list");
  const yard = document.getElementById("shipping-boxes");
  const yardWrap = document.getElementById("shipping-yard");
  const loose = (archive || []).filter(isLooseCompletedItem);
  const boxes = buildShippingBoxes(archive);
  if (yardWrap) yardWrap.classList.toggle("is-clearing", !!shippingClearAnim);
  if (yard) {
    yard.innerHTML = boxes.length === 0
      ? ""
      : boxes.map(function (box, i) { return renderShippingBox(box, i); }).join("");
  }
  const clearBtn = document.getElementById("clear-boxes-btn");
  if (clearBtn) clearBtn.disabled = boxes.length === 0 || shippingClearAnim;
  const packBtn = document.getElementById("pack-boxes-btn");
  if (packBtn) packBtn.disabled = loose.length === 0;
  if (!list) return;
  if (loose.length === 0) {
    list.innerHTML = boxes.length === 0
      ? '<div class="empty-state" style="background:#334155; margin:0;">No completed tasks waiting to be packed.</div>'
      : '<div class="empty-state" style="background:#334155; margin:0;">Completed tasks are in the boxes above.</div>';
    return;
  }
  list.innerHTML = loose.slice().reverse().map(function (item) {
    const day = completionDayInfo(item);
    const date = day.label;
    return '<div class="archive-task">' +
      '<div style="flex:1;"><strong>' + escapeHtml(item.name) + "</strong><br>" +
      '<span class="archive-meta">From: ' + escapeHtml(item.categoryName || "—") + " • Original due: " + escapeHtml(item.originalDue || "—") + " • Completed: " + escapeHtml(date) + "</span></div>" +
      '<div style="color:#64748b; font-size:0.9em;">' + escapeHtml(item.abc || "") + "</div>" +
    "</div>";
  }).join("");
}

function addCategory() {
  const name = prompt("Category name?");
  if (!name) return;
  const target = prompt("Target date? (YYYY-MM-DD)", "2026-12-31");
  categories.push({ id: Date.now(), name: name.trim(), targetDate: target, tasks: [] });
  renderAll();
  saveData();
}

function deleteCategory(catIndex) {
  if (!confirm("Delete category and archive all tasks?")) return;
  const cat = categories[catIndex];
  cat.tasks.forEach(function (t) {
    archive.push(Object.assign({}, t, { categoryName: cat.name, originalDue: t.due, archivedDate: new Date().toISOString(), completedDate: new Date().toISOString() }));
  });
  categories.splice(catIndex, 1);
  renderAll();
  saveData();
}

function addTaskToCategory(catIndex) {
  const name = prompt("Task name?");
  if (!name) return;
  const due = prompt("Due date?", "2026-09-30");
  const abc = (prompt("Priority A/B/C?", "B") || "B").toUpperCase();
  const used = collectUsedIds();
  categories[catIndex].tasks.push({ id: newStableId(used), name: name.trim(), due: due, abc: abc });
  sortCategoryTasks(catIndex);
  renderAll();
  saveData();
}

function updateTaskDate(catIndex, taskIndex, newDate) {
  categories[catIndex].tasks[taskIndex].due = newDate;
  sortCategoryTasks(catIndex);
  renderAll();
  saveData();
}

function updateTaskABC(catIndex, taskIndex, newABC) {
  categories[catIndex].tasks[taskIndex].abc = newABC;
  sortCategoryTasks(catIndex);
  renderAll();
  saveData();
}

function snoozeTask(catIndex, taskIndex, days) {
  const task = categories[catIndex].tasks[taskIndex];
  const due = parseDueCalendarDate(task.due) || todayCalendarDate();
  task.due = formatCalendarDate(addCalendarDays(due, days));
  sortCategoryTasks(catIndex);
  renderAll();
  saveData();
}

function deleteTask(catIndex, taskIndex) {
  const cat = categories[catIndex];
  const task = cat.tasks[taskIndex];
  archive.push(Object.assign({}, task, { categoryName: cat.name, originalDue: task.due, archivedDate: new Date().toISOString(), completedDate: new Date().toISOString() }));
  cat.tasks.splice(taskIndex, 1);
  renderAll();
  saveData();
}

function importData() {
  const raw = document.getElementById("import-json").value.trim();
  if (!raw) { alert("Please paste JSON first."); return; }
  const mode = document.querySelector('input[name="importMode"]:checked').value;
  try {
    const imported = JSON.parse(raw);
    if (!imported.categories || !Array.isArray(imported.categories)) {
      alert("Invalid format. Make sure you're using JSON from the Plan Builder or Structured Planning skill.");
      return;
    }
    if (mode === "replace") {
      if (!confirm("This will REPLACE all your current categories and tasks. Continue?")) return;
      categories = imported.categories;
      alert("Import successful! All data replaced.");
    } else {
      if (!confirm("This will ADD the imported categories/tasks to your existing list. Continue?")) return;
      imported.categories.forEach(function (importedCat) {
        const existingCat = categories.find(function (c) { return c.name === importedCat.name; });
        if (existingCat) {
          importedCat.tasks.forEach(function (newTask) {
            const taskExists = existingCat.tasks.some(function (t) { return t.name === newTask.name; });
            if (!taskExists) existingCat.tasks.push(newTask);
          });
        } else {
          categories.push(importedCat);
        }
      });
      alert("Import successful! New data merged.");
    }
    ensureIds();
    renderAll();
    saveData();
    document.getElementById("import-json").value = "";
  } catch (e) {
    alert("Error parsing JSON. Please check the format.");
  }
}

function clearImportBox() {
  document.getElementById("import-json").value = "";
}

function exportCurrentData() {
  const data = { categories: categories, archive: archive };
  const json = JSON.stringify(data, null, 2);
  const blob = new Blob([json], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "NC_Move_Backup_" + new Date().toISOString().slice(0, 10) + ".json";
  a.click();
  URL.revokeObjectURL(url);
}

function exportArchive() {
  // The archive Export button now packs completed tasks into shipping boxes.
  packCompletedIntoBoxes();
}

document.addEventListener("visibilitychange", function () {
  if (document.visibilityState !== "visible") return;
  if (isTyping() || dirty || saveInFlight) return;
  loadData().then(function () { renderAll(); }).catch(function (err) {
    console.warn("Visibility reload failed", err);
  });
});

async function init() {
  await loadData();
  renderAll();
}

init();
