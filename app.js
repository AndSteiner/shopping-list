// Shopping list — a tiny web app. You log in with Home Assistant; the list itself
// lives in PocketBase on the home server, reached through two HA scripts
// (see "list data" below). Every device sees the same list, live.

import {
  getAuth,
  createConnection,
  createLongLivedTokenAuth,
  ERR_HASS_HOST_REQUIRED,
  ERR_INVALID_AUTH,
  ERR_CANNOT_CONNECT,
  ERR_CONNECTION_LOST,
} from "https://cdn.jsdelivr.net/npm/home-assistant-js-websocket@9/+esm";

// ---------- local settings (per device) ----------
const LS = {
  tokens: "sl.tokens",       // OAuth tokens from HA login
  llt: "sl.llt",             // { hassUrl, token } when using a long-lived token
  hassUrl: "sl.hassUrl",
  history: "sl.history",     // previously added item names, for suggestions
  list: "sl.list",           // id of the list shown on this device ("" = the main list)
};
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

// ---------- DOM ----------
const $ = (id) => document.getElementById(id);
const el = {
  setup: $("setup"), main: $("main"),
  setupForm: $("setup-form"), hassUrl: $("hass-url"), hassToken: $("hass-token"),
  tokenLogin: $("token-login"), setupError: $("setup-error"),
  title: $("list-title"), status: $("status"),
  addForm: $("add-form"), addInput: $("add-input"),
  acTyped: document.querySelector("#ac-ghost .ac-typed"), acRest: document.querySelector("#ac-ghost .ac-rest"),
  open: $("open-items"), done: $("done-items"), empty: $("empty"),
  doneSection: $("done-section"), doneCount: $("done-count"), clearDone: $("clear-done"),
  menuBtn: $("menu-btn"), menu: $("menu"),
  connectedTo: $("connected-to"), logout: $("logout"), menuClose: $("menu-close"),
  edit: $("edit"), editForm: $("edit-form"), editName: $("edit-name"),
  editDelete: $("edit-delete"), editCancel: $("edit-cancel"),
  toast: $("toast"),
  listSwitch: $("list-switch"), lists: $("lists"), listsItems: $("lists-items"),
  newListForm: $("new-list-form"), newListName: $("new-list-name"), listsClose: $("lists-close"),
  editTitle: $("edit-title"),
  version: $("app-version"),
};

// ---------- state ----------
let conn = null;
let auth = null;
let items = [];          // every item on every list: [{ uid, summary, status, sort, list }]
let lists = [];          // the extra lists: [{ id, name, sort }]; "" is the main list
let currentList = store.get(LS.list) || "";
let unsubscribe = null;
let editing = null;      // { kind: "item" | "list", id, name } while the edit dialog is open

const MAIN_LIST_NAME = "Shopping list";
const inCur = (i) => (i.list || "") === currentList;
const listName = (id) => (id ? lists.find((l) => l.id === id)?.name : null) || MAIN_LIST_NAME;

// ---------- auth & connection ----------
const normalizeUrl = (u) => u.trim().replace(/\/+$/, "");

function authOptions(hassUrl) {
  return {
    hassUrl,
    saveTokens: (t) => store.set(LS.tokens, t),
    loadTokens: async () => store.get(LS.tokens) || undefined,
  };
}

// Running inside a Home Assistant dashboard, from HA's own /local folder (same
// origin as the dashboard): borrow the dashboard's login, so there is nothing to
// log in to. HA's own login page can't be shown inside a dashboard card.
const inHADashboard = (() => {
  try { return window.parent !== window && !!window.parent.hassConnection; } catch { return false; }
})();

// In the dashboard: blend in with the card around it, and grow the card to fit the
// list instead of scrolling inside it.
if (inHADashboard) {
  document.documentElement.classList.add("embedded");
  const fit = () => {
    const f = window.frameElement;
    const screen = el.main.hidden ? el.setup : el.main;
    if (!f || !screen) return;
    const h = Math.ceil(screen.getBoundingClientRect().bottom) + 4;
    f.style.position = "static";
    f.style.height = h + "px";
    if (f.parentElement) { f.parentElement.style.paddingTop = "0"; f.parentElement.style.height = "auto"; }
  };
  if (window.ResizeObserver) new ResizeObserver(fit).observe(document.body);
  window.addEventListener("load", fit);
  setTimeout(fit, 500);
}

