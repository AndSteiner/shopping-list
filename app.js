// Shopping list — a tiny web app backed by a Home Assistant to-do list.
// Storage and sync are handled entirely by Home Assistant: every device that
// logs in to the same HA sees the same list, live, over the WebSocket API.

import {
  getAuth,
  createConnection,
  createLongLivedTokenAuth,
  ERR_HASS_HOST_REQUIRED,
  ERR_INVALID_AUTH,
  ERR_CANNOT_CONNECT,
} from "https://cdn.jsdelivr.net/npm/home-assistant-js-websocket@9/+esm";

// ---------- local settings (per device) ----------
const LS = {
  tokens: "sl.tokens",       // OAuth tokens from HA login
  llt: "sl.llt",             // { hassUrl, token } when using a long-lived token
  hassUrl: "sl.hassUrl",
  entity: "sl.entity",
  history: "sl.history",     // previously added item names, for suggestions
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
  addForm: $("add-form"), addInput: $("add-input"), suggestions: $("suggestions"),
  open: $("open-items"), done: $("done-items"), empty: $("empty"),
  doneSection: $("done-section"), doneCount: $("done-count"), clearDone: $("clear-done"),
  menuBtn: $("menu-btn"), menu: $("menu"), listSelect: $("list-select"),
  connectedTo: $("connected-to"), logout: $("logout"), menuClose: $("menu-close"),
  edit: $("edit"), editForm: $("edit-form"), editName: $("edit-name"),
  editDelete: $("edit-delete"), editCancel: $("edit-cancel"),
  toast: $("toast"),
};

// ---------- state ----------
let conn = null;
let auth = null;
let entityId = store.get(LS.entity) || "todo.shopping_list";
let items = [];          // [{ uid, summary, status }]
let unsubscribe = null;
let editingUid = null;

// ---------- auth & connection ----------
const normalizeUrl = (u) => u.trim().replace(/\/+$/, "");

function authOptions(hassUrl) {
  return {
    hassUrl,
    saveTokens: (t) => store.set(LS.tokens, t),
    loadTokens: async () => store.get(LS.tokens) || undefined,
  };
}

async function start() {
  try {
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
    handleAuthError(err);
  }
}

async function connect() {
  conn = await createConnection({ auth });
  conn.addEventListener("ready", () => { setStatus("online"); subscribe(); });
  conn.addEventListener("disconnected", () => setStatus("offline"));
  conn.addEventListener("reconnect-error", (_c, err) => {
    if (err === ERR_INVALID_AUTH) handleAuthError(err);
  });
  setStatus("online");
  showMain();
  await loadLists();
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

// ---------- lists ----------
async function loadLists() {
  const states = await conn.sendMessagePromise({ type: "get_states" });
  const lists = states.filter((s) => s.entity_id.startsWith("todo."));
  if (!lists.some((s) => s.entity_id === entityId) && lists.length) {
    entityId = lists[0].entity_id;
  }
  el.listSelect.innerHTML = "";
  for (const s of lists) {
    const opt = document.createElement("option");
    opt.value = s.entity_id;
    opt.textContent = s.attributes.friendly_name || s.entity_id;
    opt.selected = s.entity_id === entityId;
    el.listSelect.append(opt);
  }
  const current = lists.find((s) => s.entity_id === entityId);
  el.title.textContent = current?.attributes.friendly_name || "Shopping list";
  document.title = el.title.textContent;
}

async function subscribe() {
  if (unsubscribe) { try { await unsubscribe(); } catch {} unsubscribe = null; }
  unsubscribe = await conn.subscribeMessage(
    (event) => { items = event.items || []; render(); },
    { type: "todo/item/subscribe", entity_id: entityId },
  );
}

// ---------- actions ----------
const callTodo = (service, data) =>
  conn.sendMessagePromise({
    type: "call_service", domain: "todo", service,
    service_data: data, target: { entity_id: entityId },
  });

const same = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();

async function addItem(name) {
  name = name.trim();
  if (!name) return;
  rememberName(name);
  if (items.some((i) => i.status === "needs_action" && same(i.summary, name))) {
    return toast(`"${name}" is already on the list`);
  }
  // Re-use a ticked-off item with the same name instead of adding a duplicate.
  const old = items.find((i) => i.status === "completed" && same(i.summary, name));
  try {
    if (old) {
      setLocal(old.uid, { status: "needs_action" });
      await callTodo("update_item", { item: old.uid, status: "needs_action" });
    } else {
      await callTodo("add_item", { item: name });
    }
  } catch (err) { fail(err); }
}

async function toggle(uid) {
  const item = items.find((i) => i.uid === uid);
  if (!item) return;
  const status = item.status === "completed" ? "needs_action" : "completed";
  setLocal(uid, { status });
  try { await callTodo("update_item", { item: uid, status }); } catch (err) { fail(err); }
}

async function rename(uid, name) {
  setLocal(uid, { summary: name });
  try { await callTodo("update_item", { item: uid, rename: name }); } catch (err) { fail(err); }
}

async function remove(uid) {
  items = items.filter((i) => i.uid !== uid); render();
  try { await callTodo("remove_item", { item: uid }); } catch (err) { fail(err); }
}

async function clearDone() {
  const n = items.filter((i) => i.status === "completed").length;
  if (!n || !confirm(`Remove ${n} item${n > 1 ? "s" : ""} from the basket?`)) return;
  items = items.filter((i) => i.status !== "completed"); render();
  try { await callTodo("remove_completed_items", {}); } catch (err) { fail(err); }
}

async function move(uid, previousUid) {
  try {
    await conn.sendMessagePromise({
      type: "todo/item/move", entity_id: entityId, uid, previous_uid: previousUid ?? null,
    });
  } catch (err) { fail(err); }
}

// Optimistic local update so taps feel instant; HA's push corrects it if needed.
function setLocal(uid, patch) {
  items = items.map((i) => (i.uid === uid ? { ...i, ...patch } : i));
  render();
}

function fail(err) {
  console.error(err);
  toast(err?.message || "Couldn't save that — check the connection");
  subscribe().catch(() => {});
}

// ---------- suggestions ----------
function rememberName(name) {
  const h = (store.get(LS.history) || []).filter((n) => !same(n, name));
  h.unshift(name);
  store.set(LS.history, h.slice(0, 150));
}
function renderSuggestions() {
  const open = new Set(items.filter((i) => i.status === "needs_action").map((i) => i.summary.toLowerCase()));
  const names = [...items.filter((i) => i.status === "completed").map((i) => i.summary), ...(store.get(LS.history) || [])];
  const seen = new Set();
  el.suggestions.innerHTML = "";
  for (const n of names) {
    const k = n.toLowerCase();
    if (seen.has(k) || open.has(k)) continue;
    seen.add(k);
    const o = document.createElement("option");
    o.value = n;
    el.suggestions.append(o);
  }
}

// ---------- rendering ----------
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
  editBtn.addEventListener("click", () => openEdit(item));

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
  const open = items.filter((i) => i.status === "needs_action");
  const done = items.filter((i) => i.status === "completed");
  el.open.replaceChildren(...open.map(itemRow));
  el.done.replaceChildren(...done.map(itemRow));
  el.empty.hidden = open.length > 0;
  el.doneSection.hidden = done.length === 0;
  el.doneCount.textContent = `(${done.length})`;
  renderSuggestions();
}

