// ==UserScript==
// @name         Babbel Calendar Helper (Weekly Template Selector + Partial Weeks)
// @namespace    babbel-calendar-helper
// @version      1.3.2
// @description  Draggable + resizable panel to add/delete Babbel availability using a weekly template (Mon–Sun). Works on partial weeks by mapping visible dates to weekdays. Template persists across sessions.
// @match        https://my.babbel.com/en/live-teachers/calendar
// @grant        none
// ==/UserScript==

/**
 * - Added the ability to ignore slots that are already booked on Babbel when adding availability via the slot selector.
 * NEXT: time to edit the UI of the script as per the todos.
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
  // handling slots that are already booked by ignoring them from the slot selector
  // --------------------------

    function parseInsetTopPx(styleText) {
    // style like: "inset: 549px 0% -610px; z-index: 1;"
    const m = String(styleText || "").match(/inset:\s*([-\d.]+)px/i);
    return m ? Number(m[1]) : null;
  }

  function buildHourTopMap() {
    // Map lane "top px" -> "HH:00" for the current rendered view
    const map = new Map();
    for (const h of HOURS) {
      const lane = getHourLaneRect(h);
      if (!lane) continue;
      map.set(Math.round(lane.top), h);
    }
    return map;
  }

  function nearestHourByTop(topPx, hourTopMap) {
    // Find closest lane top to the event's inset-top
    let bestHour = null;
    let bestDist = Infinity;

    for (const [laneTop, hour] of hourTopMap.entries()) {
      const d = Math.abs(laneTop - topPx);
      if (d < bestDist) {
        bestDist = d;
        bestHour = hour;
      }
    }

    // Guard: if it's too far away, something is off (layout changed / scrolled)
    if (bestDist > 40) return null;
    return bestHour;
  }

  function getExistingAvailabilityKeysInView() {
    // Returns Set of "YYYY-MM-DD|HH:00" for visible "Available" eventboxes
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

      // Convert inset-top to an hour label
      // (event top is relative to the grid; lane top is viewport-relative)
      // So: we compute the event's viewport top via harness.getBoundingClientRect().
      const eventRect = harness.getBoundingClientRect();
      const hour = nearestHourByTop(Math.round(eventRect.top), hourTopMap);
      if (!hour) continue;

      out.add(`${dateISO}|${hour}`);
    }

    return out;
  }


    // ============================================================
  // CHANGE: use BODY columns AND only include dates that match
  // the month shown on the "Submit availability for <Month Year>" button.
  // This fixes end-of-month weeks where next-month days appear but can't be edited.
  // ============================================================
  function getVisibleDateISOs() {
    // Find target month/year from the submit button
    const submitBtn = btnByTextContains("Submit availability for");
    let targetYear = null;
    let targetMonth = null; // 1-12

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

      // Filter out “ghost” columns (0px / basically not there)
      const r = td.getBoundingClientRect();
      if (r.width < 8) continue;

      // If we know the submit month/year, only allow dates in that month/year
      if (targetYear && targetMonth) {
        const y = Number(iso.slice(0, 4));
        const mo = Number(iso.slice(5, 7));
        if (y !== targetYear || mo !== targetMonth) continue; // <-- KEY FIX
      }

      usable.push(iso);
    }

    return [...new Set(usable)];
  }

  

  // Convert dateISO -> our template DOW index (Mon=0 .. Sun=6)
  function dowIndexFromDateISO(dateISO) {
    // Avoid Date("YYYY-MM-DD") UTC parsing surprises; force local midnight
    const d = new Date(dateISO + "T00:00:00");
    const js = d.getDay(); // 0=Sun..6=Sat
    return (js + 6) % 7;   // 0=Mon..6=Sun
  }

  // Build mapping for CURRENT view: dowIndex -> dateISO (only for visible columns)
  function getVisibleDowToDateMap() {
    const dateISOs = getVisibleDateISOs();
    const map = new Map(); // dowIndex -> dateISO

    for (const iso of dateISOs) {
      const dow = dowIndexFromDateISO(iso);
      // If duplicates happen (unlikely), keep the first.
      if (!map.has(dow)) map.set(dow, iso);
    }
    return map;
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

  // Template keys: `${dowIndex}|${hour}`
  const template = new Set();

  const LS = {
    template: "bbcal_week_template_v1",
    selectorOpen: "bbcal_selector_open_v2",
    panelPos: "bbcal_panel_pos_v2",
    panelSize: "bbcal_panel_size_v2",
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
  }

  // Map template -> current visible week slots (works even if partial week)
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

      // ============================================================
      // CHANGE (Partial weeks): treat missing day columns as "skip"
      // - In partial weeks, some template days (e.g., Mon) may not be
      //   visible at all. We *must* not break; just skip them.
      // - Additionally, we sanity-check that the DOM column exists.
      // ============================================================
      if (!dateISO) { skipped++; continue; }
      if (!qs(`td.fc-timegrid-col[data-date="${dateISO}"]`)) { skipped++; continue; }
      // ============================================================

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

    // ============================================================
    // CHANGE (Partial weeks): if day/lane isn't present, SKIP safely
    // instead of failing the entire run.
    // (We return the string "skip" so caller can log + continue.)
    // ============================================================
    if (!dayRect) return "skip_day_missing";
    if (!laneRect) return "skip_hour_lane_missing";
    // ============================================================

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
      log(`Add Selected: ${slots.length} slots → current view (visible days=${mapped.visibleDays}, skipped=${mapped.skipped})`);

      let skippedRuntime = 0; // CHANGE: count skips during run (partial weeks / missing columns)

      for (let i = 0; i < slots.length; i++) {
        const { dateISO, hour } = slots[i];
                const key = `${dateISO}|${hour}`;
        if (existing.has(key)) {
          skippedRuntime++;
          log(`↷ Skipped (already exists): ${dateISO} ${hour}`);
          continue;
        }

        log(`(${i + 1}/${slots.length}) add ${dateISO} ${hour}`);

        const opened = await openAddPopupByCoord(dateISO, hour);

        // ============================================================
        // CHANGE (Partial weeks): skip missing days instead of stopping
        // ============================================================
        if (opened === "skip_day_missing" || opened === "skip_hour_lane_missing") {
          skippedRuntime++;
          log(`↷ Skipped (not visible in this partial week): ${dateISO} ${hour} [${opened}]`);
          continue;
        }
        // ============================================================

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
        log(`Note: skipped ${skippedRuntime} template slots because those day columns aren't visible in this partial week.`);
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
  // DELETE flows
  // --------------------------
  async function deleteOneAnchor(anchor) {
    clickCenter(anchor);

    const delBtn = await waitFor(() => getPopupDeleteButton(), { timeout: 1200, interval: 25 });
    if (!delBtn) return { ok: false, reason: "delete_button_not_found" };

    delBtn.click();

    const closed = await waitFor(() => !getPopupDeleteButton(), { timeout: 1500, interval: 25 });
    if (!closed) return { ok: false, reason: "popup_not_closed" };

    await sleep(80);
    return { ok: true };
  }

  async function deleteSelected() {
    const mapped = getTemplateAsSlotsForCurrentView();
    if (!mapped.ok) {
      log("⚠️ Can't detect visible days. Make sure you're in calendar week view and it has rendered.");
      return;
    }

    const wanted = new Set(mapped.slots.map((s) => `${s.dateISO}|${s.hour}`));
    if (!wanted.size) {
      log("No template slots selected for the currently visible days.");
      return;
    }

    setBusy(true);
    try {
      log(`Delete Selected: deleting visible matches in this view… (wanted=${wanted.size}, skipped=${mapped.skipped})`);
      let deleted = 0;
      let safety = 0;

      while (true) {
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

          log(`🗑️ Deleted selected: ${info.dateISO} ${info.hour} (deleted=${deleted}, remaining=${wanted.size})`);
          break;
        }

        if (!foundMatch) break;

        safety++;
        if (safety > 400) {
          log("⚠️ Safety stop: too many iterations.");
          break;
        }
      }

      log(`✅ Delete Selected finished. Deleted ${deleted}. Remaining not found/visible: ${wanted.size}.`);
    } finally {
      setBusy(false);
    }
  }

  async function deleteAllVisibleWeek() {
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

        idleCycles++;
        log(`⚠️ Hiccup: ${res.reason} (idle ${idleCycles})`);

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
  // UI (draggable + resizable panel)
  // --------------------------
  const defaultPos = { left: 16, top: 120 };
  const defaultSize = { width: 360, height: 560 };

  function loadPos() {
    try {
      const raw = localStorage.getItem(LS.panelPos);
      if (!raw) return defaultPos;
      const p = JSON.parse(raw);
      if (typeof p.left === "number" && typeof p.top === "number") return p;
      return defaultPos;
    } catch {
      return defaultPos;
    }
  }

  function savePos(left, top) {
    localStorage.setItem(LS.panelPos, JSON.stringify({ left, top }));
  }

  function loadSize() {
    try {
      const raw = localStorage.getItem(LS.panelSize);
      if (!raw) return defaultSize;
      const s = JSON.parse(raw);
      if (typeof s.width === "number" && typeof s.height === "number") return s;
      return defaultSize;
    } catch {
      return defaultSize;
    }
  }

  function saveSize(width, height) {
    localStorage.setItem(LS.panelSize, JSON.stringify({ width, height }));
  }

  const panel = document.createElement("div");
  panel.id = "bbcal-panel";

  const pos = loadPos();
  const size = loadSize();

  panel.style.cssText = `
    position: fixed;
    z-index: 2147483647;
    left: ${pos.left}px;
    top: ${pos.top}px;
    width: ${size.width}px;
    height: ${size.height}px;
    min-width: 320px;
    min-height: 240px;
    background: rgba(20,20,20,0.92);
    color: #fff;
    border: 1px solid rgba(255,255,255,0.15);
    border-radius: 10px;
    box-shadow: 0 8px 26px rgba(0,0,0,0.35);
    font: 13px/1.35 system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif;
    user-select: none;
    resize: both;
    overflow: hidden;
  `;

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
  body.style.cssText = `
    padding: 10px;
    height: calc(100% - 44px);
    box-sizing: border-box;
    overflow: auto;
  `;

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
    b.addEventListener("mouseenter", () => {
      b.style.background =
        tone === "danger" ? "rgba(255,80,80,0.32)" :
        tone === "good" ? "rgba(80,200,120,0.32)" :
        "rgba(255,255,255,0.16)";
    });
    b.addEventListener("mouseleave", () => {
      b.style.background =
        tone === "danger" ? "rgba(255,80,80,0.22)" :
        tone === "good" ? "rgba(80,200,120,0.22)" :
        "rgba(255,255,255,0.10)";
    });
    return b;
  }

  const btnAddSelected = mkBtn("Add selected", "bbcal-add-selected", "good");
  const btnDeleteSelected = mkBtn("Delete selected", "bbcal-del-selected", "danger");
  const btnDeleteAll = mkBtn("Delete all (week)", "bbcal-del-all", "danger");
  const btnClearSel = mkBtn("Clear selection", "bbcal-clear", "normal");
  controls.append(btnAddSelected, btnDeleteSelected, btnDeleteAll, btnClearSel);

  const selCount = document.createElement("div");
  selCount.style.cssText = `margin-top: 10px; opacity: 0.9;`;
  selCount.textContent = "Template selected: 0";

  const selectorWrap = document.createElement("div");
  selectorWrap.id = "bbcal-selector-wrap";
  selectorWrap.style.cssText = `
    margin-top: 10px;
    border-top: 1px solid rgba(255,255,255,0.12);
    padding-top: 10px;
    display: none;
  `;

  const selectorTitle = document.createElement("div");
  selectorTitle.style.cssText = `font-weight: 700; margin-bottom: 8px;`;
  selectorTitle.textContent = "Weekly template selector (drag to paint)";

  const selectorHint = document.createElement("div");
  selectorHint.style.cssText = `opacity: 0.85; font-size: 12px; margin-bottom: 8px;`;
  selectorHint.textContent =
    "This is a Mon–Sun template. Partial weeks are fine: the script will apply only to the visible days and skip missing days.";

  const grid = document.createElement("div");
  grid.id = "bbcal-grid";
  grid.style.cssText = `
    max-height: 280px;
    overflow: auto;
    border: 1px solid rgba(255,255,255,0.14);
    border-radius: 10px;
    background: rgba(0,0,0,0.25);
  `;

  selectorWrap.append(selectorTitle, selectorHint, grid);

  const statusLine = document.createElement("div");
  statusLine.style.cssText = `
    margin-top: 10px;
    padding: 8px;
    border-radius: 8px;
    background: rgba(255,255,255,0.08);
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 12px;
    max-height: 120px;
    overflow: auto;
    white-space: pre-wrap;
  `;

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
      panel.style.left = `${Math.max(0, startLeft + dx)}px`;
      panel.style.top = `${Math.max(0, startTop + dy)}px`;
    });

    window.addEventListener("mouseup", () => {
      if (!dragging) return;
      dragging = false;
      savePos(parseFloat(panel.style.left || "0"), parseFloat(panel.style.top || "0"));
    });
  })();

  // Persist size after resize
  (function watchResize() {
    const ro = new ResizeObserver(() => {
      const rect = panel.getBoundingClientRect();
      saveSize(Math.round(rect.width), Math.round(rect.height));
    });
    ro.observe(panel);
  })();

  function log(msg) {
    const t = new Date();
    const stamp = `${pad2(t.getHours())}:${pad2(t.getMinutes())}:${pad2(t.getSeconds())}`;
    statusLine.textContent = `[${stamp}] ${msg}\n` + statusLine.textContent;
  }

  function setBusy(on) {
    for (const b of [btnAddSelected, btnDeleteSelected, btnDeleteAll, btnClearSel]) {
      b.disabled = on;
      b.style.opacity = on ? "0.6" : "1";
      b.style.cursor = on ? "not-allowed" : "pointer";
    }
  }

  function updateSelectionCount() {
    selCount.textContent = `Template selected: ${template.size}`;
  }

  // Selector show/hide
  const toggleBtn = qs("#bbcal-toggle-selector", panel);
  toggleBtn.addEventListener("click", () => {
    const isHidden = selectorWrap.style.display === "none";
    const nowOpen = isHidden;
    selectorWrap.style.display = nowOpen ? "block" : "none";
    toggleBtn.textContent = nowOpen ? "Hide selector" : "Show selector";
    saveSelectorOpen(nowOpen);
    if (nowOpen) renderSelectionGrid();
  });

  // --------------------------
  // Drag-paint selector grid
  // --------------------------
  let paintActive = false;
  let paintMode = null; // true=paint ON, false=paint OFF
  let lastPaintKey = null;

  function applyCellState(cellEl, dowIndex, hour, on) {
    setSelected(dowIndex, hour, on);
    cellEl.style.background = on ? "rgba(80,200,120,0.35)" : "rgba(0,0,0,0.18)";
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

  function renderSelectionGrid() {
    const table = document.createElement("div");
    table.style.cssText = `
      display: grid;
      grid-template-columns: 70px repeat(7, 1fr);
      gap: 1px;
      background: rgba(255,255,255,0.08);
    `;

    const topLeft = document.createElement("div");
    topLeft.style.cssText = `padding: 8px; background: rgba(255,255,255,0.06); font-weight:700; position: sticky; top: 0; z-index: 2;`;
    topLeft.textContent = "Hour";
    table.appendChild(topLeft);

    for (let i = 0; i < 7; i++) {
      const cell = document.createElement("div");
      cell.style.cssText = `padding: 8px; background: rgba(255,255,255,0.06); font-weight:700; text-align:center; position: sticky; top: 0; z-index: 2;`;
      cell.textContent = DOW_LABELS[i];
      table.appendChild(cell);
    }

    for (const hour of HOURS) {
      const hourCell = document.createElement("div");
      hourCell.style.cssText = `padding: 8px; background: rgba(0,0,0,0.20); font-family: ui-monospace, monospace; position: sticky; left: 0; z-index: 1;`;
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
          background: ${selectedNow ? "rgba(80,200,120,0.35)" : "rgba(0,0,0,0.18)"};
          color: #fff;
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

    grid.innerHTML = "";
    grid.appendChild(table);
    updateSelectionCount();
  }

  // Buttons
  btnClearSel.addEventListener("click", () => {
    clearTemplate();
    log("Template selection cleared.");
  });

  btnAddSelected.addEventListener("click", () => addSelected());
  btnDeleteSelected.addEventListener("click", () => deleteSelected());

  btnDeleteAll.addEventListener("click", () => {
    const ok = confirm("Delete ALL submitted availability slots currently visible in this WEEK view?");
    if (ok) deleteAllVisibleWeek();
  });

  // --------------------------
  // Init
  // --------------------------
  loadTemplate();
  updateSelectionCount();

  const openAtStart = loadSelectorOpen();
  selectorWrap.style.display = openAtStart ? "block" : "none";
  toggleBtn.textContent = openAtStart ? "Hide selector" : "Show selector";
  if (openAtStart) renderSelectionGrid();

  log("Ready. Template is Mon–Sun. Partial weeks are supported (missing days are skipped).");

  window.__bbcal = {
    addSelected,
    deleteSelected,
    deleteAllVisibleWeek,
    template,
    getVisibleDateISOs,
    getVisibleDowToDateMap,
    getVisibleAvailabilityAnchors,
  };
})();