async function start() {
  try {
    if (inHADashboard) {
      auth = (await window.parent.hassConnection).auth;
      await connect();
      return;
    }
    const isCallback = location.search.includes("auth_callback=1");
    const llt = store.get(LS.llt);

    if (isCallback) {
      auth = await getAuth(authOptions(undefined));
      history.replaceState(null, "", location.pathname); // drop ?code=… from URL
    } else if (llt) {
      auth = createLongLivedTokenAuth(llt.hassUrl, llt.token);
    } else if (store.get(LS.tokens)) {
      auth = await getAuth(authOptions(store.get(LS.hassUrl)));
    } else {
      return showSetup();
    }
    store.set(LS.hassUrl, auth.data.hassUrl);
    await connect();
  } catch (err) {
    // Logged in before, but the network isn't there right now (phone just woke up,
    // switching between Wi-Fi and mobile data …): show the list screen and keep trying.
    const loggedIn = inHADashboard || store.get(LS.llt) || store.get(LS.tokens);
    if (loggedIn && (err === ERR_CANNOT_CONNECT || err === ERR_CONNECTION_LOST || err instanceof TypeError)) {
      showMain();
      setStatus("offline");
      startRetry = Math.min((startRetry || 1000) * 2, 30000);
      setTimeout(start, startRetry);
      return;
    }
    handleAuthError(err);
  }
}
let startRetry = 0;

async function connect() {
  conn = await createConnection({ auth });
  startRetry = 0;
  // After a reconnect the library renews the subscription by itself, and its first
  // message fetches the list again, so "ready" only needs to update the dot.
  conn.addEventListener("ready", () => setStatus("online"));
  conn.addEventListener("disconnected", () => setStatus("offline"));
  conn.addEventListener("reconnect-error", (_c, err) => {
    if (err === ERR_INVALID_AUTH) handleAuthError(err);
  });
  setStatus("online");
  showMain();
  await subscribe();
}

function handleAuthError(err) {
  console.error(err);
  const msg =
    err === ERR_INVALID_AUTH ? "Login expired or token invalid. Please log in again." :
    err === ERR_CANNOT_CONNECT ? "Couldn't reach Home Assistant. Check the URL and that it's online." :
    err === ERR_HASS_HOST_REQUIRED ? "" :
    "Something went wrong connecting to Home Assistant.";
  if (err === ERR_INVALID_AUTH) { store.set(LS.tokens, null); store.set(LS.llt, null); }
  showSetup(msg);
}

// ---------- screens ----------
function showSetup(error = "") {
  el.main.hidden = true;
  el.setup.hidden = false;
  el.hassUrl.value = store.get(LS.hassUrl) || "";
  el.setupError.textContent = error;
  el.setupError.hidden = !error;
}
function showMain() {
  el.setup.hidden = true;
  el.main.hidden = false;
}

el.setupForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const hassUrl = normalizeUrl(el.hassUrl.value);
  store.set(LS.hassUrl, hassUrl);
  store.set(LS.llt, null);
  try {
    // Redirects to Home Assistant's login page, then back here.
    await getAuth(authOptions(hassUrl));
  } catch (err) { handleAuthError(err); }
});

el.tokenLogin.addEventListener("click", async () => {
  const hassUrl = normalizeUrl(el.hassUrl.value);
  const token = el.hassToken.value.trim();
  if (!hassUrl || !token) return showSetup("Enter both the URL and the token.");
  store.set(LS.hassUrl, hassUrl);
  store.set(LS.llt, { hassUrl, token });
  auth = createLongLivedTokenAuth(hassUrl, token);
  try { await connect(); } catch (err) { handleAuthError(err); }
});

