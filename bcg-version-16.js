// ==UserScript==
// @name         Babbel Calendar Helper (Header Buttons + Template Drawer + Select-Delete)
// @namespace    babbel-calendar-helper
// @version      1.5.3
// @description  Calendar header buttons: Edit template (drawer), Paste template, Select delete (checkboxes). Partial weeks supported. Template persists.
// @match        https://my.babbel.com/en/live-teachers/calendar
// @grant        none
// ==/UserScript==

/**
 * added edit template, paste template and select delete buttons to the calendar header
 * template selection opens up in a drawer below the header
 * 
 * the select delete button adds the checkboxes to the booked slots and it allows me to check all the boxes but it only deletes one and then runs into a bug and doesn't continue
 * 
 * it would help if I moved the checkbox after the "availability" text and made it bigger and easier to click
 * 
 * having to manage the code in one script is becoming a bit difficult. I need to make it more modular and perhaps create a chrome extension instead of a userscript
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

  function pad2(n) {
    return String(n).padStart(2, "0");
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

  // --------------------------
  // Calendar DOM helpers
  // --------------------------
  function getDayColRect(dateISO) {
    const col = qs(`td.fc-timegrid-col[data-date="${dateISO}"]`);
    return col ? col.getBoundingClientRect() : null;
  }

  function getHourLaneRect(hourHHMM) {
    const key = `${hourHHMM}:00`;
    const lane = qs(`td.fc-timegrid-slot-lane[data-time="${key}"]`);
    return lane ? lane.getBoundingClientRect() : null;
  }

  function getPopupRoot() {
    return qs("div[data-floating-ui-portal]");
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
    return qsa("button", root).find((b) => (b.innerText || "").trim() === "Add");
  }

  function getPopupDeleteButton() {
    const root = getPopupRoot();
    if (!root) return null;
    return qs('button[title="Delete availability"]', root);
  }

  function parseEventDateHourFromPopup() {
    const root = getPopupRoot();
    if (!root) return null;

    const dateTimeEl = qs("time[datetime]", root);
    const timeRangeEl = qsa("time", root).find((t) => !t.getAttribute("datetime"));

    if (!dateTimeEl || !timeRangeEl) return null;

    const iso = dateTimeEl.getAttribute("datetime");
    const dateISO = iso ? iso.slice(0, 10) : null;

    const range = (timeRangeEl.innerText || "").trim();
    const start = range.split("-")[0]?.trim();

    if (!dateISO || !start) return null;
    return { dateISO, hour: start };
  }

  function getVisibleAvailabilityAnchors() {
    const boxes = qsa('[data-testid="slot-eventbox-free"]');
    const availBoxes = boxes.filter((b) => (b.innerText || "").trim().includes("Available"));
    const anchors = availBoxes.map((b) => b.closest("a.fc-event")).filter(Boolean);
    return [...new Set(anchors)];
  }

  // --------------------------
  // Calendar header targeting
  // --------------------------
  function findCalendarHeader() {
    const headers = qsa("header");
    if (!headers.length) return null;

    const looksLikeDateRange = (t) =>
      /\d{1,2}\s*[–-]\s*\d{1,2}\s+\w+\s+\d{4}/.test((t || "").trim());

    const isCalendarHeader = (h) => {
      if (h.querySelector('button[aria-label="calendar today"]')) return true;
      if (h.querySelector('button[title="previous week"]')) return true;
      if (h.querySelector('button[title="next week"]')) return true;
      const h2 = h.querySelector("h2");
      if (looksLikeDateRange(h2?.innerText)) return true;
      return false;
    };

    return headers.find(isCalendarHeader) || null;
  }

  function findDateRangeH2(calendarHeader) {
    if (!calendarHeader) return null;

    const looksLikeDateRange = (t) =>
      /\d{1,2}\s*[–-]\s*\d{1,2}\s+\w+\s+\d{4}/.test((t || "").trim());

    const h2 = calendarHeader.querySelector("h2");
    if (h2) return h2;

    const anyH2 = [...calendarHeader.querySelectorAll("h2")].find((el) =>
      looksLikeDateRange(el.innerText)
    );
    return anyH2 || null;
  }

  function findCalendarHeaderRightSide(calendarHeader) {
    if (!calendarHeader) return null;

    const btnTeachingBreak = [...calendarHeader.querySelectorAll("button")].find(
      (b) => (b.innerText || "").trim() === "Teaching break"
    );

    if (btnTeachingBreak) {
      let p = btnTeachingBreak.parentElement;
      for (let i = 0; i < 6 && p; i++) {
        if (p.querySelectorAll("button").length >= 2) return p;
        p = p.parentElement;
      }
    }

    const candidates = [...calendarHeader.querySelectorAll("div")].filter(
      (d) => d.querySelectorAll("button").length >= 2
    );
    return candidates[candidates.length - 1] || null;
  }

  // --------------------------
  // Weekly template selection model + persistence
  // --------------------------
  const HOURS = [
    "00:00","01:00","02:00","03:00","04:00","05:00",
    "06:00","07:00","08:00","09:00","10:00","11:00",
    "12:00","13:00","14:00","15:00","16:00","17:00",
    "18:00","19:00","20:00","21:00","22:00","23:00",
  ];

  const DOW_LABELS = ["Mon","Tue","Wed","Thu","Fri","Sat","Sun"];

  const template = new Set();

  const LS = {
    template: "bbcal_week_template_v1",
    selectorOpen: "bbcal_selector_open_v3_header",
  };

  function tplKey(dowIndex, hour) {
    return `${dowIndex}|${hour}`;
  }

  function saveTemplate() {
    try { localStorage.setItem(LS.template, JSON.stringify([...template])); } catch {}
  }

  function loadTemplate() {
    try {
      const raw = localStorage.getItem(LS.template);
      if (!raw) return;
      const arr = JSON.parse(raw);
      if (!Array.isArray(arr)) return;
      template.clear();
      for (const k of arr) template.add(k);
    } catch {}
  }

  function saveSelectorOpen(isOpen) {
    try { localStorage.setItem(LS.selectorOpen, isOpen ? "1" : "0"); } catch {}
  }

  function loadSelectorOpen() {
    try { return localStorage.getItem(LS.selectorOpen) === "1"; } catch { return false; }
  }

  function setSelected(dowIndex, hour, on) {
    const k = tplKey(dowIndex, hour);
    if (on) template.add(k);
    else template.delete(k);
  }

  function isSelected(dowIndex, hour) {
    return template.has(tplKey(dowIndex, hour));
  }

  function clearTemplate() {
    template.clear();
    saveTemplate();
    renderSelectionGrid();
    updateSelectionCount();
    log("Template selection cleared.");
  }

  // --------------------------
  // Existing availability detection (to skip already-added slots)
  // --------------------------
  function parseInsetTopPx(styleText) {
    const m = String(styleText || "").match(/inset:\s*([-\d.]+)px/i);
    return m ? Number(m[1]) : null;
  }

  function buildHourTopMap() {
    const map = new Map();
    for (const h of HOURS) {
      const lane = getHourLaneRect(h);
      if (!lane) continue;
      map.set(Math.round(lane.top), h);
    }
    return map;
  }

  function nearestHourByTop(topPx, hourTopMap) {
    let bestHour = null;
    let bestDist = Infinity;

    for (const [laneTop, hour] of hourTopMap.entries()) {
      const d = Math.abs(laneTop - topPx);
      if (d < bestDist) {
        bestDist = d;
        bestHour = hour;
      }
    }
    if (bestDist > 40) return null;
    return bestHour;
  }

  function getExistingAvailabilityKeysInView() {
    const hourTopMap = buildHourTopMap();
    const out = new Set();

    const boxes = qsa('[data-testid="slot-eventbox-free"]')
      .filter((b) => (b.innerText || "").trim().includes("Available"));

    for (const box of boxes) {
      const col = box.closest("td.fc-timegrid-col[data-date]");
      const dateISO = col?.getAttribute("data-date");
      if (!dateISO) continue;

      const harness = box.closest(".fc-timegrid-event-harness");
      const top = parseInsetTopPx(harness?.getAttribute("style"));
      if (top == null) continue;

      const eventRect = harness.getBoundingClientRect();
      const hour = nearestHourByTop(Math.round(eventRect.top), hourTopMap);
      if (!hour) continue;

      out.add(`${dateISO}|${hour}`);
    }

    return out;
  }

  // --------------------------
  // Visible dates (month guard for partial-week at month end)
  // --------------------------
  function getVisibleDateISOs() {
    const submitBtn = btnByTextContains("Submit availability for");
    let targetYear = null;
    let targetMonth = null;

    if (submitBtn) {
      const txt = (submitBtn.innerText || "").trim();
      const m = txt.match(/Submit availability for\s+([A-Za-z]+)\s+(\d{4})/);
      if (m) {
        const monthName = m[1].toLowerCase();
        targetYear = Number(m[2]);
        const monthMap = {
          january: 1, february: 2, march: 3, april: 4, may: 5, june: 6,
          july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
        };
        targetMonth = monthMap[monthName] || null;
      }
    }

    const cols = qsa("td.fc-timegrid-col[data-date]");
    const usable = [];

    for (const td of cols) {
      const iso = td.getAttribute("data-date");
      if (!iso) continue;

      const r = td.getBoundingClientRect();
      if (r.width < 8) continue;

      if (targetYear && targetMonth) {
        const y = Number(iso.slice(0, 4));
        const mo = Number(iso.slice(5, 7));
        if (y !== targetYear || mo !== targetMonth) continue;
      }

      usable.push(iso);
    }

    return [...new Set(usable)];
  }

  function dowIndexFromDateISO(dateISO) {
    const d = new Date(dateISO + "T00:00:00");
    const js = d.getDay(); // 0=Sun..6=Sat
    return (js + 6) % 7;   // 0=Mon..6=Sun
  }

  function getVisibleDowToDateMap() {
    const dateISOs = getVisibleDateISOs();
    const map = new Map();
    for (const iso of dateISOs) {
      const dow = dowIndexFromDateISO(iso);
      if (!map.has(dow)) map.set(dow, iso);
    }
    return map;
  }

  function getTemplateAsSlotsForCurrentView() {
    const dowToDate = getVisibleDowToDateMap();
    if (dowToDate.size === 0) return { ok: false, reason: "no_visible_days", slots: [], skipped: 0 };

    const slots = [];
    let skipped = 0;

    for (const k of template) {
      const [dowStr, hour] = k.split("|");
      const dow = Number(dowStr);
      if (!Number.isFinite(dow) || dow < 0 || dow > 6) continue;

      const dateISO = dowToDate.get(dow);
      if (!dateISO) { skipped++; continue; }
      if (!qs(`td.fc-timegrid-col[data-date="${dateISO}"]`)) { skipped++; continue; }

      slots.push({ dateISO, hour });
    }

    slots.sort((a, b) => (a.dateISO + a.hour).localeCompare(b.dateISO + b.hour));
    return { ok: true, slots, skipped, visibleDays: dowToDate.size };
  }

  // --------------------------
  // ADD flow
  // --------------------------
  async function openAddPopupByCoord(dateISO, hourHHMM) {
    const dayRect = getDayColRect(dateISO);
    const laneRect = getHourLaneRect(hourHHMM);

    if (!dayRect) return "skip_day_missing";
    if (!laneRect) return "skip_hour_lane_missing";

    const x = dayRect.left + dayRect.width * 0.5;
    const y = laneRect.top + laneRect.height * 0.5;

    clickAtPoint(x, y);

    const ok = await waitFor(() => popupHasTitle("Add availability"), { timeout: 1500, interval: 25 });
    return !!ok;
  }

  async function clickPopupAdd() {
    const addBtn = await waitFor(() => getPopupAddButton(), { timeout: 1200, interval: 25 });
    if (!addBtn) return false;
    addBtn.click();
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

    if (disabled) await sleep(800);

    const disabled2 =
      submitBtn.disabled ||
      submitBtn.getAttribute("disabled") !== null ||
      submitBtn.getAttribute("aria-disabled") === "true";

    if (disabled2) return false;

    submitBtn.click();
    return true;
  }

  async function addSelected() {
    const mapped = getTemplateAsSlotsForCurrentView();
    if (!mapped.ok) {
      log("⚠️ Can't detect visible days. Make sure you're in calendar week view and it has rendered.");
      return;
    }

    const slots = mapped.slots;
    if (!slots.length) {
      log("No template slots selected for the currently visible days.");
      return;
    }

    const existing = getExistingAvailabilityKeysInView();
    log(`Existing availability detected in view: ${existing.size}`);

    setBusy(true);
    try {
      log(`Paste template: ${slots.length} slots → current view (visible days=${mapped.visibleDays}, skipped=${mapped.skipped})`);

      let skippedRuntime = 0;

      for (let i = 0; i < slots.length; i++) {
        const { dateISO, hour } = slots[i];
        const key = `${dateISO}|${hour}`;

        if (existing.has(key)) {
          skippedRuntime++;
          log(`↷ Skipped (already exists): ${dateISO} ${hour}`);
          continue;
        }

        const opened = await openAddPopupByCoord(dateISO, hour);

        if (opened === "skip_day_missing" || opened === "skip_hour_lane_missing") {
          skippedRuntime++;
          log(`↷ Skipped (not visible in this partial week): ${dateISO} ${hour} [${opened}]`);
          continue;
        }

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

      if (skippedRuntime > 0) {
        log(`Note: skipped ${skippedRuntime} slots (already existed or not visible).`);
      }

      log("Drafts added. Clicking Submit…");
      await sleep(250);
      const ok = await clickSubmitAvailability();
      log(ok ? "✅ Submit clicked." : "⚠️ Submit not clickable (maybe still disabled).");
    } finally {
      setBusy(false);
    }
  }

  // --------------------------
  // DELETE (selected keys)
  // --------------------------
  async function deleteByKeySet(wanted) {
    if (!wanted || wanted.size === 0) {
      log("No slots selected for deletion.");
      return;
    }

    setBusy(true);
    try {
      log(`Delete selected (checkbox mode): ${wanted.size} slot(s)`);

      let deleted = 0;
      let safety = 0;

      while (wanted.size > 0) {
        const anchors = getVisibleAvailabilityAnchors();
        if (!anchors.length) break;

        let foundMatch = false;

        for (const a of anchors) {
          clickCenter(a);

          const delBtn = await waitFor(() => getPopupDeleteButton(), { timeout: 900, interval: 25 });
          if (!delBtn) continue;

          const info = parseEventDateHourFromPopup();
          if (!info) {
            const closeBtn = qs('button[title="close"]', getPopupRoot() || document);
            if (closeBtn) closeBtn.click();
            await sleep(30);
            continue;
          }

          const k = `${info.dateISO}|${info.hour}`;
          if (!wanted.has(k)) {
            const closeBtn = qs('button[title="close"]', getPopupRoot() || document);
            if (closeBtn) closeBtn.click();
            await sleep(30);
            continue;
          }

          foundMatch = true;
          delBtn.click();
          await waitFor(() => !getPopupDeleteButton(), { timeout: 1400, interval: 25 });
          await sleep(80);

          deleted++;
          wanted.delete(k);

          log(`🗑️ Deleted: ${info.dateISO} ${info.hour} (deleted=${deleted}, remaining=${wanted.size})`);
          break;
        }

        if (!foundMatch) break;

        safety++;
        if (safety > 400) {
          log("⚠️ Safety stop: too many iterations.");
          break;
        }
      }

      log(`✅ Checkbox-delete finished. Deleted ${deleted}. Remaining not found/visible: ${wanted.size}.`);
    } finally {
      setBusy(false);
    }
  }

  // --------------------------
  // Header UI + Drawer
  // --------------------------
  let drawerEl = null;
  let selCountEl = null;
  let statusLineEl = null;
  let gridEl = null;

  let deleteMode = false;
  const selectedDeleteKeys = new Set();

  function log(msg) {
    const t = new Date();
    const stamp = `${pad2(t.getHours())}:${pad2(t.getMinutes())}:${pad2(t.getSeconds())}`;
    if (statusLineEl) {
      statusLineEl.textContent = `[${stamp}] ${msg}\n` + statusLineEl.textContent;
    } else {
      console.log(`[bbcal ${stamp}] ${msg}`);
    }
  }

  function setBusy(on) {
    const ids = ["bbcal-edit-template", "bbcal-paste-template", "bbcal-select-delete"];
    for (const id of ids) {
      const b = qs(`#${id}`);
      if (!b) continue;
      b.disabled = on;
      b.style.opacity = on ? "0.6" : "1";
      b.style.cursor = on ? "not-allowed" : "pointer";
    }
  }

  function updateSelectionCount() {
    if (selCountEl) selCountEl.textContent = `Template selected: ${template.size}`;
  }

  function makeHeaderBtn({ id, text }) {
    const b = document.createElement("button");
    b.id = id;
    b.type = "button";
    b.textContent = text;

    b.style.cssText = `
      padding: 8px 10px;
      border-radius: 10px;
      border: 1px solid rgba(0,0,0,0.10);
      background: rgba(0,0,0,0.04);
      color: #151515;
      font-weight: 600;
      cursor: pointer;
      white-space: nowrap;
    `;
    b.addEventListener("mouseenter", () => (b.style.background = "rgba(0,0,0,0.07)"));
    b.addEventListener("mouseleave", () => (b.style.background = "rgba(0,0,0,0.04)"));
    return b;
  }

  function ensureDrawerStyles() {
    if (qs("#bbcal-style")) return;
    const style = document.createElement("style");
    style.id = "bbcal-style";
    style.textContent = `
      .bbcal-drawer {
        margin: 8px 0 0 0;
        padding: 12px;
        border: 1px solid rgba(0,0,0,0.10);
        border-radius: 12px;
        background: rgba(0,0,0,0.03);
      }
      .bbcal-grid {
        max-height: 280px;
        overflow: auto;
        border: 1px solid rgba(0,0,0,0.10);
        border-radius: 10px;
        background: rgba(255,255,255,0.60);
      }
      .bbcal-log {
        margin-top: 10px;
        padding: 8px;
        border-radius: 8px;
        background: rgba(0,0,0,0.06);
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 12px;
        max-height: 120px;
        overflow: auto;
        white-space: pre-wrap;
      }
      .bbcal-checkbox-wrap {
        position: absolute;
        top: 2px;
        left: 2px;
        z-index: 9999;
        padding: 2px;
        border-radius: 6px;
        background: rgba(255,255,255,0.85);
      }
      .bbcal-checkbox {
        width: 16px;
        height: 16px;
        margin: 0;
        display: block;
        cursor: pointer;
      }
    `;
    document.head.appendChild(style);
  }

  function toggleDrawer(open) {
    if (!drawerEl) return;
    drawerEl.style.display = open ? "block" : "none";
    saveSelectorOpen(open);
  }

  function renderSelectionGrid() {
    if (!gridEl) return;

    const table = document.createElement("div");
    table.style.cssText = `
      display: grid;
      grid-template-columns: 70px repeat(7, 1fr);
      gap: 1px;
      background: rgba(0,0,0,0.06);
    `;

    const topLeft = document.createElement("div");
    topLeft.style.cssText = `padding: 8px; background: rgba(0,0,0,0.04); font-weight:700; position: sticky; top: 0; z-index: 2;`;
    topLeft.textContent = "Hour";
    table.appendChild(topLeft);

    for (let i = 0; i < 7; i++) {
      const cell = document.createElement("div");
      cell.style.cssText = `padding: 8px; background: rgba(0,0,0,0.04); font-weight:700; text-align:center; position: sticky; top: 0; z-index: 2;`;
      cell.textContent = DOW_LABELS[i];
      table.appendChild(cell);
    }

    let paintActive = false;
    let paintMode = null;
    let lastPaintKey = null;

    function applyCellState(cellEl, dowIndex, hour, on) {
      setSelected(dowIndex, hour, on);
      cellEl.style.background = on ? "rgba(80,200,120,0.35)" : "rgba(255,255,255,0.55)";
      cellEl.textContent = on ? "✓" : "";
      saveTemplate();
    }

    function startPaint(cellEl) {
      const dowIndex = Number(cellEl.dataset.dow);
      const hour = cellEl.dataset.hour;
      const currently = isSelected(dowIndex, hour);

      paintActive = true;
      paintMode = !currently;
      lastPaintKey = null;

      const k = tplKey(dowIndex, hour);
      applyCellState(cellEl, dowIndex, hour, paintMode);
      lastPaintKey = k;
      updateSelectionCount();
    }

    function continuePaint(cellEl) {
      if (!paintActive || paintMode === null) return;

      const dowIndex = Number(cellEl.dataset.dow);
      const hour = cellEl.dataset.hour;
      const k = tplKey(dowIndex, hour);
      if (k === lastPaintKey) return;

      applyCellState(cellEl, dowIndex, hour, paintMode);
      lastPaintKey = k;
      updateSelectionCount();
    }

    function stopPaint() {
      if (paintActive) saveTemplate();
      paintActive = false;
      paintMode = null;
      lastPaintKey = null;
    }

    window.addEventListener("mouseup", stopPaint);
    window.addEventListener("blur", stopPaint);

    for (const hour of HOURS) {
      const hourCell = document.createElement("div");
      hourCell.style.cssText = `padding: 8px; background: rgba(0,0,0,0.03); font-family: ui-monospace, monospace; position: sticky; left: 0; z-index: 1;`;
      hourCell.textContent = hour;
      table.appendChild(hourCell);

      for (let dow = 0; dow < 7; dow++) {
        const selectedNow = isSelected(dow, hour);
        const cell = document.createElement("button");
        cell.type = "button";
        cell.dataset.dow = String(dow);
        cell.dataset.hour = hour;
        cell.style.cssText = `
          padding: 8px 6px;
          border: none;
          background: ${selectedNow ? "rgba(80,200,120,0.35)" : "rgba(255,255,255,0.55)"};
          color: #151515;
          cursor: pointer;
          font-size: 12px;
        `;
        cell.textContent = selectedNow ? "✓" : "";

        cell.addEventListener("mousedown", (e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          startPaint(cell);
        });

        cell.addEventListener("mouseenter", () => continuePaint(cell));
        cell.addEventListener("click", (e) => e.preventDefault());

        table.appendChild(cell);
      }
    }

    gridEl.innerHTML = "";
    gridEl.appendChild(table);
    updateSelectionCount();
  }

  // --------------------------
  // Select-delete mode (checkboxes)
  // --------------------------
  function clearInjectedCheckboxes() {
    qsa("span.bbcal-checkbox-wrap").forEach((x) => x.remove());
    selectedDeleteKeys.clear();
  }

  function getAvailabilityItemsInViewWithKeys() {
    const hourTopMap = buildHourTopMap();
    const items = [];

    const boxes = qsa('[data-testid="slot-eventbox-free"]')
      .filter((b) => (b.innerText || "").trim().includes("Available"));

    for (const box of boxes) {
      const col = box.closest("td.fc-timegrid-col[data-date]");
      const dateISO = col?.getAttribute("data-date");
      if (!dateISO) continue;

      const harness = box.closest(".fc-timegrid-event-harness");
      if (!harness) continue;

      const rect = harness.getBoundingClientRect();
      const hour = nearestHourByTop(Math.round(rect.top), hourTopMap);
      if (!hour) continue;

      const key = `${dateISO}|${hour}`;
      items.push({ key, boxEl: box });
    }

    return items;
  }

  // IMPORTANT: stop bubbling to FullCalendar, but do NOT preventDefault (checkbox must toggle).
  function stopBubble(e) {
    e.stopPropagation();
    if (typeof e.stopImmediatePropagation === "function") e.stopImmediatePropagation();
  }

  function injectDeleteCheckboxes() {
    clearInjectedCheckboxes();

    const items = getAvailabilityItemsInViewWithKeys();
    if (!items.length) {
      log("No Available slots found to select.");
      return;
    }

    for (const { key, boxEl } of items) {
      boxEl.style.position = "relative";

      const wrap = document.createElement("span");
      wrap.className = "bbcal-checkbox-wrap";

      // Capture-phase: block FullCalendar slot/event handlers, but allow default checkbox behavior.
      for (const evt of ["pointerdown", "mousedown", "mouseup", "click", "dblclick"]) {
        wrap.addEventListener(evt, stopBubble, true);
      }

      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.className = "bbcal-injected-deletebox bbcal-checkbox";
      cb.dataset.key = key;

      // Belt & braces: also block on the checkbox itself (no preventDefault!)
      for (const evt of ["pointerdown", "mousedown", "mouseup", "click", "dblclick"]) {
        cb.addEventListener(evt, stopBubble, true);
      }

      cb.addEventListener("change", () => {
        if (cb.checked) selectedDeleteKeys.add(key);
        else selectedDeleteKeys.delete(key);

        const btn = qs("#bbcal-select-delete");
        if (btn) btn.textContent = `Delete selected (${selectedDeleteKeys.size})`;
      });

      wrap.appendChild(cb);
      boxEl.appendChild(wrap);
    }

    log(`Select-delete mode: added checkboxes to ${items.length} slot(s).`);
  }

  async function enterDeleteMode() {
    deleteMode = true;
    const btn = qs("#bbcal-select-delete");
    if (btn) btn.textContent = "Delete selected (0)";
    injectDeleteCheckboxes();
  }

  function exitDeleteMode() {
    deleteMode = false;
    clearInjectedCheckboxes();
    const btn = qs("#bbcal-select-delete");
    if (btn) btn.textContent = "Select delete";
    log("Exited select-delete mode.");
  }

  async function runDeleteSelectedFromCheckboxes() {
    if (selectedDeleteKeys.size === 0) {
      log("No checkboxes selected.");
      return;
    }
    const wanted = new Set(selectedDeleteKeys);
    await deleteByKeySet(wanted);
    exitDeleteMode();
  }

  // --------------------------
  // Build header buttons + drawer
  // --------------------------
  function ensureHeaderUI() {
    ensureDrawerStyles();

    if (qs("#bbcal-header-controls")) return true;

    const header = findCalendarHeader();
    if (!header) return false;

    const controlsWrap = document.createElement("div");
    controlsWrap.id = "bbcal-header-controls";
    controlsWrap.style.cssText = `
      display: inline-flex;
      gap: 8px;
      margin-left: 12px;
      align-items: center;
      vertical-align: middle;
    `;

    const btnEdit = makeHeaderBtn({ id: "bbcal-edit-template", text: "Edit template" });
    const btnPaste = makeHeaderBtn({ id: "bbcal-paste-template", text: "Paste template" });
    const btnSelectDelete = makeHeaderBtn({ id: "bbcal-select-delete", text: "Select delete" });

    btnEdit.addEventListener("click", () => {
      const open = drawerEl && drawerEl.style.display === "none";
      toggleDrawer(open);
      if (open) renderSelectionGrid();
    });

    btnPaste.addEventListener("click", async () => {
      if (deleteMode) {
        log("Exit delete mode first (or delete selected).");
        return;
      }
      await addSelected();
    });

    btnSelectDelete.addEventListener("click", async () => {
      if (!deleteMode) await enterDeleteMode();
      else await runDeleteSelectedFromCheckboxes();
    });

    controlsWrap.append(btnEdit, btnPaste, btnSelectDelete);

    const h2 = findDateRangeH2(header);
    if (h2) {
      h2.insertAdjacentElement("afterend", controlsWrap);
    } else {
      const row = findCalendarHeaderRightSide(header);
      if (row) {
        row.appendChild(controlsWrap);
        controlsWrap.style.marginLeft = "8px";
      } else {
        controlsWrap.style.cssText = `
          position: fixed;
          top: 10px;
          right: 10px;
          z-index: 2147483647;
          display: flex;
          gap: 8px;
          padding: 8px;
          border-radius: 12px;
          background: rgba(255,255,255,0.95);
          border: 1px solid rgba(0,0,0,0.12);
          box-shadow: 0 10px 26px rgba(0,0,0,0.18);
        `;
        document.body.appendChild(controlsWrap);
        console.warn("[bbcal] Calendar header injection failed → using floating controls.");
      }
    }

    drawerEl = document.createElement("div");
    drawerEl.id = "bbcal-template-drawer";
    drawerEl.className = "bbcal-drawer";
    drawerEl.style.display = loadSelectorOpen() ? "block" : "none";

    selCountEl = document.createElement("div");
    selCountEl.style.cssText = `opacity: 0.9; font-weight: 600; margin-bottom: 8px;`;
    selCountEl.textContent = "Template selected: 0";

    const actionsRow = document.createElement("div");
    actionsRow.style.cssText = `display:flex; gap:8px; align-items:center; flex-wrap: wrap; margin-bottom: 10px;`;

    const btnClear = makeHeaderBtn({ id: "bbcal-clear-template", text: "Clear template" });
    btnClear.addEventListener("click", () => clearTemplate());
    actionsRow.append(btnClear);

    const title = document.createElement("div");
    title.style.cssText = `font-weight: 800; margin-bottom: 4px;`;
    title.textContent = "Weekly template selector (drag to paint)";

    const hint = document.createElement("div");
    hint.style.cssText = `opacity: 0.85; font-size: 12px; margin-bottom: 8px;`;
    hint.textContent =
      "Template is Mon–Sun. Partial weeks are fine: it applies only to visible days and skips missing days.";

    gridEl = document.createElement("div");
    gridEl.className = "bbcal-grid";

    statusLineEl = document.createElement("div");
    statusLineEl.className = "bbcal-log";

    drawerEl.append(title, hint, selCountEl, actionsRow, gridEl, statusLineEl);

    header.insertAdjacentElement("afterend", drawerEl);

    updateSelectionCount();
    if (drawerEl.style.display !== "none") renderSelectionGrid();

    log("Ready. Header buttons added: Edit template / Paste template / Select delete.");
    return true;
  }

  // --------------------------
  // Re-inject on SPA re-renders / week navigation
  // --------------------------
  function watchForRerender() {
    const mo = new MutationObserver(() => {
      if (!qs("#bbcal-header-controls")) {
        try { qs("#bbcal-template-drawer")?.remove(); } catch {}
        drawerEl = null; selCountEl = null; statusLineEl = null; gridEl = null;
        ensureHeaderUI();
      }
    });
    mo.observe(document.documentElement, { childList: true, subtree: true });
  }

  // --------------------------
  // Init
  // --------------------------
  loadTemplate();

  (async () => {
    await waitFor(() => findCalendarHeader(), { timeout: 8000, interval: 100 });
    ensureHeaderUI();
    watchForRerender();
  })();

  window.__bbcal = {
    addSelected,
    deleteByKeySet,
    template,
    getVisibleDateISOs,
    getVisibleDowToDateMap,
    getVisibleAvailabilityAnchors,
    getExistingAvailabilityKeysInView,
    findCalendarHeader,
  };
})();
