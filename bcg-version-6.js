// ==UserScript==
// @name         Babbel Availability Helper (Single GUI + Collapsible Slot Picker + Delete All)
// @namespace    babbel-avail
// @version      1.4
// @match        https://*.babbel.io/*
// @grant        none
// ==/UserScript==

(() => {
  "use strict";

  // =========================
  // STORAGE KEYS
  // =========================
  const LS = {
    panelPos: "bb_avail_panel_pos_v4",
    selection: "bb_avail_selection_v4",
    pickerOpen: "bb_avail_picker_open_v4", // 0/1
  };

  // =========================
  // TIMING
  // =========================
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
    const cells = [...document.querySelectorAll("th.fc-col-header-cell[data-date]")];
    return cells.map((c) => c.getAttribute("data-date")).filter(Boolean);
  }

  function isCalendarWeekViewPresent() {
    return !!document.querySelector(".fc-timeGridWeek-view, .fc-timegrid");
  }

  // =========================
  // Popup helpers
  // =========================
  async function waitForPopupTitleExact(text, timeout = T.waitPopup) {
    return waitFor(
      () =>
        [...document.querySelectorAll("h3")].find(
          (h) => (h.innerText || "").trim() === text
        ),
      { timeout, interval: 50 }
    );
  }

  async function waitForPopupTitleStartsWith(prefix, timeout = T.waitPopup) {
    return waitFor(
      () =>
        [...document.querySelectorAll("h3")].find((h) =>
          (h.innerText || "").trim().startsWith(prefix)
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

    dispatchMouse(target, "mousedown", { x, y });
    dispatchMouse(target, "mouseup", { x, y });
    dispatchMouse(target, "click", { x, y });

    const add = await waitForPopupTitleExact("Add availability", T.waitPopup);
    if (add) return { ok: true, kind: "add" };

    const avail = await waitForPopupTitleStartsWith("Available", T.waitPopup);
    if (avail) return { ok: true, kind: "available" };

    return { ok: false, reason: "popup_not_opened" };
  }

  async function clickPopupAdd() {
    const addBtn = await waitFor(() => findButtonByExactText("Add"), {
      timeout: T.waitButton,
      interval: 50,
    });
    if (!addBtn) return { ok: false, reason: "add_button_not_found" };

    addBtn.click();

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

    btn.click();
    return { ok: true };
  }

  // =========================
  // Selection model
  // =========================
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

  function getPickerOpen() {
    try {
      return localStorage.getItem(LS.pickerOpen) === "1";
    } catch {
      return false;
    }
  }
  function setPickerOpen(v) {
    try {
      localStorage.setItem(LS.pickerOpen, v ? "1" : "0");
    } catch {}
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

  const style = el("style", {
    textContent: `
      #bb-avail-panel {
        position: fixed;
        width: 520px;
        z-index: 999999;
        background: rgba(20,20,20,0.92);
        color: #fff;
        border: 1px solid rgba(255,255,255,0.12);
        border-radius: 12px;
        box-shadow: 0 10px 28px rgba(0,0,0,.35);
        overflow: hidden;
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
        max-height: 320px;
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
      }
      .bb-cell {
        border-bottom: 1px solid rgba(255,255,255,0.06);
        border-right: 1px solid rgba(255,255,255,0.06);
        height: 26px;
        cursor: pointer;
      }
      .bb-cell:hover { background: rgba(255,255,255,0.06); }
      .bb-cell.selected { background: rgba(254,77,1,0.40); }
      .bb-cell.selected:hover { background: rgba(254,77,1,0.52); }

      #bb-picker-wrap[hidden] { display: none !important; }
    `,
  });
  document.documentElement.appendChild(style);

  // =========================
  // Build Single GUI
  // =========================
  const header = el("div", { id: "bb-avail-header" }, [
    el("div", { textContent: "Babbel Availability" }),
    el("div", { className: "bb-small bb-muted", textContent: "Drag me" }),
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
    title: "Show/hide the calendar selector grid",
  });

  const btnClear = el("button", { className: "bb-btn secondary", textContent: "Clear Selection" });
  const btnRefresh = el("button", { className: "bb-btn secondary", textContent: "Refresh Picker" });

  const selectedCount = el("div", { className: "bb-small", textContent: "Selected: 0" });
  const slotGrid = el("div", { id: "bb-slot-grid" });

  const pickerHelp = el("div", { className: "bb-small bb-muted" }, [
    document.createTextNode("Pick slots here (drag to select). If blank, open week view then click "),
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

  // Slot picker hidden by default (and remembered)
  const initialOpen = getPickerOpen(); // default false if unset
  function setPickerVisible(open) {
    pickerWrap.hidden = !open;
    btnTogglePicker.textContent = open ? "Hide Slot Picker" : "Show Slot Picker";
    setPickerOpen(open);
    if (open) buildGrid();
  }
  setPickerVisible(initialOpen);

  // =========================
  // Draggable panel
  // =========================
  const defaultPos = { left: window.innerWidth - 540, top: 80 };
  const savedPos = (() => {
    try {
      return JSON.parse(localStorage.getItem(LS.panelPos) || "null");
    } catch {
      return null;
    }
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
  applyPos();

  let dragging = false;
  let startX = 0,
    startY = 0,
    startLeft = 0,
    startTop = 0;

  header.addEventListener("mousedown", (e) => {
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
    try {
      localStorage.setItem(LS.panelPos, JSON.stringify(pos));
    } catch {}
  });

  // =========================
  // Slot grid (Option A)
  // =========================
  const HOURS = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, "0") + ":00");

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
          isDragging = true;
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
  // Actions
  // =========================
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
        .sort((a, b) => (a.dateISO !== b.dateISO ? a.dateISO.localeCompare(b.dateISO) : a.hourHHMM.localeCompare(b.hourHHMM)));

      let done = 0;

      for (const { dateISO, hourHHMM } of items) {
        const opened = await openSlotPopupByCoords(dateISO, hourHHMM);

        if (!opened.ok) {
          await sleep(T.retryGap);
          await clickPopupCloseIfAny();
          const opened2 = await openSlotPopupByCoords(dateISO, hourHHMM);
          if (!opened2.ok) {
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
        if (done % 5 === 0) setStatus(`Adding… ${done}/${items.length}`);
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
        .sort((a, b) => (a.dateISO !== b.dateISO ? a.dateISO.localeCompare(b.dateISO) : a.hourHHMM.localeCompare(b.hourHHMM)));

      let done = 0;

      for (const { dateISO, hourHHMM } of items) {
        const opened = await openSlotPopupByCoords(dateISO, hourHHMM);

        if (!opened.ok) {
          await sleep(T.retryGap);
          await clickPopupCloseIfAny();
          const opened2 = await openSlotPopupByCoords(dateISO, hourHHMM);
          if (!opened2.ok) {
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
        if (done % 5 === 0) setStatus(`Deleting… ${done}/${items.length}`);
        await sleep(T.stepGap);
      }

      setStatus(`✅ Delete Selected complete.`);
    } finally {
      running = false;
      setButtonsDisabled(false);
    }
  }

  // -------- DELETE ALL (current week view) --------
  // Strategy:
  // - Scan the visible week columns/days and known time lanes (hourly) for ANY slot that opens an "Available..." popup.
  // - Delete it, repeat until a full pass finds none.
  // This avoids relying on brittle "eventbox" DOM and works even if the event content changes.
  async function runDeleteAllWeek() {
    if (running) return;
    if (!isCalendarWeekViewPresent()) return setStatus("Open calendar week view first.");

    running = true;
    setButtonsDisabled(true);

    try {
      setStatus("Deleting ALL submitted slots in this week…");

      const weekDates = getCurrentWeekDates();
      if (weekDates.length !== 7) {
        setStatus("Could not detect 7 week columns. Click Refresh Picker / ensure week view.");
        return;
      }

      // Smaller scan set first for speed; if you also use half-hours, we can expand.
      const scanHours = HOURS; // 00:00..23:00
      let totalDeleted = 0;

      // Safety cap (prevents endless loops if UI keeps resurrecting)
      const HARD_CAP = 300;

      while (totalDeleted < HARD_CAP) {
        let deletedThisPass = 0;

        // Try to delete top-to-bottom, left-to-right (stable)
        for (const dateISO of weekDates) {
          for (const hourHHMM of scanHours) {
            // Attempt to open a popup at this coordinate
            const opened = await openSlotPopupByCoords(dateISO, hourHHMM);
            if (!opened.ok) continue;

            // If it’s an Available popup, delete it
            const availTitle = await waitForPopupTitleStartsWith("Available", 600);
            if (availTitle) {
              const del = await clickPopupDelete();
              if (del.ok) {
                totalDeleted++;
                deletedThisPass++;
                if (totalDeleted % 5 === 0) setStatus(`Deleted… ${totalDeleted}`);
                await sleep(T.stepGap);
                continue;
              } else {
                // couldn't delete, close and move on
                await clickPopupCloseIfAny();
                await sleep(60);
              }
            } else {
              // Not an available slot (probably "Add availability"); close it quickly
              await clickPopupCloseIfAny();
              await sleep(20);
            }
          }
        }

        if (deletedThisPass === 0) break; // no more found
        // One extra short pause between passes helps with UI re-render
        await sleep(200);
      }

      if (totalDeleted >= 300) {
        setStatus("⚠️ Stopped after 300 deletes (safety cap). If needed, click Delete All again.");
      } else {
        setStatus(`✅ Delete All complete. Deleted ${totalDeleted} slot(s).`);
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
      "Delete ALL submitted availability slots visible in the current WEEK view?\n\nThis will scan the week and delete anything that shows as Available (submitted)."
    );
    if (ok) runDeleteAllWeek();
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

  // position panel
  const defaultPos = { left: window.innerWidth - 540, top: 80 };
  const savedPos = (() => {
    try {
      return JSON.parse(localStorage.getItem(LS.panelPos) || "null");
    } catch {
      return null;
    }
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
  applyPos();

  let dragging = false;
  let startX = 0,
    startY = 0,
    startLeft = 0,
    startTop = 0;

  header.addEventListener("mousedown", (e) => {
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
    try {
      localStorage.setItem(LS.panelPos, JSON.stringify(pos));
    } catch {}
  });

  // picker hidden by default (remembered)
  const initialOpen = getPickerOpen();
  pickerWrap.hidden = !initialOpen;
  btnTogglePicker.textContent = initialOpen ? "Hide Slot Picker" : "Show Slot Picker";
  if (initialOpen) buildGrid();

  setStatus("Ready.");
  console.log("Babbel Availability Helper loaded.");
})();