// ---------- list data (PocketBase, via Home Assistant) ----------
// The items live in PocketBase on the home server (collection shopping_items).
// The app never talks to PocketBase itself: it calls two Home Assistant scripts,
// so everyone keeps their normal Home Assistant login.
//   script.indkob_hent  -> returns { items: [{ id, summary, done, sort, list }],
//                                    lists: [{ id, name, sort }] }
//   script.indkob_gem   -> ops: [{ op: "add"|"update"|"delete", id, data,
//                                  collection: "shopping_items"|"shopping_lists" }]
// Items with an empty `list` belong to the main list; the others point at a
// record in shopping_lists (IKEA, Black Friday ...).
// After every change the script bumps counter.indkobsliste_version; every open
// app watches that counter and fetches the list again, so changes show up live.
const VERSION_ENTITY = "counter.indkobsliste_version";
let pending = 0;          // writes in flight; a fetch that lands meanwhile is ignored
let refetchWanted = false;

const fromRecord = (r) => ({
  uid: r.id,
  summary: r.summary,
  status: r.done ? "completed" : "needs_action",
  sort: r.sort ?? 0,
  list: r.list || "",
});

const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
const withTimeout = (p, ms) => Promise.race([
  p, new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), ms)),
]);

// Resolves once the connection is up (at once if it already is).
function whenConnected(ms = 15000) {
  if (conn?.connected) return Promise.resolve();
  return new Promise((res, rej) => {
    const done = () => { clearTimeout(t); conn.removeEventListener("ready", done); res(); };
    const t = setTimeout(() => { conn.removeEventListener("ready", done); rej(new Error("offline")); }, ms);
    conn.addEventListener("ready", done);
  });
}

// Send a message to Home Assistant. A connection that went stale while the phone
// slept answers nothing, so give up after a few seconds, reconnect and try again.
async function call(msg, attempts = 3) {
  for (let i = 1; ; i++) {
    try {
      await whenConnected();
      const res = await withTimeout(conn.sendMessagePromise(msg), 8000);
      setStatus("online");   // an answer means the connection works
      return res;
    } catch (err) {
      if (err === ERR_INVALID_AUTH || i >= attempts) throw err;
      if (err?.message === "timeout" || err === ERR_CONNECTION_LOST) {
        setStatus("offline");
        try { conn.reconnect(true); } catch {}
      }
      await sleep(800 * i);
    }
  }
}

// Only connection problems turn the dot red; anything else is a bug, so log it.
const isConnectionError = (err) =>
  err === ERR_CONNECTION_LOST || err === ERR_CANNOT_CONNECT ||
  err?.message === "timeout" || err?.message === "offline";
function fetchFailed(err) {
  if (isConnectionError(err)) setStatus("offline");
  else console.error(err);
}

// Check that a connection that looks alive really is (after sleep, network change).
async function checkConnection() {
  if (!conn) return;
  try {
    await withTimeout(conn.ping(), 4000);
    setStatus("online");
    fetchItems().catch(fetchFailed);
  } catch {
    setStatus("offline");
    try { conn.reconnect(true); } catch {}   // "ready" + the renewed subscription refetch
  }
}

async function fetchItems() {
  if (pending) { refetchWanted = true; return; }
  const res = await call({
    type: "call_service", domain: "script", service: "indkob_hent",
    service_data: {}, return_response: true,
  });
  if (pending) { refetchWanted = true; return; }
  items = (res?.response?.items || []).map(fromRecord);
  lists = (res?.response?.lists || []).map((l) => ({ id: l.id, name: l.name, sort: l.sort ?? 0 }));
  // The list this phone was showing may have been deleted on another phone.
  if (currentList && !lists.some((l) => l.id === currentList)) setCurrentList("");
  render();
}

async function subscribe() {
  if (unsubscribe) { try { await unsubscribe(); } catch {} unsubscribe = null; }
  // Every change of the counter (and the first message) means: fetch again.
  unsubscribe = await conn.subscribeMessage(
    () => fetchItems().catch(fetchFailed),
    { type: "subscribe_entities", entity_ids: [VERSION_ENTITY] },
  );
}

async function save(ops) {
  if (!ops.length) return;
  pending++;
  try {
    await call({
      type: "call_service", domain: "script", service: "indkob_gem",
      service_data: { ops },
    });
  } finally {
    pending--;
    if (!pending && refetchWanted) { refetchWanted = false; fetchItems().catch(() => {}); }
  }
}

// ---------- actions ----------
const same = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
const maxSort = () => items.filter(inCur).reduce((m, i) => Math.max(m, i.sort || 0), 0);

