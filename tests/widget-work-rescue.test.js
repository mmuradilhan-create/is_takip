import test from "node:test";
import assert from "node:assert/strict";
import { createRecord } from "../src/model.js";
import { createWidgetWork } from "../src/widget-work.js";
import { createWorkspaceStore } from "../src/workspace-store.js";
import { createWorkSessionStore } from "../src/work-session-store.js";

const KEY = "is-takip-v1";
const map = new Map();
const storage = {
  getItem: (k) => (map.has(k) ? map.get(k) : null),
  setItem: (k, v) => map.set(k, String(v)),
  removeItem: (k) => map.delete(k),
  key: (i) => [...map.keys()][i] ?? null,
  get length() {
    return map.size;
  },
};
const timers = new Map();
let tid = 0;
function el(name) {
  const listeners = {};
  const e = {
    name,
    dataset: {},
    hidden: false,
    textContent: "",
    innerHTML: "",
    value: "",
    disabled: false,
    style: {},
    placeholder: "",
    title: "",
    focus() {},
    setAttribute() {},
    removeAttribute() {},
    getAttribute() {
      return null;
    },
    addEventListener(t, f) {
      (listeners[t] ||= []).push(f);
    },
    removeEventListener() {},
    fire(t, ev) {
      for (const f of listeners[t] || []) f(ev);
    },
    contains: () => false,
    querySelector: (s) => cache(s),
    querySelectorAll: () => [],
    closest: () => null,
  };
  return e;
}
const els = new Map();
const cache = (s) => {
  if (!els.has(s)) els.set(s, el(s));
  return els.get(s);
};
const document = {
  getElementById: (id) =>
    id === "widget-workbench"
      ? cache("root")
      : id === "widget-reminder-button"
        ? null
        : null,
  activeElement: null,
  addEventListener() {},
  removeEventListener() {},
  createElement: () => el("x"),
  head: { append() {} },
};
const root = cache("root");
const window = {
  localStorage: storage,
  setTimeout: (f) => {
    const id = ++tid;
    timers.set(id, f);
    return id;
  },
  clearTimeout: (id) => timers.delete(id),
  setInterval: () => 0,
  clearInterval() {},
  location: { protocol: "http:", search: "" },
  addEventListener() {},
  removeEventListener() {},
  document,
};
const runTimers = () => {
  for (const [id, f] of [...timers]) {
    timers.delete(id);
    f();
  }
};

// The main window finishes the widget's work before the widget's note was
// saved: the words go to the Notes, and the widget can start another work.
test("a widget note that can no longer be saved with its work goes to the notes", () => {
  const records = [
    createRecord({ id: "a", title: "İş A" }),
    createRecord({ id: "b", title: "İş B" }),
  ];
  storage.setItem(KEY, JSON.stringify({ version: 1, records }));
  const messages = [];
  const work = createWidgetWork({
    document,
    window,
    storageKey: KEY,
    preferencesKey: `${KEY}-preferences`,
    onMessage: (message) => messages.push(message),
  });
  const click = (wb, id) =>
    root.fire("click", {
      target: { closest: () => ({ dataset: { wb, id }, disabled: false }) },
    });
  root.contains = () => true;
  const note = cache("#widget-work-note");
  const sessions = () => JSON.parse(storage.getItem(KEY)).odak?.workSessions;
  click("start", "a");
  assert.equal(sessions().currentId, "a");
  note.value = "widget text";
  note.fire("input", { target: note });
  // Another window finishes A first.
  const other = createWorkspaceStore({ storage, key: KEY });
  const otherSessions = createWorkSessionStore({
    storage: other.sessionStorage,
  });
  otherSessions.synchronize();
  assert.equal(
    otherSessions.finish("a", otherSessions.get("a").sessionId),
    true,
  );
  work.refresh();
  runTimers();
  const notes = JSON.parse(storage.getItem(KEY)).odak.notes;
  assert.deepEqual(
    notes.map((entry) => entry.text),
    ["Kaydedilemeyen çalışma notu · İş A\nwidget text"],
  );
  assert.deepEqual(messages, ["Kaydedilemeyen çalışma notu Notlar’a eklendi."]);
  // Starting another work is not blocked any more.
  click("start", "b");
  assert.equal(sessions().currentId, "b");
});
