(function (root) {
  "use strict";

  const OPS = ["mul", "pct", "sub"];
  const OP_META = {
    mul: { symbol: "×", label: "Multiply", placeholder: "Qty / ×" },
    pct: { symbol: "%", label: "Discount %", placeholder: "% off" },
    sub: { symbol: "−", label: "Minus", placeholder: "Minus" },
  };

  const DISCOUNT_MODES = ["sub", "pct"];
  const STORAGE_KEY = "fastcalc_state_v1";
  const THEME_KEY = "fastcalc_theme";

  function roundCalc(num) {
    if (!Number.isFinite(num)) return 0;
    return Math.round((num + Number.EPSILON) * 1e6) / 1e6;
  }

  function parseNumber(str) {
    if (typeof str !== "string") return null;
    const trimmed = str.trim();
    if (!trimmed || trimmed === "." || trimmed === "-") return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }

  function formatNumber(num, maxDecimals = 4) {
    if (!Number.isFinite(num)) return "0";
    const cleaned = Math.abs(num) < 1e-9 ? 0 : roundCalc(num);
    return new Intl.NumberFormat(undefined, {
      maximumFractionDigits: maxDecimals,
    }).format(cleaned);
  }

  /**
   * Process raw input string for numeric decimal entry & double-dot ("..") jump.
   * Preserves a single trailing dot while typing (e.g. "12.5.") so a second dot
   * forms "12.5.." and triggers `jump: true`.
   */
  function processDecimalInput(raw, isBlur = false) {
    const allowed = String(raw || "").replace(/[^0-9.]/g, "");
    const hasDoubleDot = allowed.includes("..");

    let work = hasDoubleDot ? allowed.replace(/\.\./g, "") : allowed;

    // Keep at most one decimal dot; allow temporary trailing dot only while editing
    const endsWithSingleDot =
      !hasDoubleDot &&
      !isBlur &&
      work.endsWith(".") &&
      !work.slice(0, -1).endsWith(".");

    const firstDot = work.indexOf(".");
    if (firstDot !== -1) {
      const head = work.slice(0, firstDot + 1);
      const tail = work.slice(firstDot + 1).replace(/\./g, "");
      work = head + tail;
      if (endsWithSingleDot && !work.endsWith(".")) {
        work = work + ".";
      }
    }

    if (isBlur && work.endsWith(".")) {
      work = work.slice(0, -1);
    }

    return { value: work, jump: hasDoubleDot };
  }

  function calcLine(line) {
    const amount = parseNumber(line.amount);
    const value = parseNumber(line.value);

    if (amount === null) {
      return { total: 0, formula: "", subDetail: "", hasAmount: false };
    }

    if (value === null) {
      return {
        total: roundCalc(amount),
        formula: formatNumber(amount),
        subDetail: "",
        hasAmount: true,
      };
    }

    if (line.op === "pct") {
      const less = roundCalc(amount * (value / 100));
      const total = roundCalc(amount - less);
      return {
        total,
        formula: `${formatNumber(amount)} − ${formatNumber(value)}% (−${formatNumber(less)})`,
        subDetail: `−${formatNumber(less)} (${formatNumber(value)}% off)`,
        hasAmount: true,
      };
    }

    if (line.op === "sub") {
      const total = roundCalc(amount - value);
      const pctOff = amount !== 0 ? roundCalc((value / amount) * 100) : 0;
      const pctText = amount !== 0 ? ` (${formatNumber(pctOff, 2)}% off)` : "";
      const subDetail =
        amount !== 0
          ? `${formatNumber(pctOff, 2)}% off (−${formatNumber(value)})`
          : `−${formatNumber(value)}`;
      return {
        total,
        pctOff,
        formula: `${formatNumber(amount)} − ${formatNumber(value)}${pctText}`,
        subDetail,
        hasAmount: true,
      };
    }

    // Default: multiplication
    const total = roundCalc(amount * value);
    return {
      total,
      formula: `${formatNumber(amount)} × ${formatNumber(value)}`,
      subDetail: "",
      hasAmount: true,
    };
  }

  function calcSummary(lines, discountMode, discountStr) {
    let subtotal = 0;
    let totalProducts = 0;
    let totalQty = 0;
    for (const line of lines) {
      const res = calcLine(line);
      if (res.hasAmount) {
        totalProducts += 1;
        if (line.op === "mul") {
          const mulVal = parseNumber(line.value);
          totalQty = roundCalc(totalQty + (mulVal !== null ? mulVal : 1));
        } else {
          totalQty = roundCalc(totalQty + 1);
        }
      }
      subtotal = roundCalc(subtotal + res.total);
    }

    const rawDiscount = parseNumber(discountStr);
    let discountAmount = 0;
    let discountPercent = 0;

    if (rawDiscount !== null && rawDiscount > 0) {
      if (discountMode === "pct") {
        discountPercent = rawDiscount;
        discountAmount = roundCalc(subtotal * (discountPercent / 100));
      } else {
        discountAmount = rawDiscount;
        discountPercent =
          subtotal !== 0 ? roundCalc((discountAmount / subtotal) * 100) : 0;
      }
    }

    const finalTotal = roundCalc(subtotal - discountAmount);
    return {
      subtotal,
      totalProducts,
      totalQty,
      totalLines: lines.length,
      discountAmount,
      discountPercent,
      hasDiscount: rawDiscount !== null && rawDiscount > 0,
      finalTotal,
    };
  }

  function nextOp(current) {
    const idx = OPS.indexOf(current);
    return OPS[(idx + 1) % OPS.length];
  }

  function nextDiscountMode(current) {
    const idx = DISCOUNT_MODES.indexOf(current);
    return DISCOUNT_MODES[(idx + 1) % DISCOUNT_MODES.length];
  }

  // Export pure helpers for testing in Node
  const api = {
    OPS,
    OP_META,
    roundCalc,
    parseNumber,
    formatNumber,
    processDecimalInput,
    calcLine,
    calcSummary,
    nextOp,
    nextDiscountMode,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }

  if (typeof document === "undefined") {
    return;
  }

  // ---- Browser UI Controller ----
  let nextLineId = 1;
  let state = loadState();
  let undoSnapshot = null;
  let toastTimer = null;
  let isDiscountOpen = false;
  let baseViewportHeight = window.innerHeight || 0;

  const appShell = document.querySelector(".app-shell");
  const linesContainer = document.getElementById("lines-container");
  const addLineBtn = document.getElementById("add-line-btn");
  const lineCountEl = document.getElementById("line-count");
  const discountToggleBtn = document.getElementById("discount-toggle-btn");
  const discountRow = document.getElementById("discount-row");
  const subtotalEl = document.getElementById("subtotal-value");
  const discountModeBtn = document.getElementById("discount-mode-btn");
  const discountInput = document.getElementById("discount-input");
  const discountFeedbackEl = document.getElementById("discount-feedback");
  const finalTotalEl = document.getElementById("final-total-value");
  const previewBtn = document.getElementById("preview-btn");
  const previewModal = document.getElementById("preview-modal");
  const billDateEl = document.getElementById("bill-date");
  const billMetaEl = document.getElementById("bill-meta");
  const billBodyEl = document.getElementById("bill-body");
  const previewCopyBtn = document.getElementById("preview-copy-btn");
  const previewCloseBtn = document.getElementById("preview-close-btn");
  const themeBtn = document.getElementById("theme-btn");
  const shareBtn = document.getElementById("share-btn");
  const clearBtn = document.getElementById("clear-btn");
  const confirmModal = document.getElementById("confirm-modal");
  const confirmCancelBtn = document.getElementById("confirm-cancel-btn");
  const confirmClearBtn = document.getElementById("confirm-clear-btn");
  const toastEl = document.getElementById("toast");
  const SWIPE_ACTION_WIDTH = 132;

  function createLine(op = "mul", amount = "", value = "") {
    return {
      id: nextLineId++,
      op: OPS.includes(op) ? op : "mul",
      amount: String(amount),
      value: String(value),
    };
  }

  function defaultState() {
    return {
      lines: [createLine("mul")],
      discountMode: "sub",
      discountValue: "",
    };
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.lines) || parsed.lines.length === 0) {
        return defaultState();
      }
      return {
        lines: parsed.lines.map((l) => createLine(l.op, l.amount || "", l.value || "")),
        discountMode: DISCOUNT_MODES.includes(parsed.discountMode)
          ? parsed.discountMode
          : "sub",
        discountValue: typeof parsed.discountValue === "string" ? parsed.discountValue : "",
      };
    } catch (e) {
      return defaultState();
    }
  }

  function saveState() {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          lines: state.lines.map(({ op, amount, value }) => ({ op, amount, value })),
          discountMode: state.discountMode,
          discountValue: state.discountValue,
        })
      );
    } catch (e) {}
  }

  function closeAllSwipes(exceptCard = null) {
    const cards = linesContainer.querySelectorAll(
      ".line-card.is-swiped-open, .line-card.is-swiping"
    );
    cards.forEach((c) => {
      if (c === exceptCard) return;
      if (typeof c._closeSwipe === "function") {
        c._closeSwipe();
      }
    });
  }

  function buildLineCard(line, index) {
    const card = document.createElement("div");
    card.className = "line-card";
    card.dataset.lineId = String(line.id);

    const meta = OP_META[line.op];

    card.innerHTML = `
      <div class="line-swipe-actions" aria-hidden="true">
        <button type="button" class="swipe-btn swipe-cancel-btn">
          Cancel
        </button>
        <button
          type="button"
          class="swipe-btn swipe-delete-btn"
          aria-label="Delete line ${index + 1}"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M3 6h18" />
            <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
            <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
          </svg>
          <span>Delete</span>
        </button>
      </div>
      <div class="line-card-content">
        <div class="line-inputs-row">
          <span class="line-index">${index + 1}</span>
          <input
            type="text"
            inputmode="decimal"
            enterkeyhint="next"
            autocomplete="off"
            autocorrect="off"
            spellcheck="false"
            class="num-input amount-input"
            placeholder="Amount"
            aria-label="Line ${index + 1} amount"
          />
          <button
            type="button"
            class="op-btn"
            data-op="${line.op}"
            aria-label="Line ${index + 1} operator: ${meta.label}. Tap to switch."
            title="Tap to switch × / % / −"
          >${meta.symbol}</button>
          <input
            type="text"
            inputmode="decimal"
            enterkeyhint="next"
            autocomplete="off"
            autocorrect="off"
            spellcheck="false"
            class="num-input value-input"
            placeholder="${meta.placeholder}"
            aria-label="Line ${index + 1} ${meta.label} value"
          />
          <span class="line-total"></span>
        </div>
        <div class="line-result-row" hidden>
          <span class="line-formula"></span>
        </div>
      </div>
    `;

    const swipeActionsEl = card.querySelector(".line-swipe-actions");
    const swipeCancelBtn = card.querySelector(".swipe-cancel-btn");
    const swipeDeleteBtn = card.querySelector(".swipe-delete-btn");
    const contentEl = card.querySelector(".line-card-content");
    const amountInput = card.querySelector(".amount-input");
    const opBtn = card.querySelector(".op-btn");
    const valueInput = card.querySelector(".value-input");

    let isOpen = false;
    let offset = 0;
    let baseOffset = 0;
    let startX = 0;
    let startY = 0;
    let tracking = false;
    let swiping = false;
    let suppressClickUntil = 0;

    function openSwipe() {
      closeAllSwipes(card);
      isOpen = true;
      offset = -SWIPE_ACTION_WIDTH;
      card.classList.add("is-swiped-open");
      card.classList.remove("is-swiping", "is-dragging");
      swipeActionsEl.setAttribute("aria-hidden", "false");
      contentEl.style.transform = `translateX(${offset}px)`;
    }

    function closeSwipe() {
      isOpen = false;
      offset = 0;
      card.classList.remove("is-swiped-open", "is-swiping", "is-dragging");
      swipeActionsEl.setAttribute("aria-hidden", "true");
      contentEl.style.transform = "";
    }

    card._closeSwipe = closeSwipe;

    contentEl.addEventListener("pointerdown", (e) => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      startX = e.clientX;
      startY = e.clientY;
      baseOffset = isOpen ? -SWIPE_ACTION_WIDTH : 0;
      offset = baseOffset;
      tracking = true;
      swiping = false;
    });

    contentEl.addEventListener("pointermove", (e) => {
      if (!tracking) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;

      if (!swiping) {
        if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) {
          tracking = false;
          return;
        }
        if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy)) {
          if (baseOffset === 0 && dx > 0) {
            tracking = false;
            return;
          }
          swiping = true;
          closeAllSwipes(card);
          card.classList.add("is-swiping", "is-dragging");
          swipeActionsEl.setAttribute("aria-hidden", "false");
          if (
            document.activeElement &&
            contentEl.contains(document.activeElement)
          ) {
            document.activeElement.blur();
          }
          try {
            contentEl.setPointerCapture(e.pointerId);
          } catch (_) {}
        }
      }

      if (swiping) {
        offset = Math.max(-SWIPE_ACTION_WIDTH, Math.min(0, baseOffset + dx));
        contentEl.style.transform = `translateX(${offset}px)`;
      }
    });

    function finishSwipe(e) {
      if (!tracking) return;
      tracking = false;
      if (!swiping) return;

      swiping = false;
      suppressClickUntil = Date.now() + 250;
      card.classList.remove("is-dragging");
      try {
        contentEl.releasePointerCapture(e.pointerId);
      } catch (_) {}

      if (offset <= -52) {
        openSwipe();
      } else {
        closeSwipe();
      }
    }

    contentEl.addEventListener("pointerup", finishSwipe);
    contentEl.addEventListener("pointercancel", finishSwipe);

    contentEl.addEventListener(
      "click",
      (e) => {
        if (Date.now() < suppressClickUntil) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        if (isOpen) {
          e.preventDefault();
          e.stopPropagation();
          closeSwipe();
        }
      },
      true
    );

    swipeCancelBtn.addEventListener("click", () => {
      closeSwipe();
    });

    swipeDeleteBtn.addEventListener("click", () => {
      removeLine(line.id);
    });

    amountInput.value = line.amount;
    valueInput.value = line.value;

    updateLineDisplay(card, line);

    amountInput.addEventListener("input", () => {
      const res = processDecimalInput(amountInput.value, false);
      if (amountInput.value !== res.value) {
        amountInput.value = res.value;
      }
      line.amount = res.value;
      updateLineDisplay(card, line);
      updateSummary();
      saveState();

      if (res.jump) {
        valueInput.focus();
        valueInput.select();
      }
    });

    amountInput.addEventListener("blur", () => {
      const res = processDecimalInput(amountInput.value, true);
      if (amountInput.value !== res.value) {
        amountInput.value = res.value;
        line.amount = res.value;
        updateLineDisplay(card, line);
        updateSummary();
        saveState();
      }
    });

    amountInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        valueInput.focus();
        valueInput.select();
      }
    });

    opBtn.addEventListener("click", () => {
      line.op = nextOp(line.op);
      const nextMeta = OP_META[line.op];
      opBtn.dataset.op = line.op;
      opBtn.textContent = nextMeta.symbol;
      const idx = state.lines.indexOf(line);
      opBtn.setAttribute(
        "aria-label",
        `Line ${idx + 1} operator: ${nextMeta.label}. Tap to switch.`
      );
      valueInput.placeholder = nextMeta.placeholder;
      valueInput.setAttribute(
        "aria-label",
        `Line ${idx + 1} ${nextMeta.label} value`
      );
      updateLineDisplay(card, line);
      updateSummary();
      saveState();
    });

    valueInput.addEventListener("input", () => {
      const res = processDecimalInput(valueInput.value, false);
      if (valueInput.value !== res.value) {
        valueInput.value = res.value;
      }
      line.value = res.value;
      updateLineDisplay(card, line);
      updateSummary();
      saveState();

      if (res.jump) {
        jumpFromLineValue(line.id);
      }
    });

    valueInput.addEventListener("blur", () => {
      const res = processDecimalInput(valueInput.value, true);
      if (valueInput.value !== res.value) {
        valueInput.value = res.value;
        line.value = res.value;
        updateLineDisplay(card, line);
        updateSummary();
        saveState();
      }
    });

    valueInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        jumpFromLineValue(line.id);
      }
    });

    return card;
  }

  function updateLineDisplay(card, line) {
    const resultRow = card.querySelector(".line-result-row");
    const formulaEl = card.querySelector(".line-formula");
    const totalEl = card.querySelector(".line-total");
    const res = calcLine(line);

    if (!res.hasAmount) {
      resultRow.hidden = true;
      formulaEl.textContent = "";
      totalEl.textContent = "= 0";
      totalEl.classList.remove("is-negative");
      return;
    }

    if (res.subDetail) {
      formulaEl.textContent = res.subDetail;
      resultRow.hidden = false;
    } else {
      formulaEl.textContent = "";
      resultRow.hidden = true;
    }

    totalEl.textContent = `= ${formatNumber(res.total)}`;
    totalEl.classList.toggle("is-negative", res.total < 0);
  }

  function renderLines() {
    linesContainer.innerHTML = "";
    state.lines.forEach((line, index) => {
      linesContainer.appendChild(buildLineCard(line, index));
    });
    updateSummary();
  }

  function refreshLineIndices() {
    const cards = linesContainer.querySelectorAll(".line-card");
    cards.forEach((card, i) => {
      const idxEl = card.querySelector(".line-index");
      if (idxEl) idxEl.textContent = String(i + 1);
      const amountInput = card.querySelector(".amount-input");
      const valueInput = card.querySelector(".value-input");
      const deleteBtn = card.querySelector(".swipe-delete-btn");
      if (amountInput) amountInput.setAttribute("aria-label", `Line ${i + 1} amount`);
      if (valueInput) {
        const op = state.lines[i] ? state.lines[i].op : "mul";
        valueInput.setAttribute("aria-label", `Line ${i + 1} ${OP_META[op].label} value`);
      }
      if (deleteBtn) deleteBtn.setAttribute("aria-label", `Delete line ${i + 1}`);
    });
  }

  function addNewLine(focusNew = true) {
    const line = createLine("mul");
    state.lines.push(line);
    const card = buildLineCard(line, state.lines.length - 1);
    linesContainer.appendChild(card);
    updateSummary();
    saveState();

    if (focusNew) {
      const amountInput = card.querySelector(".amount-input");
      if (amountInput) {
        amountInput.focus();
        card.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    }
  }

  function jumpFromLineValue(lineId) {
    const idx = state.lines.findIndex((l) => l.id === lineId);
    if (idx === -1) return;

    if (idx === state.lines.length - 1) {
      addNewLine(true);
    } else {
      const nextLine = state.lines[idx + 1];
      const nextCard = linesContainer.querySelector(
        `[data-line-id="${nextLine.id}"]`
      );
      const nextAmount = nextCard && nextCard.querySelector(".amount-input");
      if (nextAmount) {
        nextAmount.focus();
        nextAmount.select();
      }
    }
  }

  function removeLine(lineId) {
    if (state.lines.length === 1) {
      const only = state.lines[0];
      only.op = "mul";
      only.amount = "";
      only.value = "";
      renderLines();
      saveState();
      const firstInput = linesContainer.querySelector(".amount-input");
      if (firstInput) firstInput.focus();
      return;
    }

    const idx = state.lines.findIndex((l) => l.id === lineId);
    if (idx === -1) return;
    state.lines.splice(idx, 1);
    const card = linesContainer.querySelector(`[data-line-id="${lineId}"]`);
    if (card) card.remove();
    refreshLineIndices();
    updateSummary();
    saveState();
  }

  function syncVisualViewport() {
    if (!appShell) return;
    const vv = window.visualViewport;
    if (!vv) {
      appShell.style.height = "";
      appShell.style.transform = "";
      return;
    }

    const currentMax = Math.max(baseViewportHeight, window.innerHeight);
    const kbOpen = vv.height < currentMax - 100;
    if (!kbOpen) {
      baseViewportHeight = Math.max(window.innerHeight, vv.height);
    }

    document.documentElement.classList.toggle("is-keyboard-open", kbOpen);
    appShell.style.height = kbOpen ? `${Math.round(vv.height)}px` : "";

    if (vv.offsetTop > 0 || window.scrollY > 0) {
      window.scrollTo(0, 0);
    }
    appShell.style.transform =
      vv.offsetTop > 0 ? `translateY(${Math.round(vv.offsetTop)}px)` : "";

    if (
      kbOpen &&
      document.activeElement &&
      linesContainer.contains(document.activeElement)
    ) {
      document.activeElement.scrollIntoView({ block: "nearest" });
    }
  }

  function setDiscountOpen(open, focusInput = false) {
    isDiscountOpen = Boolean(open);
    discountRow.hidden = !isDiscountOpen;
    discountToggleBtn.classList.toggle("is-open", isDiscountOpen);
    discountToggleBtn.setAttribute("aria-expanded", String(isDiscountOpen));
    if (isDiscountOpen && focusInput) {
      try {
        discountInput.focus({ preventScroll: true });
      } catch (e) {
        discountInput.focus();
      }
      discountInput.select();
      syncVisualViewport();
      setTimeout(syncVisualViewport, 100);
      setTimeout(syncVisualViewport, 250);
      setTimeout(syncVisualViewport, 450);
    }
  }

  function updateDiscountControls() {
    const isPct = state.discountMode === "pct";
    discountModeBtn.dataset.mode = state.discountMode;
    discountModeBtn.textContent = isPct ? "%" : "−";
    discountModeBtn.setAttribute(
      "aria-label",
      isPct
        ? "Discount mode: Percentage. Tap to switch to minus amount."
        : "Discount mode: Minus amount. Tap to switch to percentage."
    );
    discountInput.placeholder = isPct ? "Discount %" : "Discount amt";
    if (discountInput.value !== state.discountValue) {
      discountInput.value = state.discountValue;
    }
  }

  function updateSummary() {
    const summary = calcSummary(
      state.lines,
      state.discountMode,
      state.discountValue
    );

    const prodLabel =
      summary.totalProducts === 1 ? "1 product" : `${summary.totalProducts} products`;
    lineCountEl.textContent = `${prodLabel} · ${formatNumber(summary.totalQty)} qty`;
    subtotalEl.textContent = formatNumber(summary.subtotal);

    discountToggleBtn.classList.toggle("has-discount", summary.hasDiscount);
    if (summary.hasDiscount) {
      discountToggleBtn.textContent = `−${formatNumber(summary.discountAmount)} (${formatNumber(summary.discountPercent, 2)}% off)`;
    } else {
      discountToggleBtn.textContent = isDiscountOpen ? "Discount" : "+ Discount";
    }

    discountFeedbackEl.classList.remove("is-active", "is-over");
    if (!summary.hasDiscount) {
      discountFeedbackEl.textContent = "No discount";
    } else if (state.discountMode === "sub") {
      const pctText = formatNumber(summary.discountPercent, 2);
      discountFeedbackEl.textContent = `${pctText}% off (−${formatNumber(summary.discountAmount)})`;
      discountFeedbackEl.classList.add(
        summary.discountPercent > 100 ? "is-over" : "is-active"
      );
    } else {
      const amtText = formatNumber(summary.discountAmount);
      discountFeedbackEl.textContent = `−${amtText} (${formatNumber(summary.discountPercent, 2)}% off)`;
      discountFeedbackEl.classList.add(
        summary.discountPercent > 100 ? "is-over" : "is-active"
      );
    }

    finalTotalEl.textContent = formatNumber(summary.finalTotal);
    finalTotalEl.classList.toggle("is-negative", summary.finalTotal < 0);
  }

  function showToast(message, undoAction = null) {
    clearTimeout(toastTimer);
    toastEl.innerHTML = "";
    const textSpan = document.createElement("span");
    textSpan.textContent = message;
    toastEl.appendChild(textSpan);

    if (undoAction) {
      const undoBtn = document.createElement("button");
      undoBtn.type = "button";
      undoBtn.className = "toast-undo";
      undoBtn.textContent = "Undo";
      undoBtn.addEventListener("click", () => {
        clearTimeout(toastTimer);
        toastEl.hidden = true;
        undoAction();
      });
      toastEl.appendChild(undoBtn);
    }

    toastEl.hidden = false;
    toastTimer = setTimeout(() => {
      toastEl.hidden = true;
    }, undoAction ? 4500 : 2200);
  }

  function buildSummaryText() {
    const summary = calcSummary(
      state.lines,
      state.discountMode,
      state.discountValue
    );
    const rows = ["FastCalc Summary"];
    let itemNo = 1;
    state.lines.forEach((line) => {
      const res = calcLine(line);
      if (res.hasAmount) {
        rows.push(`${itemNo}. ${res.formula} = ${formatNumber(res.total)}`);
        itemNo += 1;
      }
    });
    if (rows.length === 1) {
      rows.push("(No entries)");
    }
    rows.push("----------------");
    const prodLabel =
      summary.totalProducts === 1 ? "1 product" : `${summary.totalProducts} products`;
    rows.push(
      `Subtotal (${prodLabel}, ${formatNumber(summary.totalQty)} qty): ${formatNumber(summary.subtotal)}`
    );
    if (summary.hasDiscount) {
      rows.push(
        `Discount (${formatNumber(summary.discountPercent, 2)}%): -${formatNumber(summary.discountAmount)}`
      );
    }
    rows.push(`Final Total: ${formatNumber(summary.finalTotal)}`);
    return rows.join("\n");
  }

  async function copySummary() {
    const text = buildSummaryText();
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      showToast("Summary copied!");
    } catch (e) {
      showToast("Could not copy summary");
    }
  }

  function hasClearableContent() {
    return (
      state.lines.length > 1 ||
      state.lines.some((l) => l.amount !== "" || l.value !== "" || l.op !== "mul") ||
      state.discountValue !== ""
    );
  }

  function openClearConfirm() {
    closeAllSwipes();
    if (!hasClearableContent()) {
      showToast("Already empty");
      const firstInput = linesContainer.querySelector(".amount-input");
      if (firstInput) firstInput.focus();
      return;
    }
    confirmModal.hidden = false;
    confirmCancelBtn.focus();
  }

  function closeClearConfirm() {
    confirmModal.hidden = true;
  }

  function performClearAll() {
    closeClearConfirm();

    undoSnapshot = {
      lines: state.lines.map((l) => ({ ...l })),
      discountMode: state.discountMode,
      discountValue: state.discountValue,
    };

    state = defaultState();
    setDiscountOpen(false);
    updateDiscountControls();
    renderLines();
    saveState();

    const firstInput = linesContainer.querySelector(".amount-input");
    if (firstInput) firstInput.focus();

    showToast("Cleared all", () => {
      if (!undoSnapshot) return;
      state = {
        lines: undoSnapshot.lines.map((l) => createLine(l.op, l.amount, l.value)),
        discountMode: undoSnapshot.discountMode,
        discountValue: undoSnapshot.discountValue,
      };
      undoSnapshot = null;
      updateDiscountControls();
      renderLines();
      saveState();
    });
  }

  function openBillPreview() {
    closeAllSwipes();
    if (document.activeElement && typeof document.activeElement.blur === "function") {
      document.activeElement.blur();
    }

    const summary = calcSummary(
      state.lines,
      state.discountMode,
      state.discountValue
    );

    const now = new Date();
    billDateEl.textContent = now.toLocaleString(undefined, {
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });

    const prodLabel =
      summary.totalProducts === 1 ? "1 product" : `${summary.totalProducts} products`;
    billMetaEl.textContent = `${prodLabel} · ${formatNumber(summary.totalQty)} qty`;

    billBodyEl.innerHTML = "";
    const activeItems = [];
    state.lines.forEach((line) => {
      const res = calcLine(line);
      if (res.hasAmount) {
        activeItems.push(res);
      }
    });

    if (activeItems.length === 0) {
      const empty = document.createElement("p");
      empty.className = "bill-empty";
      empty.textContent = "No items entered yet.";
      billBodyEl.appendChild(empty);
    } else {
      const list = document.createElement("div");
      list.className = "bill-items";
      activeItems.forEach((res, idx) => {
        const row = document.createElement("div");
        row.className = "bill-line";

        const desc = document.createElement("span");
        desc.className = "bill-line-desc";
        desc.textContent = `${idx + 1}. ${res.formula}`;

        const amt = document.createElement("span");
        amt.className = "bill-line-amt";
        amt.textContent = formatNumber(res.total);

        row.appendChild(desc);
        row.appendChild(amt);
        list.appendChild(row);
      });
      billBodyEl.appendChild(list);
    }

    const totals = document.createElement("div");
    totals.className = "bill-totals";

    const subRow = document.createElement("div");
    subRow.className = "bill-total-row";
    subRow.innerHTML = `<span>Subtotal</span><span></span>`;
    subRow.lastElementChild.textContent = formatNumber(summary.subtotal);
    totals.appendChild(subRow);

    if (summary.hasDiscount) {
      const discRow = document.createElement("div");
      discRow.className = "bill-total-row is-discount";
      const discLabel = document.createElement("span");
      discLabel.textContent = `Discount (${formatNumber(summary.discountPercent, 2)}% off)`;
      const discAmt = document.createElement("span");
      discAmt.textContent = `−${formatNumber(summary.discountAmount)}`;
      discRow.appendChild(discLabel);
      discRow.appendChild(discAmt);
      totals.appendChild(discRow);
    }

    const grandRow = document.createElement("div");
    grandRow.className = "bill-grand-total";
    const grandLabel = document.createElement("span");
    grandLabel.textContent = "Total";
    const grandAmt = document.createElement("span");
    grandAmt.className = "bill-grand-amount";
    if (summary.finalTotal < 0) grandAmt.classList.add("is-negative");
    grandAmt.textContent = formatNumber(summary.finalTotal);
    grandRow.appendChild(grandLabel);
    grandRow.appendChild(grandAmt);
    totals.appendChild(grandRow);

    billBodyEl.appendChild(totals);
    previewModal.hidden = false;
    previewCloseBtn.focus();
  }

  function closeBillPreview() {
    previewModal.hidden = true;
  }

  function toggleTheme() {
    const current =
      document.documentElement.getAttribute("data-theme") === "dark"
        ? "dark"
        : "light";
    const next = current === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch (e) {}
  }

  // Event wiring
  addLineBtn.addEventListener("click", () => addNewLine(true));
  previewBtn.addEventListener("click", openBillPreview);
  previewCloseBtn.addEventListener("click", closeBillPreview);
  previewCopyBtn.addEventListener("click", copySummary);
  previewModal.addEventListener("click", (e) => {
    if (e.target === previewModal) {
      closeBillPreview();
    }
  });
  themeBtn.addEventListener("click", toggleTheme);
  shareBtn.addEventListener("click", copySummary);
  clearBtn.addEventListener("click", openClearConfirm);
  confirmCancelBtn.addEventListener("click", closeClearConfirm);
  confirmClearBtn.addEventListener("click", performClearAll);
  confirmModal.addEventListener("click", (e) => {
    if (e.target === confirmModal) {
      closeClearConfirm();
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (!previewModal.hidden) closeBillPreview();
      if (!confirmModal.hidden) closeClearConfirm();
    }
  });
  document.addEventListener("pointerdown", (e) => {
    const openCard = linesContainer.querySelector(".line-card.is-swiped-open");
    if (openCard && !openCard.contains(e.target)) {
      closeAllSwipes();
    }
  });

  discountToggleBtn.addEventListener("click", () => {
    setDiscountOpen(!isDiscountOpen, !isDiscountOpen);
    updateSummary();
  });

  discountModeBtn.addEventListener("click", () => {
    state.discountMode = nextDiscountMode(state.discountMode);
    updateDiscountControls();
    updateSummary();
    saveState();
  });

  discountInput.addEventListener("input", () => {
    const res = processDecimalInput(discountInput.value, false);
    if (discountInput.value !== res.value) {
      discountInput.value = res.value;
    }
    state.discountValue = res.value;
    updateSummary();
    saveState();

    if (res.jump) {
      discountInput.blur();
    }
  });

  discountInput.addEventListener("blur", () => {
    const res = processDecimalInput(discountInput.value, true);
    if (discountInput.value !== res.value) {
      discountInput.value = res.value;
      state.discountValue = res.value;
      updateSummary();
      saveState();
    }
  });

  discountInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      discountInput.blur();
    }
  });

  // Mobile keyboard / visual viewport handling
  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", syncVisualViewport);
    window.visualViewport.addEventListener("scroll", syncVisualViewport);
  }
  window.addEventListener("resize", syncVisualViewport);
  document.addEventListener("focusin", () => {
    setTimeout(syncVisualViewport, 120);
    setTimeout(syncVisualViewport, 320);
  });
  document.addEventListener("focusout", () => {
    setTimeout(syncVisualViewport, 120);
  });

  // Initialize UI
  syncVisualViewport();
  setDiscountOpen(false);
  updateDiscountControls();
  renderLines();

  // Register Service Worker for offline PWA support
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker
        .register("./sw.js", { updateViaCache: "none" })
        .then((reg) => reg.update().catch(() => {}))
        .catch(() => {});
    });
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