async function addItem(name) {
  name = name.trim();
  if (!name) return;
  rememberName(name);
  if (items.some((i) => inCur(i) && i.status === "needs_action" && same(i.summary, name))) {
    return toast(`"${name}" is already on the list`);
  }
  // Re-use a ticked-off item with the same name instead of adding a duplicate.
  const old = items.find((i) => inCur(i) && i.status === "completed" && same(i.summary, name));
  try {
    // Newest on top: the open list is shown by sort, highest first.
    const sort = maxSort() + 10;
    if (old) {
      setLocal(old.uid, { status: "needs_action", sort });
      await save([{ op: "update", id: old.uid, data: { done: false, sort } }]);
    } else {
      const list = currentList;
      const id = newId();   // made here, so a retried save can't add it twice
      items = [...items, { uid: id, summary: name, status: "needs_action", sort, list }];
      render();
      await save([{ op: "add", data: { id, summary: name, done: false, sort, ...(list ? { list } : {}) } }]);
    }
  } catch (err) { fail(err); }
}

async function toggle(uid) {
  const item = items.find((i) => i.uid === uid);
  if (!item || uid.startsWith("tmp-")) return;
  const status = item.status === "completed" ? "needs_action" : "completed";
  setLocal(uid, { status });
  try { await save([{ op: "update", id: uid, data: { done: status === "completed" } }]); } catch (err) { fail(err); }
}

async function rename(uid, name) {
  setLocal(uid, { summary: name });
  try { await save([{ op: "update", id: uid, data: { summary: name } }]); } catch (err) { fail(err); }
}

async function remove(uid) {
  items = items.filter((i) => i.uid !== uid); render();
  try { await save([{ op: "delete", id: uid }]); } catch (err) { fail(err); }
}

async function clearDone() {
  const done = items.filter((i) => inCur(i) && i.status === "completed");
  const n = done.length;
  if (!n || !confirm(`Remove ${n} item${n > 1 ? "s" : ""} from the basket?`)) return;
  items = items.filter((i) => !done.includes(i)); render();
  try { await save(done.map((i) => ({ op: "delete", id: i.uid }))); } catch (err) { fail(err); }
}

// Put uid right after previousUid (null = first) and renumber the open items
// (top of the list gets the highest sort, as new items do).
async function move(uid, previousUid) {
  const open = items.filter((i) => inCur(i) && i.status === "needs_action" && i.uid !== uid).sort(bySort);
  const moved = items.find((i) => i.uid === uid);
  if (!moved) return;
  const at = previousUid ? open.findIndex((i) => i.uid === previousUid) + 1 : 0;
  open.splice(at, 0, moved);
  const ops = [];
  open.forEach((i, idx) => {
    const sort = (open.length - idx) * 10;
    if (i.sort !== sort && !i.uid.startsWith("tmp-")) ops.push({ op: "update", id: i.uid, data: { sort } });
    i.sort = sort;
  });
  items = [...open, ...items.filter((i) => !open.includes(i))];
  render();
  try { await save(ops); } catch (err) { fail(err); }
}

// Optimistic local update so taps feel instant; the next fetch corrects it if needed.
function setLocal(uid, patch) {
  items = items.map((i) => (i.uid === uid ? { ...i, ...patch } : i));
  render();
}

function fail(err) {
  console.error(err);
  toast(typeof err?.message === "string" && err.message !== "timeout" && err.message !== "offline"
    ? err.message : "Couldn't save that — no connection to Home Assistant");
  refetchWanted = false;
  if (!pending) fetchItems().catch(() => {});
}

