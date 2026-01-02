// ==UserScript==
// @name         Babbel Calendar Helper (Add + Delete Availability)
// @namespace    https://example.local/
// @version      1.0.0
// @description  Floating draggable panel with buttons to add/delete availability on Babbel calendar.
// @match        https://*.babbel.io/*
// @match        https://my.babbel.com/*
// @grant        none
// ==/UserScript==

/**
 * only add classes and delete classes buttons
 * - no slot picker 
 * - worked well, but only for the week that was hardcoded
 */

(() => {
  "use strict";

  /**********************************************************************
   * CONFIG — edit these if you want different dates/times for "Add"
   **********************************************************************/
  const ADD_CONFIG = {
    dates: ["2026-01-06", "2026-01-07", "2026-01-08"],
    hours: ["09:00", "10:00", "11:00", "12:00", "14:00", "16:00"], // 9-1 + 2pm + 4pm
    // optional: slow down if needed
    perSlotDelayMs: 150,
  };

  /**********************************************************************
   * Small utils
   **********************************************************************/
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function waitFor(fn, { timeout = 5000, interval = 50 } = {}) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      const val = fn();
      if (val) return val;
      await sleep(interval);
    }
    return null;
  }

  function qsa(sel, root = document) {
    return Array.from(root.querySelectorAll(sel));
  }

  function findButtonByExactText(text) {
    return qsa("button").find((b) => (b.innerText || "").trim() === text) || null;
  }

  function findButtonByTextContains(needle) {
    return qsa("button").find((b) => (b.innerText || "").trim().includes(needle)) || null;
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

  /**********************************************************************
   * ADD AVAILABILITY SCRIPT (fast click-by-coordinate)
   **********************************************************************/
  function getHourLaneRect(hourHHMM) {
    const timeKey = `${hourHHMM}:00`; // "09:00:00"
    const lane = document.querySelector(`td.fc-timegrid-slot-lane[data-time="${timeKey}"]`);
    return lane ? lane.getBoundingClientRect() : null;
  }

  function getDayColRect(dateISO) {
    const col = document.querySelector(`td.fc-timegrid-col[data-date="${dateISO}"]`);
    return col ? col.getBoundingClientRect() : null;
  }

  async function openSlotPopup(date, hour) {
    const dayRect = getDayColRect(date);
    if (!dayRect) return { ok: false, reason: `day_column_not_found(${date})` };

    const laneRect = getHourLaneRect(hour);
    if (!laneRect) return { ok: false, reason: `hour_lane_not_found(${hour})` };

    const x = dayRect.left + dayRect.width * 0.5;
    const y = laneRect.top + laneRect.height * 0.5;

    const target = document.elementFromPoint(x, y) || document.body;

    dispatchMouse(target, "mousedown", { x, y });
    dispatchMouse(target, "mouseup", { x, y });
    dispatchMouse(target, "click", { x, y });

    const popupTitle = await waitFor(
      () => qsa("h3").find((h) => (h.innerText || "").trim() === "Add availability"),
      { timeout: 2500, interval: 50 }
    );

    if (!popupTitle) return { ok: false, reason: "popup_not_opened" };
    return { ok: true };
  }

  async function clickPopupAdd() {
    const addBtn = await waitFor(() => findButtonByExactText("Add"), { timeout: 1500, interval: 25 });
    if (!addBtn) return { ok: false, reason: "add_button_not_found" };

    addBtn.click();

    // wait for popup to disappear (best-effort)
    await waitFor(
      () => !qsa("h3").some((h) => (h.innerText || "").trim() === "Add availability"),
      { timeout: 2000, interval: 50 }
    );

    return { ok: true };
  }

  async function clickSubmitAvailability() {
    const submitBtn = await waitFor(() => findButtonByTextContains("Submit availability for"), {
      timeout: 2500,
      interval: 50,
    });

    if (!submitBtn) return { ok: false, reason: "submit_button_not_found" };

    const isDisabled =
      submitBtn.disabled ||
      submitBtn.getAttribute("disabled") !== null ||
      submitBtn.getAttribute("aria-disabled") === "true";

    if (isDisabled) {
      // give UI a moment to enable after drafts appear
      await sleep(600);
    }

    submitBtn.click();
    return { ok: true };
  }

  async function runAddAvailability(log) {
    const { dates, hours, perSlotDelayMs } = ADD_CONFIG;
    const slots = [];
    for (const d of dates) for (const h of hours) slots.push({ date: d, hour: h });

    log(`Add: starting (${slots.length} slots)…`);

    for (let i = 0; i < slots.length; i++) {
      const { date, hour } = slots[i];
      log(`Add: (${i + 1}/${slots.length}) ${date} ${hour}`);

      const opened = await openSlotPopup(date, hour);
      if (!opened.ok) {
        log(`Add: ❌ failed to open popup at ${date} ${hour} (${opened.reason})`);
        throw new Error(`Add failed: ${opened.reason}`);
      }

      const added = await clickPopupAdd();
      if (!added.ok) {
        log(`Add: ❌ failed to click Add at ${date} ${hour} (${added.reason})`);
        throw new Error(`Add failed: ${added.reason}`);
      }

      if (perSlotDelayMs) await sleep(perSlotDelayMs);
    }

    log("Add: drafts done → clicking Submit…");
    await sleep(250);

    const submitted = await clickSubmitAvailability();
    if (!submitted.ok) {
      log(`Add: ⚠️ couldn't click Submit (${submitted.reason}). You can click it manually.`);
      return;
    }

    log("Add: ✅ submit clicked.");
  }

  /**********************************************************************
   * DELETE AVAILABILITY SCRIPT (your earlier “original” approach)
   * - Clicks visible "Available" slot boxes
   * - Opens popup and clicks button[title="Delete availability"]
   **********************************************************************/
  const getAvailableSpans = () =>
    Array.from(document.querySelectorAll('[data-testid="slot-eventbox-free"] span')).filter(
      (span) => span.textContent.trim() === "Available"
    );

  async function runDeleteAvailability(log) {
    log("Delete: starting…");

    let attempt = 0;

    while (true) {
      const spans = getAvailableSpans();

      if (spans.length === 0) {
        log("Delete: ✅ no more Available slots found.");
        break;
      }

      const span = spans[0];
      attempt++;
      log(`Delete: (${attempt}) clicking next Available slot…`);
      span.click();

      // Wait until the delete button for THIS popup exists
      const deleteBtn = await waitFor(
        () => document.querySelector('button[title="Delete availability"]'),
        { timeout: 2000, interval: 50 }
      );

      if (!deleteBtn) {
        log("Delete: ⚠️ popup opened but delete button not found (skipping this one).");
        // Try to close popup if present (best-effort)
        const closeBtn = document.querySelector('button[title="close"], button[aria-label="close"]');
        if (closeBtn) closeBtn.click();
        await sleep(150);
        continue;
      }

      deleteBtn.click();
      log("Delete: 🗑️ clicked delete.");

      // Wait for popup to close or for button to disappear
      await waitFor(
        () => !document.querySelector('button[title="Delete availability"]'),
        { timeout: 2500, interval: 50 }
      );

      // Small buffer so the UI updates (prevents “reappears then disappears” visual jitter)
      await sleep(150);
    }
  }

  /**********************************************************************
   * FLOATING DRAGGABLE GUI
   **********************************************************************/
  function makePanel() {
    const panel = document.createElement("div");
    panel.id = "bb-helper-panel";
    panel.style.cssText = `
      position: fixed;
      top: 120px;
      right: 20px;
      width: 260px;
      z-index: 999999;
      font-family: system-ui, -apple-system, Segoe UI, Roboto, Arial, sans-serif;
      color: #151515;
    `;

    const header = document.createElement("div");
    header.style.cssText = `
      cursor: move;
      user-select: none;
      background: #151515;
      color: #fff;
      padding: 10px 12px;
      border-radius: 10px 10px 0 0;
      font-weight: 600;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    `;
    header.textContent = "Babbel Helper";

    const body = document.createElement("div");
    body.style.cssText = `
      background: rgba(255,255,255,0.95);
      backdrop-filter: blur(6px);
      border: 1px solid rgba(0,0,0,0.12);
      border-top: 0;
      padding: 10px 12px 12px;
      border-radius: 0 0 10px 10px;
      box-shadow: 0 10px 30px rgba(0,0,0,0.18);
    `;

    const btnRow = document.createElement("div");
    btnRow.style.cssText = `display: flex; gap: 8px; margin-bottom: 10px;`;

    const addBtn = document.createElement("button");
    addBtn.textContent = "Add classes";
    addBtn.style.cssText = `
      flex: 1;
      padding: 10px 8px;
      border-radius: 8px;
      border: 1px solid rgba(0,0,0,0.15);
      background: #fe4d01;
      color: white;
      font-weight: 600;
      cursor: pointer;
    `;

    const delBtn = document.createElement("button");
    delBtn.textContent = "Delete classes";
    delBtn.style.cssText = `
      flex: 1;
      padding: 10px 8px;
      border-radius: 8px;
      border: 1px solid rgba(0,0,0,0.15);
      background: #fff;
      color: #151515;
      font-weight: 600;
      cursor: pointer;
    `;

    const stopHint = document.createElement("div");
    stopHint.style.cssText = `font-size: 12px; opacity: 0.75; margin: 4px 0 8px;`;
    stopHint.textContent = "Tip: keep the calendar week visible while running.";

    const logBox = document.createElement("div");
    logBox.style.cssText = `
      font-size: 12px;
      line-height: 1.25rem;
      max-height: 160px;
      overflow: auto;
      background: rgba(0,0,0,0.04);
      border: 1px solid rgba(0,0,0,0.08);
      border-radius: 8px;
      padding: 8px;
      white-space: pre-wrap;
    `;
    logBox.textContent = "Ready.\n";

    const setBusy = (busy) => {
      addBtn.disabled = busy;
      delBtn.disabled = busy;
      addBtn.style.opacity = busy ? "0.6" : "1";
      delBtn.style.opacity = busy ? "0.6" : "1";
      addBtn.style.cursor = busy ? "not-allowed" : "pointer";
      delBtn.style.cursor = busy ? "not-allowed" : "pointer";
    };

    const log = (msg) => {
      const stamp = new Date().toLocaleTimeString();
      logBox.textContent += `[${stamp}] ${msg}\n`;
      logBox.scrollTop = logBox.scrollHeight;
      // also mirror to console (useful for debugging)
      console.log(`[Babbel Helper] ${msg}`);
    };

    addBtn.addEventListener("click", async () => {
      try {
        setBusy(true);
        log("▶ Running Add…");
        await runAddAvailability(log);
        log("✅ Add finished.");
      } catch (e) {
        log(`❌ Add error: ${e?.message || e}`);
      } finally {
        setBusy(false);
      }
    });

    delBtn.addEventListener("click", async () => {
      try {
        setBusy(true);
        log("▶ Running Delete…");
        await runDeleteAvailability(log);
        log("✅ Delete finished.");
      } catch (e) {
        log(`❌ Delete error: ${e?.message || e}`);
      } finally {
        setBusy(false);
      }
    });

    btnRow.appendChild(addBtn);
    btnRow.appendChild(delBtn);

    body.appendChild(btnRow);
    body.appendChild(stopHint);
    body.appendChild(logBox);

    panel.appendChild(header);
    panel.appendChild(body);

    // Dragging (simple + reliable)
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let startLeft = 0;
    let startTop = 0;

    function onMouseDown(e) {
      dragging = true;
      const rect = panel.getBoundingClientRect();
      startX = e.clientX;
      startY = e.clientY;
      startLeft = rect.left;
      startTop = rect.top;

      // switch from right-based to left-based positioning to prevent jitter
      panel.style.right = "auto";
      panel.style.left = `${startLeft}px`;
      panel.style.top = `${startTop}px`;

      document.addEventListener("mousemove", onMouseMove);
      document.addEventListener("mouseup", onMouseUp);
      e.preventDefault();
    }

    function onMouseMove(e) {
      if (!dragging) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;

      // keep it inside viewport
      const newLeft = Math.min(
        Math.max(0, startLeft + dx),
        window.innerWidth - panel.offsetWidth
      );
      const newTop = Math.min(
        Math.max(0, startTop + dy),
        window.innerHeight - panel.offsetHeight
      );

      panel.style.left = `${newLeft}px`;
      panel.style.top = `${newTop}px`;
    }

    function onMouseUp() {
      dragging = false;
      document.removeEventListener("mousemove", onMouseMove);
      document.removeEventListener("mouseup", onMouseUp);
    }

    header.addEventListener("mousedown", onMouseDown);

    return panel;
  }

  function mount() {
    // avoid duplicate panels if Tampermonkey re-injects
    if (document.getElementById("bb-helper-panel")) return;

    const panel = makePanel();
    document.body.appendChild(panel);
    console.log("[Babbel Helper] Panel mounted.");
  }

  // Mount after DOM is ready
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mount);
  } else {
    mount();
  }
})();