// Drag to reorder (pointer events: works with touch and mouse).
function enableDrag(li, handle) {
  handle.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    li.classList.add("dragging");
    const onMove = (ev) => {
      const over = document.elementFromPoint(ev.clientX, ev.clientY)?.closest("#open-items .item");
      if (!over || over === li) return;
      const r = over.getBoundingClientRect();
      over.parentNode.insertBefore(li, ev.clientY < r.top + r.height / 2 ? over : over.nextSibling);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      li.classList.remove("dragging");
      const prev = li.previousElementSibling?.dataset.uid ?? null;
      const before = items.filter((i) => i.status === "needs_action");
      const idx = before.findIndex((i) => i.uid === li.dataset.uid);
      const oldPrev = idx > 0 ? before[idx - 1].uid : null;
      if (prev !== oldPrev) move(li.dataset.uid, prev);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  });
}

// ---------- UI wiring ----------
el.addForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const v = el.addInput.value;
  el.addInput.value = "";
  addItem(v);
  el.addInput.focus();
});
el.clearDone.addEventListener("click", clearDone);

el.menuBtn.addEventListener("click", () => {
  el.connectedTo.textContent = `Connected to ${auth?.data.hassUrl || ""}`;
  el.menu.showModal();
});
el.menuClose.addEventListener("click", () => el.menu.close());
el.listSelect.addEventListener("change", async () => {
  entityId = el.listSelect.value;
  store.set(LS.entity, entityId);
  el.title.textContent = el.listSelect.selectedOptions[0].textContent;
  document.title = el.title.textContent;
  await subscribe();
});
el.logout.addEventListener("click", async () => {
  if (!confirm("Log out on this device?")) return;
  try { if (!store.get(LS.llt)) await auth?.revoke(); } catch {}
  try { conn?.close(); } catch {}
  store.set(LS.tokens, null); store.set(LS.llt, null);
  el.menu.close();
  showSetup();
});

function openEdit(item) {
  editingUid = item.uid;
  el.editName.value = item.summary;
  el.edit.showModal();
  el.editName.focus();
}
el.editForm.addEventListener("submit", () => {
  const name = el.editName.value.trim();
  const item = items.find((i) => i.uid === editingUid);
  if (item && name && name !== item.summary) rename(editingUid, name);
});
el.editCancel.addEventListener("click", () => el.edit.close());
el.editDelete.addEventListener("click", () => { el.edit.close(); remove(editingUid); });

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
  if (document.visibilityState === "visible" && conn?.connected) subscribe().catch(() => {});
});

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}

start();