// ---------- lists ----------
// A PocketBase-style id made here, so a new list can be used before the server answers.
const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(15)), (b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("");

function setCurrentList(id) {
  currentList = id;
  store.set(LS.list, id || null);
}

function switchList(id) {
  setCurrentList(id);
  el.lists.close();
  render();
  window.scrollTo(0, 0);
}

async function addList(name) {
  name = name.trim();
  if (!name) return;
  if (same(name, MAIN_LIST_NAME)) return switchList("");
  const existing = lists.find((l) => same(l.name, name));
  if (existing) return switchList(existing.id);
  const list = { id: newId(), name, sort: lists.reduce((m, l) => Math.max(m, l.sort || 0), 0) + 10 };
  lists = [...lists, list];
  switchList(list.id);
  try {
    await save([{ op: "add", collection: "shopping_lists", data: { id: list.id, name, sort: list.sort } }]);
  } catch (err) { fail(err); }
}

async function renameList(id, name) {
  lists = lists.map((l) => (l.id === id ? { ...l, name } : l));
  render();
  try { await save([{ op: "update", collection: "shopping_lists", id, data: { name } }]); } catch (err) { fail(err); }
}

async function removeList(id) {
  const its = items.filter((i) => i.list === id);
  const n = its.length;
  if (!confirm(`Delete the list "${listName(id)}"${n ? ` and its ${n} item${n > 1 ? "s" : ""}` : ""}?`)) return;
  items = items.filter((i) => i.list !== id);
  lists = lists.filter((l) => l.id !== id);
  if (currentList === id) setCurrentList("");
  render();
  try {
    await save([
      ...its.filter((i) => !i.uid.startsWith("tmp-")).map((i) => ({ op: "delete", id: i.uid })),
      { op: "delete", collection: "shopping_lists", id },
    ]);
  } catch (err) { fail(err); }
}

function renderLists() {
  const all = [{ id: "", name: MAIN_LIST_NAME }, ...[...lists].sort((a, b) => (a.sort || 0) - (b.sort || 0))];
  el.listsItems.replaceChildren(...all.map((l) => {
    const li = document.createElement("li");
    li.className = "list-row" + (l.id === currentList ? " current" : "");

    const pick = document.createElement("button");
    pick.className = "list-pick";
    const name = document.createElement("span");
    name.className = "list-name";
    name.textContent = l.name;
    const count = document.createElement("span");
    count.className = "list-count";
    const n = items.filter((i) => (i.list || "") === l.id && i.status === "needs_action").length;
    count.textContent = n ? String(n) : "";
    pick.append(name, count);
    pick.addEventListener("click", () => switchList(l.id));
    li.append(pick);

    if (l.id) {
      const editBtn = document.createElement("button");
      editBtn.className = "icon-btn edit";
      editBtn.setAttribute("aria-label", `Edit ${l.name}`);
      editBtn.textContent = "✎";
      editBtn.addEventListener("click", () => openEdit({ kind: "list", id: l.id, name: l.name }));
      li.append(editBtn);
    }
    return li;
  }));
}

// ---------- suggestions ----------
function rememberName(name) {
  const h = (store.get(LS.history) || []).filter((n) => !same(n, name));
  h.unshift(name);
  store.set(LS.history, h.slice(0, 150));
}
// Inline autocomplete: while you type, the rest of the best earlier name shows in
// grey after the cursor. Enter (or ＋) adds the whole name; backspace drops the
// suggestion so you can add exactly what you typed.
let acMatch = null;       // the full suggested name, or null
let acDismissed = false;  // backspace pressed: no suggestion until you type again

function acCandidates() {
  // Every name the app knows: what this phone added most recently first, then
  // everything on any list (also what the others in the household added) —
  // except what is already open on this list, so it can't be added twice.
  const open = new Set(items.filter((i) => inCur(i) && i.status === "needs_action").map((i) => i.summary.toLowerCase()));
  return [...(store.get(LS.history) || []), ...items.map((i) => i.summary)]
    .filter((n) => !open.has(n.toLowerCase()));
}

function renderSuggestions() {
  if (!el.acTyped || !el.acRest) return;   // page from an older version still loaded
  const typed = el.addInput.value;
  const t = typed.trimStart().toLowerCase();
  acMatch = null;
  if (t && !acDismissed) {
    acMatch = acCandidates().find((n) => n.toLowerCase().startsWith(t) && n.length > t.length) || null;
  }
  el.acTyped.textContent = acMatch ? typed : "";
  el.acRest.textContent = acMatch ? acMatch.slice(typed.trimStart().length) : "";
}

el.addInput.addEventListener("input", (e) => {
  acDismissed = typeof e.inputType === "string" && e.inputType.startsWith("delete");
  renderSuggestions();
});
el.addInput.addEventListener("blur", () => {
  if (el.acTyped) el.acTyped.textContent = "";
  if (el.acRest) el.acRest.textContent = "";
});
el.addInput.addEventListener("focus", renderSuggestions);
// Arrow right / Tab at the end takes the suggestion into the field.
el.addInput.addEventListener("keydown", (e) => {
  if (!acMatch) return;
  const atEnd = el.addInput.selectionStart === el.addInput.value.length;
  if ((e.key === "ArrowRight" && atEnd) || e.key === "Tab") {
    e.preventDefault();
    el.addInput.value = acMatch;
    renderSuggestions();
  }
});

// ---------- rendering ----------
// Open items: highest sort first, so the most recently added is at the top.
const bySort = (a, b) => (b.sort || 0) - (a.sort || 0);

function itemRow(item) {
  const li = document.createElement("li");
  li.className = "item";
  li.dataset.uid = item.uid;

  const check = document.createElement("button");
  check.className = "check";
  check.setAttribute("aria-label", item.status === "completed" ? "Put back on list" : "Tick off");
  check.addEventListener("click", () => toggle(item.uid));

  const label = document.createElement("span");
  label.className = "label";
  label.textContent = item.summary;
  label.addEventListener("click", () => toggle(item.uid));

  const editBtn = document.createElement("button");
  editBtn.className = "icon-btn edit";
  editBtn.setAttribute("aria-label", `Edit ${item.summary}`);
  editBtn.textContent = "✎";
  editBtn.addEventListener("click", () => openEdit({ kind: "item", id: item.uid, name: item.summary }));

  li.append(check, label, editBtn);

  if (item.status === "needs_action") {
    const handle = document.createElement("span");
    handle.className = "handle";
    handle.setAttribute("aria-hidden", "true");
    handle.textContent = "⋮⋮";
    li.prepend(handle);
    enableDrag(li, handle);
  }
  return li;
}

function render() {
  // Don't rebuild the list under a finger that is dragging; catch up afterwards.
  if (dragActive) { renderWanted = true; return; }
  renderWanted = false;
  const open = items.filter((i) => inCur(i) && i.status === "needs_action").sort(bySort);
  const done = items.filter((i) => inCur(i) && i.status === "completed");
  el.title.textContent = listName(currentList);
  document.title = listName(currentList);
  if (el.lists.open) renderLists();
  el.open.replaceChildren(...open.map(itemRow));
  el.done.replaceChildren(...done.map(itemRow));
  el.empty.hidden = open.length > 0;
  el.doneSection.hidden = done.length === 0;
  el.doneCount.textContent = `(${done.length})`;
  renderSuggestions();
}

// Drag to reorder (pointer events: works with touch and mouse).
// The row lifts and follows the finger; the other rows glide aside to make room.
let dragActive = false;
let renderWanted = false;

function enableDrag(li, handle) {
  handle.addEventListener("pointerdown", (e) => {
    if (dragActive || (e.pointerType === "mouse" && e.button !== 0)) return;
    e.preventDefault();
    try { handle.setPointerCapture(e.pointerId); } catch {}

    const list = li.parentNode;
    const rows = [...list.children];
    const from = rows.indexOf(li);
    const sy0 = window.scrollY;
    // Positions in page coordinates, measured once before anything moves.
    const boxes = rows.map((r) => { const b = r.getBoundingClientRect(); return { top: b.top + sy0, h: b.height }; });
    const h = boxes[from].h;
    const startY = e.clientY + sy0;
    let pointerY = e.clientY;
    let to = from;
    let raf = 0;

    dragActive = true;
    list.classList.add("drag-active");
    li.classList.add("dragging");
    navigator.vibrate?.(8);

    const update = () => {
      const dy = pointerY + window.scrollY - startY;
      li.style.transform = `translateY(${dy}px) scale(1.02)`;
      const center = boxes[from].top + h / 2 + dy;
      let t = from;
      while (t < rows.length - 1 && center > boxes[t + 1].top + boxes[t + 1].h / 2) t++;
      while (t > 0 && center < boxes[t - 1].top + boxes[t - 1].h / 2) t--;
      if (t !== to) { to = t; navigator.vibrate?.(4); }
      rows.forEach((r, i) => {
        if (r === li) return;
        const shift = i > from && i <= to ? -h : i < from && i >= to ? h : 0;
        r.style.transform = shift ? `translateY(${shift}px)` : "";
      });
    };

    // Scroll the page when the finger nears the top or bottom edge.
    const tick = () => {
      const edge = 90;
      const vh = window.innerHeight;
      const speed = pointerY < edge ? -Math.ceil((edge - pointerY) / 6)
        : pointerY > vh - edge ? Math.ceil((pointerY - (vh - edge)) / 6) : 0;
      if (speed) { window.scrollBy(0, speed); update(); }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);

    const onMove = (ev) => { pointerY = ev.clientY; update(); };

    const onUp = () => {
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onUp);
      handle.removeEventListener("pointercancel", onUp);
      cancelAnimationFrame(raf);

      // Glide the row into its new slot, then commit the order.
      let land = 0;
      if (to > from) for (let i = from + 1; i <= to; i++) land += boxes[i].h;
      else for (let i = to; i < from; i++) land -= boxes[i].h;
      li.classList.add("landing");
      li.style.transform = `translateY(${land}px)`;

      setTimeout(() => {
        list.classList.add("settling");
        rows.forEach((r) => (r.style.transform = ""));
        li.classList.remove("dragging", "landing");
        if (to !== from) list.insertBefore(li, to > from ? rows[to].nextSibling : rows[to]);
        list.getBoundingClientRect(); // apply without animating
        list.classList.remove("settling", "drag-active");
        dragActive = false;

        if (to !== from) {
          const prev = li.previousElementSibling?.dataset.uid ?? null;
          move(li.dataset.uid, prev);
        } else if (renderWanted) { renderWanted = false; render(); }
      }, 160);
    };

    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onUp);
    handle.addEventListener("pointercancel", onUp);
  });
}

