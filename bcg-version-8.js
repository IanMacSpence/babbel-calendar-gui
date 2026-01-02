// ==UserScript==
// @name         Babbel Calendar Helper (Add/Delete Availability)
// @namespace    babbel-calendar-helper
// @version      1.0.0
// @description  Floating draggable panel to add/delete Babbel availability. Includes hidden-by-default week selector.
// @match        https://my.babbel.com/en/live-teachers/calendar
// @grant        none
// ==/UserScript==

/**
 * -delete all working as expected but slot painting changed...
 * - needed to drag resize ui
 * - column names changed from days of the week to dates which was bad....
 * - header of calendar needed to be sticky
 */

(() => {
  "use strict";

  // --------------------------
  // Small utilities
  // --------------------------
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function waitFor(fn, { timeout = 2500, interval = 50 } = {}) {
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

  function btnByTextContains(needle) {
    const n = needle.trim();
    return qsa("button").find((b) => (b.innerText || "").trim().includes(n));
  }

  function btnByExactText(text) {
    const t = text.trim();
    return qsa("button").find((b) => (b.innerText || "").trim() === t);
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

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  // --------------------------
  // Calendar DOM helpers
  // --------------------------
  function getDayColRect(dateISO) {
    const col = qs(`td.fc-timegrid-col[data-date="${dateISO}"]`);
    return col ? col.getBoundingClientRect() : null;
  }

  function getHourLaneRect(hourHHMM) {
    // lane rows are keyed as 09:00:00
    const key = `${hourHHMM}:00`;
    const lane = qs(`td.fc-timegrid-slot-lane[data-time="${key}"]`);
    return lane ? lane.getBoundingClientRect() : null;
  }

  function getPopupRoot() {
    // floating-ui portal wrapper
    return qs('div[data-floating-ui-portal]');
  }

  function popupHasTitle(titleText) {
    const root = getPopupRoot();
    if (!root) return false;
    const h3 = qs("h3", root);
    return !!h3 && (h3.innerText || "").trim() === titleText;
  }

  function getPopupAddButton() {
    const root = getPopupRoot();
    if (!root) return null;
    // "Add" button text
    return qsa("button", root).find((b) => (b.innerText || "").trim() === "Add");
  }

  function getPopupDeleteButton() {
    const root = getPopupRoot();
    if (!root) return null;
    return qs('button[title="Delete availability"]', root);
  }

  function getVisibleAvailabilityAnchors() {
    // This targets only rendered availability blocks (your HTML)
    // data-testid="slot-eventbox-free" contains span "Available"
    const boxes = qsa('[data-testid="slot-eventbox-free"]');

    const availBoxes = boxes.filter((b) =>
      (b.innerText || "").trim().includes("Available")
    );

    const anchors = availBoxes
      .map((b) => b.closest("a.fc-event"))
      .filter(Boolean);

    return [...new Set(anchors)];
  }

  function parseEventDateHourFromPopup() {
    // Popup shows:
    // <time datetime="2026-01-06T09:00:00.000Z">06 Jan 2026</time>
    // and Time: <time>11:00 - 12:00</time>
    const root = getPopupRoot();
    if (!root) return null;

    const dateTimeEl = qs('time[datetime]', root);
    const timeRangeEl = qsa("time", root).find((t) => !t.getAttribute("datetime"));

    if (!dateTimeEl || !timeRangeEl) return null;

    const iso = dateTimeEl.getAttribute("datetime"); // 2026-01-06T09:00:00.000Z
    const dateISO = iso ? iso.slice(0, 10) : null;

    // "11:00 - 12:00"
    const range = (timeRangeEl.innerText || "").trim();
    const start = range.split("-")[0]?.trim(); // "11:00"
    if (!dateISO || !start) return null;

    return { dateISO, hour: start };
  }

  // --------------------------
  // Selection model (Option A)
  // --------------------------
  // Visible week columns from the calendar header
  function getVisibleWeekDates() {
    // columns have data-date="2026-01-06"
    const cols = qsa("th.fc-col-header-cell[data-date]").map((th) =>
      th.getAttribute("data-date")
    );
    // Dedupe and keep valid ISO
    return [...new Set(cols)].filter(Boolean);
  }

  const HOURS = [
    "00:00","01:00","02:00","03:00","04:00","05:00",
    "06:00","07:00","08:00","09:00","10:00","11:00",
    "12:00","13:00","14:00","15:00","16:00","17:00",
    "18:00","19:00","20:00","21:00","22:00","23:00",
  ];

  // Store selection as Set of keys: `${dateISO}|${hour}`
  const selection = new Set();

  function keyOf(dateISO, hour) {
    return `${dateISO}|${hour}`;
  }

  function setSelected(dateISO, hour, on) {
    const k = keyOf(dateISO, hour);
    if (on) selection.add(k);
    else selection.delete(k);
  }

  function isSelected(dateISO, hour) {
    return selection.has(keyOf(dateISO, hour));
  }

  function clearSelection() {
    selection.clear();
    renderSelectionGrid();
    updateSelectionCount();
  }

  function getSelectionAsSlots() {
    const slots = [];
    for (const k of selection) {
      const [dateISO, hour] = k.split("|");
      slots.push({ dateISO, hour });
    }
    // stable order: date then hour
    slots.sort((a, b) => (a.dateISO + a.hour).localeCompare(b.dateISO + b.hour));
    return slots;
  }

  // --------------------------
  // ADD flow (selected slots)
  // --------------------------
  async function openAddPopupByCoord(dateISO, hourHHMM) {
    const dayRect = getDayColRect(dateISO);
    const laneRect = getHourLaneRect(hourHHMM);
    if (!dayRect || !laneRect) return false;

    const x = dayRect.left + dayRect.width * 0.5;
    const y = laneRect.top + laneRect.height * 0.5;

    clickAtPoint(x, y);

    // Wait for "Add availability"
    const ok = await waitFor(() => popupHasTitle("Add availability"), { timeout: 1500, interval: 25 });
    return !!ok;
  }

  async function clickPopupAdd() {
    const addBtn = await waitFor(() => getPopupAddButton(), { timeout: 1200, interval: 25 });
    if (!addBtn) return false;
    addBtn.click();

    // wait popup close
    await waitFor(() => !popupHasTitle("Add availability"), { timeout: 1500, interval: 25 });
    return true;
  }

  async function clickSubmitAvailability() {
    const submitBtn = await waitFor(() => btnByTextContains("Submit availability for"), { timeout: 2000, interval: 50 });
    if (!submitBtn) return false;

    const disabled =
      submitBtn.disabled ||
      submitBtn.getAttribute("disabled") !== null ||
      submitBtn.getAttribute("aria-disabled") === "true";

    if (disabled) {
      // wait briefly for enable
      await sleep(800);
    }

    const disabled2 =
      submitBtn.disabled ||
      submitBtn.getAttribute("disabled") !== null ||
      submitBtn.getAttribute("aria-disabled") === "true";

    if (disabled2) return false;

    submitBtn.click();
    return true;
  }

  async function addSelected() {
    const slots = getSelectionAsSlots();
    if (!slots.length) {
      log("No slots selected.");
      return;
    }

    setBusy(true);
    try {
      log(`Add Selected: ${slots.length} slots…`);

      for (let i = 0; i < slots.length; i++) {
        const { dateISO, hour } = slots[i];
        log(`(${i + 1}/${slots.length}) add ${dateISO} ${hour}`);

        const opened = await openAddPopupByCoord(dateISO, hour);
        if (!opened) {
          log(`⚠️ Could not open Add popup for ${dateISO} ${hour}. Stopping.`);
          return;
        }

        const added = await clickPopupAdd();
        if (!added) {
          log(`⚠️ Could not click Add for ${dateISO} ${hour}. Stopping.`);
          return;
        }

        await sleep(60);
      }

      log("Drafts added. Clicking Submit…");
      await sleep(250);
      const ok = await clickSubmitAvailability();
      log(ok ? "✅ Submit clicked." : "⚠️ Submit button not clickable (maybe still disabled).");
    } finally {
      setBusy(false);
    }
  }

  // --------------------------
  // DELETE flows (selected + all visible)
  // --------------------------
  async function deleteOneAnchor(anchor) {
    clickCenter(anchor);

    // Wait delete button in popup
    const delBtn = await waitFor(() => getPopupDeleteButton(), { timeout: 1200, interval: 25 });
    if (!delBtn) return { ok: false, reason: "delete_button_not_found" };

    delBtn.click();

    // Wait popup close
    const closed = await waitFor(() => !getPopupDeleteButton(), { timeout: 1500, interval: 25 });
    if (!closed) return { ok: false, reason: "popup_not_closed" };

    // allow UI to settle
    await sleep(80);
    return { ok: true };
  }

  async function deleteSelected() {
    const wanted = new Set(selection); // keys date|hour
    if (!wanted.size) {
      log("No slots selected.");
      return;
    }

    setBusy(true);
    try {
      log(`Delete Selected: attempting to delete selected visible matches…`);

      let deleted = 0;
      let stuck = 0;

      // Loop while we can find any visible availability whose popup date/hour matches selection
      while (true) {
        const anchors = getVisibleAvailabilityAnchors();
        if (!anchors.length) break;

        let foundMatch = false;

        for (const a of anchors) {
          // Open popup
          clickCenter(a);

          const delBtn = await waitFor(() => getPopupDeleteButton(), { timeout: 900, interval: 25 });
          if (!delBtn) continue;

          const info = parseEventDateHourFromPopup();
          if (!info) {
            // close popup (best effort)
            const closeBtn = qs('button[title="close"]', getPopupRoot() || document);
            if (closeBtn) closeBtn.click();
            await sleep(30);
            continue;
          }

          const k = keyOf(info.dateISO, info.hour);
          if (!wanted.has(k)) {
            // Not selected → close popup and keep going
            const closeBtn = qs('button[title="close"]', getPopupRoot() || document);
            if (closeBtn) closeBtn.click();
            await sleep(30);
            continue;
          }

          foundMatch = true;

          // Delete it
          delBtn.click();
          await waitFor(() => !getPopupDeleteButton(), { timeout: 1400, interval: 25 });
          await sleep(80);

          deleted++;
          wanted.delete(k);

          log(`🗑️ Deleted selected: ${info.dateISO} ${info.hour} (deleted=${deleted}, remaining selected=${wanted.size})`);
          break;
        }

        if (!foundMatch) break;

        // Safety against weird UI loops
        stuck++;
        if (stuck > 400) {
          log("⚠️ Safety stop: too many iterations.");
          break;
        }
      }

      log(`✅ Delete Selected finished. Deleted ${deleted}. Remaining selected not found/visible: ${wanted.size}.`);
    } finally {
      setBusy(false);
    }
  }

  async function deleteAllVisibleWeek() {
    // IMPORTANT: this ONLY clicks rendered availability blocks, never empty slots.
    setBusy(true);
    try {
      log("Delete All (visible week): starting…");

      let deleted = 0;
      let idleCycles = 0;

      while (true) {
        const anchors = getVisibleAvailabilityAnchors();

        if (!anchors.length) {
          log(`✅ Done. Deleted ${deleted}.`);
          return;
        }

        // Delete first visible availability block
        const res = await deleteOneAnchor(anchors[0]);

        if (res.ok) {
          deleted++;
          idleCycles = 0;
          if (deleted % 10 === 0) {
            log(`🗑️ Deleted ${deleted}… remaining visible=${getVisibleAvailabilityAnchors().length}`);
          }
          await sleep(40);
          continue;
        }

        // If we fail to open/delete, try a tiny reset and retry.
        idleCycles++;
        log(`⚠️ Hiccup: ${res.reason} (idle ${idleCycles})`);

        // Try closing popup if it's stuck open
        const closeBtn = qs('button[title="close"]', getPopupRoot() || document);
        if (closeBtn) closeBtn.click();

        await sleep(150);

        if (idleCycles >= 10) {
          log("⛔ Stopping to avoid infinite loop. Tip: click one availability manually and try again.");
          return;
        }
      }
    } finally {
      setBusy(false);
    }
  }

  // --------------------------
  // UI (single draggable panel)
  // --------------------------
  const defaultPosKey = "bbcal_panel_pos_v1";
  const defaultPos = { left: 16, top: 120 };

  function loadPos() {
    try {
      const raw = localStorage.getItem(defaultPosKey);
      if (!raw) return defaultPos;
      const p = JSON.parse(raw);
      if (typeof p.left === "number" && typeof p.top === "number") return p;
      return defaultPos;
    } catch {
      return defaultPos;
    }
  }

  function savePos(left, top) {
    localStorage.setItem(defaultPosKey, JSON.stringify({ left, top }));
  }

  const panel = document.createElement("div");
  panel.id = "bbcal-panel";
  panel.style.cssText = `
    position: fixed;
    z-index: 2147483647;
    width: 320px;
    background: rgba(20,20,20,0.92);
    color: #fff;
    border: 1px solid rgba(255,255,255,0.15);
    border-radius: 10px;
    box-shadow: 0 8px 26px rgba(0,0,0,0.35);
    font: 13px/1.35 system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif;
    user-select: none;
  `;

  const pos = loadPos();
  panel.style.left = `${pos.left}px`;
  panel.style.top = `${pos.top}px`;

  const header = document.createElement("div");
  header.style.cssText = `
    padding: 10px 10px;
    cursor: move;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    border-bottom: 1px solid rgba(255,255,255,0.12);
  `;
  header.innerHTML = `
    <div style="font-weight: 700;">Babbel Calendar Helper</div>
    <div style="display:flex; gap:6px; align-items:center;">
      <button id="bbcal-toggle-selector" style="
        padding: 6px 8px; border-radius: 8px; border: 1px solid rgba(255,255,255,0.18);
        background: rgba(255,255,255,0.08); color: #fff; cursor: pointer;
      ">Show selector</button>
    </div>
  `;

  const body = document.createElement("div");
  body.style.cssText = `padding: 10px;`;

  const controls = document.createElement("div");
  controls.style.cssText = `display: grid; grid-template-columns: 1fr 1fr; gap: 8px;`;

  function mkBtn(text, id, tone = "normal") {
    const b = document.createElement("button");
    b.id = id;
    b.textContent = text;
    b.style.cssText = `
      padding: 10px 10px;
      border-radius: 10px;
      border: 1px solid rgba(255,255,255,0.18);
      background: ${tone === "danger" ? "rgba(255,80,80,0.22)" : tone === "good" ? "rgba(80,200,120,0.22)" : "rgba(255,255,255,0.10)"};
      color: #fff;
      cursor: pointer;
      font-weight: 600;
    `;
    b.addEventListener("mouseenter", () => (b.style.background = tone === "danger" ? "rgba(255,80,80,0.32)" : tone === "good" ? "rgba(80,200,120,0.32)" : "rgba(255,255,255,0.16)"));
    b.addEventListener("mouseleave", () => (b.style.background = tone === "danger" ? "rgba(255,80,80,0.22)" : tone === "good" ? "rgba(80,200,120,0.22)" : "rgba(255,255,255,0.10)"));
    return b;
  }

  const btnAddSelected = mkBtn("Add selected", "bbcal-add-selected", "good");
  const btnDeleteSelected = mkBtn("Delete selected", "bbcal-del-selected", "danger");
  const btnDeleteAll = mkBtn("Delete all (week)", "bbcal-del-all", "danger");
  const btnClearSel = mkBtn("Clear selection", "bbcal-clear", "normal");

  controls.append(btnAddSelected, btnDeleteSelected, btnDeleteAll, btnClearSel);

  const statusLine = document.createElement("div");
  statusLine.style.cssText = `
    margin-top: 10px;
    padding: 8px;
    border-radius: 8px;
    background: rgba(255,255,255,0.08);
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 12px;
    max-height: 110px;
    overflow: auto;
    white-space: pre-wrap;
  `;

  const selCount = document.createElement("div");
  selCount.style.cssText = `margin-top: 10px; opacity: 0.9;`;
  selCount.textContent = "Selected: 0";

  const selectorWrap = document.createElement("div");
  selectorWrap.id = "bbcal-selector-wrap";
  selectorWrap.style.cssText = `
    margin-top: 10px;
    border-top: 1px solid rgba(255,255,255,0.12);
    padding-top: 10px;
    display: none; /* hidden by default */
  `;

  const selectorTitle = document.createElement("div");
  selectorTitle.style.cssText = `font-weight: 700; margin-bottom: 8px;`;
  selectorTitle.textContent = "Week selector (click cells)";

  const grid = document.createElement("div");
  grid.id = "bbcal-grid";
  grid.style.cssText = `
    max-height: 260px;
    overflow: auto;
    border: 1px solid rgba(255,255,255,0.14);
    border-radius: 10px;
    background: rgba(0,0,0,0.25);
  `;

  selectorWrap.append(selectorTitle, grid);

  body.append(controls, selCount, selectorWrap, statusLine);
  panel.append(header, body);
  document.documentElement.appendChild(panel);

  // Draggable
  (function makeDraggable() {
    let dragging = false;
    let startX = 0, startY = 0;
    let startLeft = 0, startTop = 0;

    header.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      dragging = true;
      startX = e.clientX;
      startY = e.clientY;
      startLeft = parseFloat(panel.style.left || "0");
      startTop = parseFloat(panel.style.top || "0");
      e.preventDefault();
    });

    window.addEventListener("mousemove", (e) => {
      if (!dragging) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      const left = Math.max(0, startLeft + dx);
      const top = Math.max(0, startTop + dy);
      panel.style.left = `${left}px`;
      panel.style.top = `${top}px`;
    });

    window.addEventListener("mouseup", () => {
      if (!dragging) return;
      dragging = false;
      savePos(parseFloat(panel.style.left || "0"), parseFloat(panel.style.top || "0"));
    });
  })();

  function log(msg) {
    const t = new Date();
    const stamp = `${pad2(t.getHours())}:${pad2(t.getMinutes())}:${pad2(t.getSeconds())}`;
    statusLine.textContent = `[${stamp}] ${msg}\n` + statusLine.textContent;
  }

  let busy = false;
  function setBusy(on) {
    busy = on;
    for (const b of [btnAddSelected, btnDeleteSelected, btnDeleteAll, btnClearSel]) {
      b.disabled = on;
      b.style.opacity = on ? "0.6" : "1";
      b.style.cursor = on ? "not-allowed" : "pointer";
    }
  }

  // Selector show/hide
  const toggleBtn = qs("#bbcal-toggle-selector", panel);
  toggleBtn.addEventListener("click", () => {
    const isHidden = selectorWrap.style.display === "none";
    selectorWrap.style.display = isHidden ? "block" : "none";
    toggleBtn.textContent = isHidden ? "Hide selector" : "Show selector";
    if (isHidden) renderSelectionGrid();
  });

  function updateSelectionCount() {
    selCount.textContent = `Selected: ${selection.size}`;
  }

  function renderSelectionGrid() {
    const dates = getVisibleWeekDates();
    if (!dates.length) {
      grid.innerHTML = `<div style="padding:10px; opacity:0.9;">Couldn't read visible week dates yet. Open the Calendar week view.</div>`;
      return;
    }

    // Build a small table-like grid
    const table = document.createElement("div");
    table.style.cssText = `
      display: grid;
      grid-template-columns: 70px repeat(${dates.length}, 1fr);
      gap: 1px;
      background: rgba(255,255,255,0.08);
    `;

    // Header row
    const topLeft = document.createElement("div");
    topLeft.style.cssText = `padding: 8px; background: rgba(255,255,255,0.06); font-weight:700;`;
    topLeft.textContent = "Hour";
    table.appendChild(topLeft);

    for (const d of dates) {
      const cell = document.createElement("div");
      cell.style.cssText = `padding: 8px; background: rgba(255,255,255,0.06); font-weight:700; text-align:center;`;
      // Show just MM-DD
      cell.textContent = d.slice(5);
      table.appendChild(cell);
    }

    // Rows
    for (const hour of HOURS) {
      const hourCell = document.createElement("div");
      hourCell.style.cssText = `padding: 8px; background: rgba(0,0,0,0.20); font-family: ui-monospace, monospace;`;
      hourCell.textContent = hour;
      table.appendChild(hourCell);

      for (const d of dates) {
        const selected = isSelected(d, hour);
        const cell = document.createElement("button");
        cell.type = "button";
        cell.style.cssText = `
          padding: 8px 6px;
          border: none;
          background: ${selected ? "rgba(80,200,120,0.35)" : "rgba(0,0,0,0.18)"};
          color: #fff;
          cursor: pointer;
          font-size: 12px;
        `;
        cell.textContent = selected ? "✓" : "";
        cell.addEventListener("click", () => {
          const now = !isSelected(d, hour);
          setSelected(d, hour, now);
          cell.style.background = now ? "rgba(80,200,120,0.35)" : "rgba(0,0,0,0.18)";
          cell.textContent = now ? "✓" : "";
          updateSelectionCount();
        });

        table.appendChild(cell);
      }
    }

    grid.innerHTML = "";
    grid.appendChild(table);
  }

  // Buttons
  btnClearSel.addEventListener("click", () => {
    clearSelection();
    log("Selection cleared.");
  });

  btnAddSelected.addEventListener("click", () => addSelected());
  btnDeleteSelected.addEventListener("click", () => deleteSelected());
  btnDeleteAll.addEventListener("click", () => deleteAllVisibleWeek());

  // Initial
  updateSelectionCount();
  log("Ready. Selector is hidden by default. Click “Show selector” to pick slots.");

  // Expose for debugging if needed
  window.__bbcal = {
    addSelected,
    deleteSelected,
    deleteAllVisibleWeek,
    selection,
    getVisibleAvailabilityAnchors,
  };
})();
