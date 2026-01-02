// ==UserScript==
// @name         Babbel Availability Helper (Week Slot Picker + Add/Delete)
// @namespace    babbel-avail
// @version      1.0
// @match        https://my.babbel.com/en/live-teachers/calendar
// @grant        none
// ==/UserScript==

/**
 * - changed ui look. I don't like the dark look. 
  - separated guis which i didn't like
 * - don't need preset
 */

(() => {
  "use strict";

  // =========================
  // CONFIG
  // =========================
  const LS = {
    panelPos: "bb_avail_panel_pos_v1",
    selection: "bb_avail_selection_v1",
  };

  // Fast-but-safe timings (ms)
  const T = {
    waitPopup: 2500,
    waitPopupClose: 2500,
    waitButton: 2000,
    stepGap: 80,
    retryGap: 150,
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

  function findButtonByExactText(text) {
    const btns = [...document.querySelectorAll("button")];
    return btns.find((b) => ((b.innerText || "").trim() === text));
  }
  function findButtonByTextContains(needle) {
    const btns = [...document.querySelectorAll("button")];
    return btns.find((b) => ((b.innerText || "").trim().includes(needle)));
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

  function getHourLaneRect(hourHHMM) {
    const timeKey = `${hourHHMM}:00`; // "09:00:00"
    const lane = document.querySelector(
      `td.fc-timegrid-slot-lane[data-time="${timeKey}"]`
    );
    return lane ? lane.getBoundingClientRect() : null;
  }

  function getDayColRect(dateISO) {
    const col = document.querySelector(`td.fc-timegrid-col[data-date="${dateISO}"]`);
    return col ? col.getBoundingClientRect() : null;
  }

  function getCurrentWeekDates() {
    // In the week header: th.fc-col-header-cell has data-date="YYYY-MM-DD"
    const cells = [...document.querySelectorAll("th.fc-col-header-cell[data-date]")];
    const dates = cells.map((c) => c.getAttribute("data-date")).filter(Boolean);
    // Usually Mon..Sun (7)
    return dates;
  }

  function isCalendarWeekViewPresent() {
    return !!document.querySelector(".fc-timeGridWeek-view, .fc-timegrid");
  }

  // =========================
  // Popup helpers
  // =========================
  async function waitForPopupTitle(text, timeout = T.waitPopup) {
    return waitFor(
      () =>
        [...document.querySelectorAll("h3")].find(
          (h) => (h.innerText || "").trim() === text
        ),
      { timeout, interval: 50 }
    );
  }

  async function clickPopupCloseIfAny() {
    const closeBtn =
      document.querySelector('button[title="close"]') ||
      document.querySelector('button[aria-label="close"]');
    if (closeBtn) closeBtn.click();
    await sleep(50);
  }

  async function openSlotPopupByCoords(dateISO, hourHHMM) {
    const dayRect = getDayColRect(dateISO);
    const laneRect = getHourLaneRect(hourHHMM);

    if (!dayRect || !laneRect) return { ok: false, reason: "missing_rect" };

    const x = dayRect.left + dayRect.width * 0.5;
    const y = laneRect.top + laneRect.height * 0.5;

    const target = document.elementFromPoint(x, y) || document.body;

    // Some UIs react better to pointer-ish sequence
    dispatchMouse(target, "mousedown", { x, y });
    dispatchMouse(target, "mouseup", { x, y });
    dispatchMouse(target, "click", { x, y });

    // Two possible titles:
    // - "Add availability" when clicking empty slot
    // - "Available (submitted)" when clicking existing availability
    const add = await waitForPopupTitle("Add availability", T.waitPopup);
    if (add) return { ok: true, kind: "add" };

    const avail = await waitFor(
      () =>
        [...document.querySelectorAll("h3")].find((h) =>
          (h.innerText || "").trim().startsWith("Available")
        ),
      { timeout: T.waitPopup, interval: 50 }
    );
    if (avail) return { ok: true, kind: "available" };

    return { ok: false, reason: "popup_not_opened" };
  }

  async function clickPopupAdd() {
    const addBtn = await waitFor(() => findButtonByExactText("Add"), { timeout: T.waitButton });
    if (!addBtn) return { ok: false, reason: "add_button_not_found" };

    addBtn.click();

    // Wait for "Add availability" to disappear
    const closed = await waitFor(
      () =>
        ![...document.querySelectorAll("h3")].some(
          (h) => (h.innerText || "").trim() === "Add availability"
        ),
      { timeout: T.waitPopupClose, interval: 50 }
    );

    return { ok: true, closed };
  }

  async function clickPopupDelete() {
    const delBtn = await waitFor(
      () => document.querySelector('button[title="Delete availability"]'),
      { timeout: T.waitButton, interval: 50 }
    );
    if (!delBtn) return { ok: false, reason: "delete_button_not_found" };

    delBtn.click();

    // Wait for popup to close (h3 "Available..." disappears)
    const closed = await waitFor(
      () =>
        ![...document.querySelectorAll("h3")].some((h) =>
          (h.innerText || "").trim().startsWith("Available")
        ),
      { timeout: T.waitPopupClose, interval: 50 }
    );

    return { ok: true, closed };
  }

  async function clickSubmitAvailability() {
    const btn = await waitFor(
      () => findButtonByTextContains("Submit availability for"),
      { timeout: 2500, interval: 50 }
    );
    if (!btn) return { ok: false, reason: "submit_not_found" };

    const disabled =
      btn.disabled ||
      btn.getAttribute("disabled") !== null ||
      btn.getAttribute("aria-disabled") === "true";

    if (disabled) {
      // It can become enabled after drafts are added / state updates
      await sleep(500);
    }

    btn.click();
    return { ok: true };
  }

  // =========================
  // Selection model
  // =========================
  // Slots stored as: {dateISO, hourHHMM}
  let selection = new Set(); // key = `${dateISO}|${hourHHMM}`

  function keyOf(dateISO, hourHHMM) {
    return `${dateISO}|${hourHHMM}`;
  }
  function parseKey(k) {
    const [dateISO, hourHHMM] = k.split("|");
    return { dateISO, hourHHMM };
  }

  function saveSelection() {
    try {
      localStorage.setItem(LS.selection, JSON.stringify([...selection]));
    } catch {}
  }
  function loadSelection() {
    try {
      const raw = localStorage.getItem(LS.selection);
      if (!raw) return;
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) selection = new Set(arr);
    } catch {}
  }

  // =========================
  // UI (hidden by default + draggable)
  // =========================
  const el = (tag, props = {}, children = []) => {
    const node = document.createElement(tag);
    Object.assign(node, props);
    for (const c of children) node.append(c);
    return node;
  };

  const style = el("style", {
    textContent: `
      #bb-avail-toggle {
        position: fixed;
        right: 10px;
        bottom: 12px;
        z-index: 999999;
        background: #151515;
        color: #fff;
        border: 0;
        border-radius: 999px;
        padding: 8px 10px;
        font: 12px/1.2 system-ui, -apple-system, Segoe UI, Roboto, Arial;
        cursor: pointer;
        box-shadow: 0 6px 18px rgba(0,0,0,.25);
        opacity: 0.88;
      }
      #bb-avail-toggle:hover { opacity: 1; }

      #bb-avail-panel {
        position: fixed;
        width: 420px;
        z-index: 999999;
        background: rgba(20,20,20,0.92);
        color: #fff;
        border: 1px solid rgba(255,255,255,0.12);
        border-radius: 12px;
        box-shadow: 0 10px 28px rgba(0,0,0,.35);
        overflow: hidden;
        display: none; /* hidden by default */
        backdrop-filter: blur(6px);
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
      }

      .bb-row { display:flex; gap:8px; margin-top:8px; flex-wrap: wrap; align-items: center; }
      .bb-btn {
        background: #fe4d01;
        border: 0;
        color: #fff;
        border-radius: 10px;
        padding: 8px 10px;
        cursor: pointer;
        font-weight: 700;
      }
      .bb-btn.secondary { background: rgba(255,255,255,0.14); font-weight: 700; }
      .bb-btn.ghost { background: transparent; border: 1px solid rgba(255,255,255,0.18); }
      .bb-btn:active { transform: translateY(1px); }
      .bb-btn[disabled] { opacity: .5; cursor: not-allowed; }

      .bb-small { opacity: .85; font-size: 11px; }
      .bb-muted { opacity: .7; }

      /* Slot picker */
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
        font-weight: 700;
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
      }
      .bb-time {
        padding: 6px 8px;
        font-size: 11px;
        background: rgba(255,255,255,0.03);
        border-right: 1px solid rgba(255,255,255,0.08);
        border-bottom: 1px solid rgba(255,255,255,0.06);
      }
      .bb-cell {
        border-bottom: 1px solid rgba(255,255,255,0.06);
        border-right: 1px solid rgba(255,255,255,0.06);
        height: 26px;
        cursor: pointer;
        position: relative;
      }
      .bb-cell:hover { background: rgba(255,255,255,0.06); }
      .bb-cell.selected { background: rgba(254,77,1,0.40); }
      .bb-cell.selected:hover { background: rgba(254,77,1,0.52); }
      .bb-legend { display:flex; gap:10px; align-items:center; margin-top: 8px; }
      .bb-dot { width:10px; height:10px; border-radius: 3px; display:inline-block; }
    `
  });
  document.documentElement.appendChild(style);

  const toggleBtn = el("button", { id: "bb-avail-toggle", textContent: "⚙︎ Avail" });

  const closeBtn = el("button", {
    className: "bb-btn secondary",
    textContent: "Hide",
    title: "Hide panel",
  });

  const header = el("div", { id: "bb-avail-header" }, [
    el("div", { textContent: "Babbel Availability" }),
    closeBtn,
  ]);

  const statusLine = el("div", { className: "bb-small bb-muted", textContent: "Ready." });

  const btnAdd = el("button", { className: "bb-btn", textContent: "Add Selected" });
  const btnDel = el("button", { className: "bb-btn ghost", textContent: "Delete Selected" });
  const btnSubmit = el("button", { className: "bb-btn secondary", textContent: "Submit" });
  const btnClear = el("button", { className: "bb-btn secondary", textContent: "Clear Selection" });
  const btnPreset = el("button", { className: "bb-btn secondary", textContent: "Preset: Tue/Wed/Thu 9–13 + 14 + 16" });

  const selectedCount = el("div", { className: "bb-small", textContent: "Selected: 0" });

  const slotGrid = el("div", { id: "bb-slot-grid" });

  const body = el("div", { id: "bb-avail-body" }, [
    el("div", { className: "bb-small" }, [
      document.createTextNode("Hidden by default. Toggle with the pill button or "),
      el("b", { textContent: "Alt+A" }),
      document.createTextNode("."),
    ]),
    el("div", { className: "bb-row" }, [btnAdd, btnDel, btnSubmit]),
    el("div", { className: "bb-row" }, [btnPreset, btnClear, selectedCount]),
    slotGrid,
    el("div", { className: "bb-legend bb-small" }, [
      el("span", {}, [el("span", { className: "bb-dot", style: "background: rgba(254,77,1,0.5)" }), document.createTextNode(" Selected")]),
      el("span", { className: "bb-muted" , style:"margin-left:auto;"}, [document.createTextNode("Tip: click/drag to select.")]),
    ]),
    el("div", { style: "margin-top: 8px;" }, [statusLine]),
  ]);

  const panel = el("div", { id: "bb-avail-panel" }, [header, body]);

  document.body.appendChild(toggleBtn);
  document.body.appendChild(panel);

  const showPanel = () => (panel.style.display = "block");
  const hidePanel = () => (panel.style.display = "none");
  const togglePanel = () => (panel.style.display === "none" ? showPanel() : hidePanel());

  toggleBtn.addEventListener("click", togglePanel);
  closeBtn.addEventListener("click", hidePanel);

  // Hotkey: Alt + A
  window.addEventListener("keydown", (e) => {
    if (e.altKey && (e.key === "a" || e.key === "A")) {
      e.preventDefault();
      togglePanel();
    }
  });

  // Draggable
  const defaultPos = { left: window.innerWidth - 450, top: 80 };
  const savedPos = (() => {
    try { return JSON.parse(localStorage.getItem(LS.panelPos) || "null"); } catch { return null; }
  })();
  const pos =
    savedPos && typeof savedPos.left === "number" && typeof savedPos.top === "number"
      ? savedPos
      : defaultPos;

  const applyPos = () => {
    const maxLeft = window.innerWidth - panel.offsetWidth - 10;
    const maxTop = window.innerHeight - panel.offsetHeight - 10;
    panel.style.left = clamp(pos.left, 10, Math.max(10, maxLeft)) + "px";
    panel.style.top = clamp(pos.top, 10, Math.max(10, maxTop)) + "px";
  };

  // measure by briefly showing
  const wasHidden = panel.style.display === "none";
  panel.style.display = "block";
  applyPos();
  panel.style.display = wasHidden ? "none" : "block";

  let dragging = false;
  let startX = 0, startY = 0, startLeft = 0, startTop = 0;

  header.addEventListener("mousedown", (e) => {
    if (e.target === closeBtn) return;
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
    localStorage.setItem(LS.panelPos, JSON.stringify(pos));
  });

  // =========================
  // Slot grid rendering (Option A)
  // =========================
  const HOURS = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, "0") + ":00");

  function setStatus(msg) {
    statusLine.textContent = msg;
  }

  function updateSelectedCount() {
    selectedCount.textContent = `Selected: ${selection.size}`;
  }

  function buildGrid() {
    slotGrid.innerHTML = "";

    if (!isCalendarWeekViewPresent()) {
      slotGrid.append(
        el("div", { className: "bb-small", style: "padding:10px;" }, [
          document.createTextNode("Open the Babbel "),
          el("b", { textContent: "Calendar week view" }),
          document.createTextNode(" first, then toggle this panel again."),
        ])
      );
      return;
    }

    const weekDates = getCurrentWeekDates();
    if (weekDates.length !== 7) {
      slotGrid.append(
        el("div", { className: "bb-small", style: "padding:10px;" }, [
          document.createTextNode("Could not detect week dates (need 7 columns). Try refreshing the calendar."),
        ])
      );
      return;
    }

    const head = el("div", { className: "bb-grid-head" });
    head.append(el("div", { textContent: "" })); // time col header
    for (const d of weekDates) {
      const dt = new Date(d + "T00:00:00");
      const label = dt.toLocaleDateString(undefined, { weekday: "short", day: "2-digit" });
      head.append(el("div", { textContent: label }));
    }

    const bodyGrid = el("div", { className: "bb-grid-body" });

    let isDragging = false;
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
      if (!isDragging || !cell.classList.contains("bb-cell")) return;
      if (dragMode === "select") setCellSelected(cell, true);
      if (dragMode === "deselect") setCellSelected(cell, false);
    };

    // Render rows
    for (const hour of HOURS) {
      bodyGrid.append(el("div", { className: "bb-time", textContent: hour }));

      for (const dateISO of weekDates) {
        const k = keyOf(dateISO, hour);
        const cell = el("div", {
          className: "bb-cell" + (selection.has(k) ? " selected" : ""),
        });
        cell.dataset.key = k;

        cell.addEventListener("mousedown", (e) => {
          e.preventDefault();
          isDragging = true;
          // toggle this cell, and set drag mode to match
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
          isDragging = false;
          dragMode = null;
          saveSelection();
        });

        bodyGrid.append(cell);
      }
    }

    window.addEventListener("mouseup", () => {
      if (isDragging) {
        isDragging = false;
        dragMode = null;
        saveSelection();
      }
    });

    slotGrid.append(head, bodyGrid);
    updateSelectedCount();
  }

  // =========================
  // Automation logic
  // =========================
  let running = false;

  async function runAddSelected() {
    if (running) return;
    if (selection.size === 0) {
      setStatus("Nothing selected.");
      return;
    }
    if (!isCalendarWeekViewPresent()) {
      setStatus("Open calendar week view first.");
      return;
    }

    running = true;
    btnAdd.disabled = btnDel.disabled = btnSubmit.disabled = btnClear.disabled = btnPreset.disabled = true;

    try {
      setStatus(`Adding ${selection.size} slots…`);

      // Process in chronological order (date then hour)
      const items = [...selection].map(parseKey).sort((a, b) => {
        if (a.dateISO !== b.dateISO) return a.dateISO.localeCompare(b.dateISO);
        return a.hourHHMM.localeCompare(b.hourHHMM);
      });

      let done = 0;

      for (const { dateISO, hourHHMM } of items) {
        // open slot popup
        const opened = await openSlotPopupByCoords(dateISO, hourHHMM);

        if (!opened.ok) {
          setStatus(`⚠️ Could not open popup for ${dateISO} ${hourHHMM} (${opened.reason}). Retrying…`);
          await sleep(T.retryGap);
          await clickPopupCloseIfAny();
          const opened2 = await openSlotPopupByCoords(dateISO, hourHHMM);
          if (!opened2.ok) {
            setStatus(`❌ Stopping: cannot open popup for ${dateISO} ${hourHHMM}.`);
            return;
          }
        }

        // must be add popup
        const title = await waitForPopupTitle("Add availability", T.waitPopup);
        if (!title) {
          // If it opened "Available", it might already exist—skip.
          setStatus(`ℹ️ ${dateISO} ${hourHHMM} already exists (or not addable). Skipping.`);
          await clickPopupCloseIfAny();
          await sleep(T.stepGap);
          done++;
          continue;
        }

        const added = await clickPopupAdd();
        if (!added.ok) {
          setStatus(`❌ Could not click Add for ${dateISO} ${hourHHMM}.`);
          return;
        }

        done++;
        if (done % 5 === 0) setStatus(`Adding… ${done}/${items.length}`);
        await sleep(T.stepGap);
      }

      setStatus(`✅ Added drafts for ${selection.size} slots. (Use Submit when ready)`);
    } finally {
      running = false;
      btnAdd.disabled = btnDel.disabled = btnSubmit.disabled = btnClear.disabled = btnPreset.disabled = false;
    }
  }

  async function runDeleteSelected() {
    if (running) return;
    if (selection.size === 0) {
      setStatus("Nothing selected.");
      return;
    }
    if (!isCalendarWeekViewPresent()) {
      setStatus("Open calendar week view first.");
      return;
    }

    running = true;
    btnAdd.disabled = btnDel.disabled = btnSubmit.disabled = btnClear.disabled = btnPreset.disabled = true;

    try {
      setStatus(`Deleting ${selection.size} slots…`);

      const items = [...selection].map(parseKey).sort((a, b) => {
        if (a.dateISO !== b.dateISO) return a.dateISO.localeCompare(b.dateISO);
        return a.hourHHMM.localeCompare(b.hourHHMM);
      });

      let done = 0;

      for (const { dateISO, hourHHMM } of items) {
        const opened = await openSlotPopupByCoords(dateISO, hourHHMM);

        if (!opened.ok) {
          setStatus(`⚠️ Could not open popup for ${dateISO} ${hourHHMM} (${opened.reason}). Retrying…`);
          await sleep(T.retryGap);
          await clickPopupCloseIfAny();
          const opened2 = await openSlotPopupByCoords(dateISO, hourHHMM);
          if (!opened2.ok) {
            setStatus(`❌ Stopping: cannot open popup for ${dateISO} ${hourHHMM}.`);
            return;
          }
        }

        // Only delete if it's the Available popup (submitted or draft)
        const availTitle = await waitFor(
          () =>
            [...document.querySelectorAll("h3")].find((h) =>
              (h.innerText || "").trim().startsWith("Available")
            ),
          { timeout: T.waitPopup, interval: 50 }
        );

        if (!availTitle) {
          // If it opened Add availability, there isn't an existing slot to delete—close and continue
          await clickPopupCloseIfAny();
          setStatus(`ℹ️ No existing availability at ${dateISO} ${hourHHMM}. Skipping.`);
          done++;
          await sleep(T.stepGap);
          continue;
        }

        const del = await clickPopupDelete();
        if (!del.ok) {
          setStatus(`❌ Delete button not found for ${dateISO} ${hourHHMM}. Stopping.`);
          return;
        }

        done++;
        if (done % 5 === 0) setStatus(`Deleting… ${done}/${items.length}`);
        await sleep(T.stepGap);
      }

      setStatus(`✅ Deleted selected slots (as best as UI allows).`);
    } finally {
      running = false;
      btnAdd.disabled = btnDel.disabled = btnSubmit.disabled = btnClear.disabled = btnPreset.disabled = false;
    }
  }

  async function runSubmit() {
    if (running) return;
    running = true;
    btnAdd.disabled = btnDel.disabled = btnSubmit.disabled = btnClear.disabled = btnPreset.disabled = true;

    try {
      setStatus("Submitting availability…");
      const res = await clickSubmitAvailability();
      if (!res.ok) setStatus(`❌ Submit button not found.`);
      else setStatus(`✅ Clicked Submit. Watch for confirmation in UI.`);
    } finally {
      running = false;
      btnAdd.disabled = btnDel.disabled = btnSubmit.disabled = btnClear.disabled = btnPreset.disabled = false;
    }
  }

  // =========================
  // Preset + clear
  // =========================
  function applyPreset_TueWedThu_9to13_plus_14_16() {
    const weekDates = getCurrentWeekDates();
    if (weekDates.length !== 7) {
      setStatus("Could not detect week dates. Open calendar week view first.");
      return;
    }

    // Determine which of the 7 dates are Tue/Wed/Thu by using local weekday
    const targetDays = new Set(["Tue", "Wed", "Thu"]);
    const targets = weekDates.filter((d) => {
      const dt = new Date(d + "T00:00:00");
      const wd = dt.toLocaleDateString(undefined, { weekday: "short" });
      return targetDays.has(wd);
    });

    // 9–13 means 09:00,10:00,11:00,12:00
    const hours = ["09:00", "10:00", "11:00", "12:00", "14:00", "16:00"];

    for (const dateISO of targets) {
      for (const h of hours) selection.add(keyOf(dateISO, h));
    }

    saveSelection();
    buildGrid();
    setStatus("Preset applied.");
  }

  function clearSelection() {
    selection.clear();
    saveSelection();
    buildGrid();
    setStatus("Selection cleared.");
  }

  // =========================
  // Wire UI events
  // =========================
  btnAdd.addEventListener("click", runAddSelected);
  btnDel.addEventListener("click", runDeleteSelected);
  btnSubmit.addEventListener("click", runSubmit);
  btnClear.addEventListener("click", clearSelection);
  btnPreset.addEventListener("click", applyPreset_TueWedThu_9to13_plus_14_16);

  // Build grid when panel shown
  const originalToggle = togglePanel;
  toggleBtn.removeEventListener("click", togglePanel);
  toggleBtn.addEventListener("click", () => {
    originalToggle();
    if (panel.style.display !== "none") buildGrid();
  });

  // Also rebuild when Alt+A shows it
  const keyHandler = (e) => {
    if (e.altKey && (e.key === "a" || e.key === "A")) {
      // togglePanel already runs; if now visible, build
      setTimeout(() => {
        if (panel.style.display !== "none") buildGrid();
      }, 0);
    }
  };
  window.addEventListener("keydown", keyHandler);

  // =========================
  // Init
  // =========================
  loadSelection();
  updateSelectedCount();
  setStatus("Ready. Open the panel to pick slots.");

  console.log("Babbel Availability Helper loaded. Toggle with ⚙︎ Avail or Alt+A.");
})();
