// ==UserScript==
// @name         Babbel Availability Helper (Final: v7 painter + v8 delete-all + v9 resize)
// @namespace    babbel-avail
// @version      2.0.0
// @description  Floating draggable + resizable panel. Drag-paint slot selector (persisted). Add Selected, Delete Selected, Delete All (visible week), Submit.
// @match        https://my.babbel.com/en/live-teachers/calendar
// @grant        none
// ==/UserScript==

/**
 * - painting works well
 * -delete all works correctly
 * 
 * TODOs:
 *  - when opening the slot selector, make it pop out into a fairly large window that fits everything
    - doesn't work for other weeks...
    - selection needs to persist across browser sessions
    - why does gui get in the way of clicking now?
    - stop button to stop adding or deleting classes mid process
    - delete day
    - delete month
    - add delete button on babbel UI that allows you to select the slots you want to delete and will run after hitting "submit delete"
    - should be able to just input selection and apply it across every week, not a selection just for one week...
    - ability to add selection to the entire month, not just one week at a time. will need to click "next week" arrow button
    - handle partial weeks (first and last week of the month...)
    - ability to show blocked out slots when it's booked on cambly or private? will need to persist across sessions too
 */

(() => {
  "use strict";

  // =========================
  // STORAGE KEYS
  // =========================
  const LS = {
    panelPos: "bb_avail_panel_pos_final_v1",
    panelSize: "bb_avail_panel_size_final_v1",
    selection: "bb_avail_selection_final_v1",
    pickerOpen: "bb_avail_picker_open_final_v1",
  };

  // =========================
  // TIMING (tweak if needed)
  // =========================
  const T = {
    waitPopup: 1800,
    waitPopupClose: 1800,
    waitButton: 1400,
    stepGap: 60,
    retryGap: 120,
  };

  // =========================
  // Utils
  // =========================
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

  async function waitFor(fn, { timeout = 2000, interval = 50 } = {}) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      const v = fn();
      if (v) return v;
      await sleep(interval);
    }
    return null;
  }

  function qs(sel, root = document) {
    return root.querySelector(sel);
  }
  function qsa(sel, root = document) {
    return [...root.querySelectorAll(sel)];
  }

  function findButtonByExactText(text) {
    const t = text.trim();
    return qsa("button").find((b) => ((b.innerText || "").trim() === t));
  }

  function findButtonByTextContains(needle) {
    const n = needle.trim();
    return qsa("button").find((b) => ((b.innerText || "").trim().includes(n)));
  }

  function dispatchMouse(el, type, { x, y }) {
    el.dispatchEvent(
      new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: x,
        clientY: y,
        buttons: 1,
      })
    );
  }

  function clickAtPoint(x, y) {
    const target = document.elementFromPoint(x, y) || document.body;
    dispatchMouse(target, "mousedown", { x, y });
    dispatchMouse(target, "mouseup", { x, y });
    dispatchMouse(target, "click", { x, y });
  }

  function clickCenter(el) {
    const r = el.getBoundingClientRect();
    const x = r.left + r.width * 0.5;
    const y = r.top + Math.min(r.height * 0.5, 10);
    clickAtPoint(x, y);
  }

  // =========================
  // Calendar DOM helpers
  // =========================
  function isCalendarWeekViewPresent() {
    return !!qs(".fc-timeGridWeek-view, .fc-timegrid");
  }

  function getDayColRect(dateISO) {
    const col = qs(`td.fc-timegrid-col[data-date="${dateISO}"]`);
    return col ? col.getBoundingClientRect() : null;
  }

  function getHourLaneRect(hourHHMM) {
    const key = `${hourHHMM}:00`; // lane uses 09:00:00
    const lane = qs(`td.fc-timegrid-slot-lane[data-time="${key}"]`);
    return lane ? lane.getBoundingClientRect() : null;
  }

  function getCurrentWeekDates() {
    const cells = qsa("th.fc-col-header-cell[data-date]");
    return cells.map((c) => c.getAttribute("data-date")).filter(Boolean);
  }

  // =========================
  // Popup helpers (more robust)
  // =========================
  function getPopupRoot() {
    return qs('div[data-floating-ui-portal]');
  }

  async function waitForPopupTitleExact(text, timeout = T.waitPopup) {
    return waitFor(() => {
      const root = getPopupRoot() || document;
      const hs = qsa("h3", root);
      return hs.find((h) => ((h.innerText || "").trim() === text)) || null;
    }, { timeout, interval: 25 });
  }

  async function waitForPopupTitleStartsWith(prefix, timeout = T.waitPopup) {
    return waitFor(() => {
      const root = getPopupRoot() || document;
      const hs = qsa("h3", root);
      return hs.find((h) => ((h.innerText || "").trim().startsWith(prefix))) || null;
    }, { timeout, interval: 25 });
  }

  async function clickPopupCloseIfAny() {
    const root = getPopupRoot() || document;
    const closeBtn = qs('button[title="close"]', root) || qs('button[aria-label="close"]', root);
    if (closeBtn) closeBtn.click();
    await sleep(30);
  }

  async function openSlotPopupByCoords(dateISO, hourHHMM) {
    const dayRect = getDayColRect(dateISO);
    const laneRect = getHourLaneRect(hourHHMM);
    if (!dayRect || !laneRect) return { ok: false, reason: "missing_rect" };

    const x = dayRect.left + dayRect.width * 0.5;
    const y = laneRect.top + laneRect.height * 0.5;

    clickAtPoint(x, y);

    const add = await waitForPopupTitleExact("Add availability", T.waitPopup);
    if (add) return { ok: true, kind: "add" };

    const avail = await waitForPopupTitleStartsWith("Available", T.waitPopup);
    if (avail) return { ok: true, kind: "available" };

    return { ok: false, reason: "popup_not_opened" };
  }

  async function clickPopupAdd() {
    const addBtn = await waitFor(() => {
      const root = getPopupRoot() || document;
      return qsa("button", root).find((b) => ((b.innerText || "").trim() === "Add")) || null;
    }, { timeout: T.waitButton, interval: 25 });

    if (!addBtn) return { ok: false, reason: "add_button_not_found" };

    addBtn.click();

    await waitFor(
      () => !qsa("h3").some((h) => ((h.innerText || "").trim() === "Add availability")),
      { timeout: T.waitPopupClose, interval: 25 }
    );

    return { ok: true };
  }

  async function clickPopupDelete() {
    const delBtn = await waitFor(() => {
      const root = getPopupRoot() || document;
      return qs('button[title="Delete availability"]', root);
    }, { timeout: T.waitButton, interval: 25 });

    if (!delBtn) return { ok: false, reason: "delete_button_not_found" };

    delBtn.click();

    await waitFor(
      () => {
        const root = getPopupRoot() || document;
        return !qs('button[title="Delete availability"]', root);
      },
      { timeout: T.waitPopupClose, interval: 25 }
    );

    return { ok: true };
  }

  async function clickSubmitAvailability() {
    const btn = await waitFor(
      () => findButtonByTextContains("Submit availability for"),
      { timeout: 2500, interval: 50 }
    );
    if (!btn) return { ok: false, reason: "submit_not_found" };

    btn.click();
    return { ok: true };
  }

  // =========================
  // v8 DELETE ALL (correct):
  // delete only rendered availability blocks (does NOT click every grid cell)
  // =========================
  function getVisibleAvailabilityAnchors() {
    const boxes = qsa('[data-testid="slot-eventbox-free"]');
    const availBoxes = boxes.filter((b) => (b.innerText || "").trim().includes("Available"));
    const anchors = availBoxes.map((b) => b.closest("a.fc-event")).filter(Boolean);
    return [...new Set(anchors)];
  }

  async function deleteOneAnchor(anchor) {
    clickCenter(anchor);

    const delBtn = await waitFor(() => {
      const root = getPopupRoot() || document;
      return qs('button[title="Delete availability"]', root);
    }, { timeout: 1200, interval: 25 });

    if (!delBtn) return { ok: false, reason: "delete_button_not_found" };

    delBtn.click();

    const closed = await waitFor(() => {
      const root = getPopupRoot() || document;
      return !qs('button[title="Delete availability"]', root);
    }, { timeout: 1500, interval: 25 });

    if (!closed) return { ok: false, reason: "popup_not_closed" };

    await sleep(80);
    return { ok: true };
  }

  // =========================
  // Selection model (persisted)
  // =========================
  let selection = new Set(); // key = `${dateISO}|${hourHHMM}`
  const HOURS = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, "0") + ":00");

  function parseKey(k) {
    const [dateISO, hourHHMM] = k.split("|");
    return { dateISO, hourHHMM };
  }

  function saveSelection() {
    try { localStorage.setItem(LS.selection, JSON.stringify([...selection])); } catch {}
  }

  function loadSelection() {
    try {
      const raw = localStorage.getItem(LS.selection);
      if (!raw) return;
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) selection = new Set(arr);
    } catch {}
  }

  function getPickerOpen() {
    try { return localStorage.getItem(LS.pickerOpen) === "1"; } catch { return false; }
  }
  function setPickerOpen(v) {
    try { localStorage.setItem(LS.pickerOpen, v ? "1" : "0"); } catch {}
  }

  // =========================
  // UI helpers
  // =========================
  const el = (tag, props = {}, children = []) => {
    const node = document.createElement(tag);
    Object.assign(node, props);
    for (const c of children) node.append(c);
    return node;
  };

  // =========================
  // Styles
  // =========================
  const style = el("style", {
    textContent: `
      #bb-avail-panel {
        position: fixed;
        z-index: 2147483647;
        background: rgba(20,20,20,0.92);
        color: #fff;
        border: 1px solid rgba(255,255,255,0.12);
        border-radius: 12px;
        box-shadow: 0 10px 28px rgba(0,0,0,.35);
        overflow: hidden;
        backdrop-filter: blur(6px);

        min-width: 360px;
        min-height: 220px;
        resize: both;          /* v9 feature */
      }
      #bb-avail-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 10px 12px;
        cursor: move;
        user-select: none;
        background: rgba(255,255,255,0.06);
        font: 13px/1.2 system-ui, -apple-system, Segoe UI, Roboto, Arial;
      }
      #bb-avail-body {
        padding: 10px 12px 12px;
        font: 12px/1.35 system-ui, -apple-system, Segoe UI, Roboto, Arial;
        height: calc(100% - 42px);
        box-sizing: border-box;
        overflow: auto;
      }
      .bb-row { display:flex; gap:8px; margin-top:8px; flex-wrap: wrap; align-items: center; }
      .bb-btn {
        background: #fe4d01;
        border: 0;
        color: #fff;
        border-radius: 10px;
        padding: 8px 10px;
        cursor: pointer;
        font-weight: 800;
      }
      .bb-btn.secondary { background: rgba(255,255,255,0.14); font-weight: 800; }
      .bb-btn.ghost { background: transparent; border: 1px solid rgba(255,255,255,0.18); }
      .bb-btn.danger { background: #d4382e; }
      .bb-btn:active { transform: translateY(1px); }
      .bb-btn[disabled] { opacity: .5; cursor: not-allowed; }
      .bb-small { opacity: .85; font-size: 11px; }
      .bb-muted { opacity: .7; }

      #bb-slot-grid {
        margin-top: 10px;
        border: 1px solid rgba(255,255,255,0.14);
        border-radius: 10px;
        overflow: hidden;
      }
      .bb-grid-head {
        display: grid;
        grid-template-columns: 72px repeat(7, 1fr);
        background: rgba(255,255,255,0.06);
        border-bottom: 1px solid rgba(255,255,255,0.10);
        font-weight: 800;

        position: sticky;   /* sticky header inside scroll area */
        top: 0;
        z-index: 2;
      }
      .bb-grid-head div {
        padding: 6px 8px;
        font-size: 11px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .bb-grid-body {
        display: grid;
        grid-template-columns: 72px repeat(7, 1fr);
        max-height: 360px;
        overflow: auto;
      }
      .bb-time {
        padding: 6px 8px;
        font-size: 11px;
        background: rgba(255,255,255,0.03);
        border-right: 1px solid rgba(255,255,255,0.08);
        border-bottom: 1px solid rgba(255,255,255,0.06);
        position: sticky;
        left: 0;
        z-index: 1;
      }
      .bb-cell {
        border-bottom: 1px solid rgba(255,255,255,0.06);
        border-right: 1px solid rgba(255,255,255,0.06);
        height: 26px;
        cursor: pointer;
        background: rgba(0,0,0,0.10);
      }
      .bb-cell:hover { background: rgba(255,255,255,0.06); }
      .bb-cell.selected { background: rgba(254,77,1,0.40); }
      .bb-cell.selected:hover { background: rgba(254,77,1,0.52); }
      #bb-picker-wrap[hidden] { display: none !important; }
    `,
  });
  document.documentElement.appendChild(style);

  // =========================
  // Build GUI (single)
  // =========================
  const header = el("div", { id: "bb-avail-header" }, [
    el("div", { textContent: "Babbel Availability" }),
    el("div", { className: "bb-small bb-muted", textContent: "Drag + resize me" }),
  ]);

  const statusLine = el("div", {
    className: "bb-small bb-muted",
    textContent: "Ready.",
  });

  const btnAdd = el("button", { className: "bb-btn", textContent: "Add Selected" });
  const btnDelSel = el("button", { className: "bb-btn ghost", textContent: "Delete Selected" });
  const btnDelAll = el("button", { className: "bb-btn danger", textContent: "Delete All (Week)" });
  const btnSubmit = el("button", { className: "bb-btn secondary", textContent: "Submit" });

  const btnTogglePicker = el("button", {
    className: "bb-btn secondary",
    textContent: "Show Slot Picker",
    title: "Show/hide the selector grid",
  });

  const btnClear = el("button", { className: "bb-btn secondary", textContent: "Clear Selection" });
  const btnRefresh = el("button", { className: "bb-btn secondary", textContent: "Refresh Picker" });

  const selectedCount = el("div", { className: "bb-small", textContent: "Selected: 0" });
  const slotGrid = el("div", { id: "bb-slot-grid" });

  const pickerHelp = el("div", { className: "bb-small bb-muted" }, [
    document.createTextNode("Drag to select. Start drag on a selected cell to erase. "),
    document.createTextNode("If blank, open week view then click "),
    el("b", { textContent: "Refresh Picker" }),
    document.createTextNode("."),
  ]);

  const pickerWrap = el("div", { id: "bb-picker-wrap" }, [
    pickerHelp,
    el("div", { className: "bb-row" }, [btnRefresh, btnClear, selectedCount]),
    slotGrid,
  ]);

  const body = el("div", { id: "bb-avail-body" }, [
    el("div", { className: "bb-row" }, [btnAdd, btnDelSel, btnDelAll, btnSubmit]),
    el("div", { className: "bb-row" }, [btnTogglePicker]),
    pickerWrap,
    el("div", { style: "margin-top: 10px;" }, [statusLine]),
  ]);

  const panel = el("div", { id: "bb-avail-panel" }, [header, body]);
  document.body.appendChild(panel);

  // =========================
  // Draggable + position persistence
  // =========================
  const defaultPos = { left: window.innerWidth - 560, top: 80 };
  const pos = (() => {
    try {
      const raw = localStorage.getItem(LS.panelPos);
      const p = raw ? JSON.parse(raw) : null;
      if (p && typeof p.left === "number" && typeof p.top === "number") return p;
    } catch {}
    return defaultPos;
  })();

  function applyPos() {
    const maxLeft = window.innerWidth - panel.offsetWidth - 10;
    const maxTop = window.innerHeight - panel.offsetHeight - 10;
    panel.style.left = clamp(pos.left, 10, Math.max(10, maxLeft)) + "px";
    panel.style.top = clamp(pos.top, 10, Math.max(10, maxTop)) + "px";
  }
  applyPos();

  let dragging = false;
  let startX = 0, startY = 0, startLeft = 0, startTop = 0;

  header.addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    dragging = true;
    startX = e.clientX;
    startY = e.clientY;
    startLeft = pos.left;
    startTop = pos.top;
    e.preventDefault();
  });

  window.addEventListener("mousemove", (e) => {
    if (!dragging) return;
    pos.left = startLeft + (e.clientX - startX);
    pos.top = startTop + (e.clientY - startY);
    applyPos();
  });

  window.addEventListener("mouseup", () => {
    if (!dragging) return;
    dragging = false;
    try { localStorage.setItem(LS.panelPos, JSON.stringify(pos)); } catch {}
  });

  // =========================
  // Resizable persistence (v9)
  // =========================
  const defaultSize = { width: 560, height: 560 };

  function loadSize() {
    try {
      const raw = localStorage.getItem(LS.panelSize);
      const s = raw ? JSON.parse(raw) : null;
      if (s && typeof s.width === "number" && typeof s.height === "number") return s;
    } catch {}
    return defaultSize;
  }

  const size = loadSize();
  panel.style.width = `${size.width}px`;
  panel.style.height = `${size.height}px`;

  const ro = new ResizeObserver(() => {
    const r = panel.getBoundingClientRect();
    try {
      localStorage.setItem(LS.panelSize, JSON.stringify({ width: Math.round(r.width), height: Math.round(r.height) }));
    } catch {}
    // keep panel inside viewport after resize
    applyPos();
  });
  ro.observe(panel);

  // =========================
  // Slot selector grid (v7 drag paint)
  // =========================
  function updateSelectedCount() {
    selectedCount.textContent = `Selected: ${selection.size}`;
  }

  function setStatus(msg) {
    statusLine.textContent = msg;
  }

  function buildGrid() {
    if (pickerWrap.hidden) return;

    slotGrid.innerHTML = "";

    if (!isCalendarWeekViewPresent()) {
      slotGrid.append(
        el("div", { className: "bb-small", style: "padding:10px;" }, [
          document.createTextNode("Open the Babbel "),
          el("b", { textContent: "Calendar week view" }),
          document.createTextNode(" first, then click Refresh Picker."),
        ])
      );
      return;
    }

    const weekDates = getCurrentWeekDates();
    if (weekDates.length !== 7) {
      slotGrid.append(
        el("div", { className: "bb-small", style: "padding:10px;" }, [
          document.createTextNode("Week columns not detected yet. Click Refresh Picker."),
        ])
      );
      return;
    }

    const head = el("div", { className: "bb-grid-head" });
    head.append(el("div", { textContent: "" }));

    // Use weekday labels (NOT numeric dates-only) — keep the “nice” v7 behavior
    for (const d of weekDates) {
      const dt = new Date(d + "T00:00:00");
      const label = dt.toLocaleDateString(undefined, { weekday: "short" }); // Mon, Tue...
      head.append(el("div", { textContent: label }));
    }

    const bodyGrid = el("div", { className: "bb-grid-body" });

    let isDraggingSel = false;
    let dragMode = null; // "select" | "deselect"

    const setCellSelected = (cell, selected) => {
      const k = cell.dataset.key;
      if (!k) return;
      if (selected) {
        selection.add(k);
        cell.classList.add("selected");
      } else {
        selection.delete(k);
        cell.classList.remove("selected");
      }
      updateSelectedCount();
    };

    const applyDrag = (cell) => {
      if (!isDraggingSel || !cell.classList.contains("bb-cell")) return;
      if (dragMode === "select") setCellSelected(cell, true);
      if (dragMode === "deselect") setCellSelected(cell, false);
    };

    for (const hour of HOURS) {
      bodyGrid.append(el("div", { className: "bb-time", textContent: hour }));

      for (const dateISO of weekDates) {
        const k = `${dateISO}|${hour}`;
        const cell = el("div", {
          className: "bb-cell" + (selection.has(k) ? " selected" : ""),
        });
        cell.dataset.key = k;

        cell.addEventListener("mousedown", (e) => {
          e.preventDefault();
          isDraggingSel = true;
          const currentlySelected = selection.has(k);
          if (currentlySelected) {
            dragMode = "deselect";
            setCellSelected(cell, false);
          } else {
            dragMode = "select";
            setCellSelected(cell, true);
          }
        });

        cell.addEventListener("mouseenter", () => applyDrag(cell));
        cell.addEventListener("mouseup", () => {
          isDraggingSel = false;
          dragMode = null;
          saveSelection();
        });

        bodyGrid.append(cell);
      }
    }

    window.addEventListener("mouseup", () => {
      if (isDraggingSel) {
        isDraggingSel = false;
        dragMode = null;
        saveSelection();
      }
    }, { once: true });

    slotGrid.append(head, bodyGrid);
    updateSelectedCount();
  }

  function clearSelection() {
    selection.clear();
    saveSelection();
    buildGrid();
    setStatus("Selection cleared.");
  }

  function refreshPicker() {
    buildGrid();
    const weekDates = getCurrentWeekDates();
    if (isCalendarWeekViewPresent() && weekDates.length === 7) setStatus("Picker refreshed.");
    else setStatus("Still not detecting week view. Make sure you're on week calendar view.");
  }

  // =========================
  // Actions (Add / Delete Selected)
  // =========================
  let running = false;

  function setButtonsDisabled(disabled) {
    [btnAdd, btnDelSel, btnDelAll, btnSubmit, btnTogglePicker, btnClear, btnRefresh].forEach(
      (b) => (b.disabled = disabled)
    );
  }

  async function runAddSelected() {
    if (running) return;
    if (selection.size === 0) return setStatus("Nothing selected.");
    if (!isCalendarWeekViewPresent()) return setStatus("Open calendar week view first.");

    running = true;
    setButtonsDisabled(true);

    try {
      setStatus(`Adding ${selection.size} slots…`);

      const items = [...selection]
        .map(parseKey)
        .sort((a, b) =>
          a.dateISO !== b.dateISO
            ? a.dateISO.localeCompare(b.dateISO)
            : a.hourHHMM.localeCompare(b.hourHHMM)
        );

      let done = 0;

      for (const { dateISO, hourHHMM } of items) {
        let opened = await openSlotPopupByCoords(dateISO, hourHHMM);

        if (!opened.ok) {
          await sleep(T.retryGap);
          await clickPopupCloseIfAny();
          opened = await openSlotPopupByCoords(dateISO, hourHHMM);
          if (!opened.ok) {
            setStatus(`❌ Can't open popup for ${dateISO} ${hourHHMM}. Stopping.`);
            return;
          }
        }

        const title = await waitForPopupTitleExact("Add availability", T.waitPopup);
        if (!title) {
          await clickPopupCloseIfAny();
          done++;
          await sleep(T.stepGap);
          continue;
        }

        const added = await clickPopupAdd();
        if (!added.ok) {
          setStatus(`❌ Couldn't click Add for ${dateISO} ${hourHHMM}.`);
          return;
        }

        done++;
        if (done % 10 === 0) setStatus(`Adding… ${done}/${items.length}`);
        await sleep(T.stepGap);
      }

      setStatus(`✅ Added drafts for ${selection.size} slots. (Hit Submit when ready)`);
    } finally {
      running = false;
      setButtonsDisabled(false);
    }
  }

  async function runDeleteSelected() {
    if (running) return;
    if (selection.size === 0) return setStatus("Nothing selected.");
    if (!isCalendarWeekViewPresent()) return setStatus("Open calendar week view first.");

    running = true;
    setButtonsDisabled(true);

    try {
      setStatus(`Deleting ${selection.size} slots…`);

      const items = [...selection]
        .map(parseKey)
        .sort((a, b) =>
          a.dateISO !== b.dateISO
            ? a.dateISO.localeCompare(b.dateISO)
            : a.hourHHMM.localeCompare(b.hourHHMM)
        );

      let done = 0;

      for (const { dateISO, hourHHMM } of items) {
        let opened = await openSlotPopupByCoords(dateISO, hourHHMM);

        if (!opened.ok) {
          await sleep(T.retryGap);
          await clickPopupCloseIfAny();
          opened = await openSlotPopupByCoords(dateISO, hourHHMM);
          if (!opened.ok) {
            setStatus(`❌ Can't open popup for ${dateISO} ${hourHHMM}. Stopping.`);
            return;
          }
        }

        const availTitle = await waitForPopupTitleStartsWith("Available", T.waitPopup);
        if (!availTitle) {
          await clickPopupCloseIfAny();
          done++;
          await sleep(T.stepGap);
          continue;
        }

        const del = await clickPopupDelete();
        if (!del.ok) {
          setStatus(`❌ Delete button not found for ${dateISO} ${hourHHMM}.`);
          return;
        }

        done++;
        if (done % 10 === 0) setStatus(`Deleting… ${done}/${items.length}`);
        await sleep(T.stepGap);
      }

      setStatus(`✅ Delete Selected complete.`);
    } finally {
      running = false;
      setButtonsDisabled(false);
    }
  }

  // =========================
  // DELETE ALL (visible week) — v8 correct behavior
  // =========================
  async function runDeleteAllVisibleWeek() {
    if (running) return;
    if (!isCalendarWeekViewPresent()) return setStatus("Open calendar week view first.");

    running = true;
    setButtonsDisabled(true);

    try {
      setStatus("Deleting ALL visible submitted availability in this week…");

      let deleted = 0;
      let idleCycles = 0;

      while (true) {
        const anchors = getVisibleAvailabilityAnchors();

        if (!anchors.length) {
          setStatus(`✅ Done. Deleted ${deleted}.`);
          return;
        }

        const res = await deleteOneAnchor(anchors[0]);

        if (res.ok) {
          deleted++;
          idleCycles = 0;
          if (deleted % 10 === 0) setStatus(`Deleted ${deleted}… remaining visible=${getVisibleAvailabilityAnchors().length}`);
          await sleep(40);
          continue;
        }

        idleCycles++;
        setStatus(`⚠️ Hiccup: ${res.reason} (idle ${idleCycles})`);

        await clickPopupCloseIfAny();
        await sleep(150);

        if (idleCycles >= 10) {
          setStatus("⛔ Stopping to avoid infinite loop. Tip: click one availability manually and try again.");
          return;
        }
      }
    } finally {
      running = false;
      setButtonsDisabled(false);
    }
  }

  async function runSubmit() {
    if (running) return;
    running = true;
    setButtonsDisabled(true);

    try {
      setStatus("Submitting…");
      const res = await clickSubmitAvailability();
      if (!res.ok) setStatus("❌ Submit button not found.");
      else setStatus("✅ Clicked Submit. Watch UI for confirmation.");
    } finally {
      running = false;
      setButtonsDisabled(false);
    }
  }

  // =========================
  // Wire UI
  // =========================
  btnAdd.addEventListener("click", runAddSelected);
  btnDelSel.addEventListener("click", runDeleteSelected);

  btnDelAll.addEventListener("click", () => {
    const ok = confirm(
      "Delete ALL submitted availability blocks that are currently visible in the WEEK view?\n\nThis will NOT click empty slots — it only deletes real 'Available' blocks."
    );
    if (ok) runDeleteAllVisibleWeek();
  });

  btnSubmit.addEventListener("click", runSubmit);

  btnTogglePicker.addEventListener("click", () => {
    const willOpen = pickerWrap.hidden;
    pickerWrap.hidden = !willOpen;
    btnTogglePicker.textContent = willOpen ? "Hide Slot Picker" : "Show Slot Picker";
    setPickerOpen(willOpen);
    if (willOpen) buildGrid();
    setStatus(willOpen ? "Slot picker shown." : "Slot picker hidden.");
  });

  btnClear.addEventListener("click", clearSelection);
  btnRefresh.addEventListener("click", refreshPicker);

  // =========================
  // Init
  // =========================
  loadSelection();
  updateSelectedCount();

  // picker hidden by default (and remembered)
  const initialOpen = getPickerOpen(); // default false if unset
  pickerWrap.hidden = !initialOpen;
  btnTogglePicker.textContent = initialOpen ? "Hide Slot Picker" : "Show Slot Picker";
  if (initialOpen) buildGrid();

  setStatus("Ready.");
  console.log("Babbel Availability Helper loaded (final merge).");
})();