// ---------- UI wiring ----------
el.addForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const v = acMatch || el.addInput.value;
  el.addInput.value = "";
  acDismissed = false;
  addItem(v);
  el.addInput.focus();
});
el.clearDone.addEventListener("click", clearDone);

el.menuBtn.addEventListener("click", () => {
  el.connectedTo.textContent = `Connected to ${auth?.data.hassUrl || ""}`;
  el.version.textContent = `Version ${globalThis.APP_VERSION || "?"}`;
  el.menu.showModal();
});
el.menuClose.addEventListener("click", () => el.menu.close());
el.logout.hidden = inHADashboard;  // the dashboard's login isn't ours to end
el.logout.addEventListener("click", async () => {
  if (!confirm("Log out on this device?")) return;
  try { if (!store.get(LS.llt)) await auth?.revoke(); } catch {}
  try { conn?.close(); } catch {}
  store.set(LS.tokens, null); store.set(LS.llt, null);
  el.menu.close();
  showSetup();
});

function openEdit(what) {
  editing = what;
  el.editTitle.textContent = what.kind === "list" ? "Edit list" : "Edit item";
  el.editName.value = what.name;
  el.edit.showModal();
  el.editName.focus();
}
el.editForm.addEventListener("submit", () => {
  const name = el.editName.value.trim();
  if (!editing || !name || name === editing.name) return;
  if (editing.kind === "list") renameList(editing.id, name);
  else rename(editing.id, name);
});
el.editCancel.addEventListener("click", () => el.edit.close());
el.editDelete.addEventListener("click", () => {
  el.edit.close();
  if (editing?.kind === "list") removeList(editing.id);
  else if (editing) remove(editing.id);
});

el.listSwitch.addEventListener("click", () => {
  renderLists();
  el.newListName.value = "";
  el.lists.showModal();
});
el.listsClose.addEventListener("click", () => el.lists.close());
el.newListForm.addEventListener("submit", (e) => {
  e.preventDefault();
  addList(el.newListName.value);
});

function setStatus(s) {
  el.status.className = `status ${s}`;
  el.status.title = s === "online" ? "Live" : "Offline — reconnecting…";
}

let toastTimer;
function toast(msg) {
  el.toast.textContent = msg;
  el.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.toast.hidden = true), 2800);
}

// Resubscribe when the phone wakes the app back up.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") checkConnection();
});
window.addEventListener("online", checkConnection);

if ("serviceWorker" in navigator && !inHADashboard) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}

start();
