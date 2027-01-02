(() => {
  const RATE = 0.0685;
  const LEGACY_STARS_KEY = "kc_house_shortlist_stars_v1";
  const WORKSPACE_KEY = "kc_house_shortlist_workspace_v2";

  const SAFE_BET_MLS = new Set([
    "2646724", // 5348 W 102nd St
    "2653488", // 8212 W 153rd St
    "2651870", // 13978 W 148th St
    "2651590", // 14233 W 121st St
    "2653686", // 11104 W 109th Ter
    "2651771", // 17276 S Schweiger Dr
    "2655461", // 7938 Norwood St
  ]);

  let allHouses = [];
  let docsCatalog = { pdfs: [], reports: [], guides: [] };

  const workspace = loadWorkspace();

  let state = {
    tab: window.location.hash === "#docs" ? "docs" : "shortlist",
    search: "",
    filter: "active",
    sort: workspace.customOrder.length > 0 ? "my_rank" : "score_desc",
    downPct: 0.05,
    basis: "ask",
    view: "cards",
    tilePhotoIdx: {},
    modalMls: null,
    modalPhotoIdx: 0,
  };

  let pres = {
    open: false,
    deckMode: "current",
    deckMls: [],
    houseIdx: 0,
    photoIdx: 0,
    autoplay: false,
    autoplayTimer: null,
    fitCover: false,
  };

  let dragSourceMls = null;
  let toastTimer = null;
  let lastUndoAction = null;

  /* ---------- Persistence & Migration ---------- */

  function loadWorkspace() {
    const base = { statuses: {}, notes: {}, customOrder: [], compare: [] };
    try {
      const raw = localStorage.getItem(WORKSPACE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        return {
          statuses: parsed && typeof parsed.statuses === "object" && parsed.statuses ? parsed.statuses : {},
          notes: parsed && typeof parsed.notes === "object" && parsed.notes ? parsed.notes : {},
          customOrder: Array.isArray(parsed && parsed.customOrder) ? parsed.customOrder : [],
          compare: Array.isArray(parsed && parsed.compare) ? parsed.compare : [],
        };
      }
      // Migrate legacy starred homes to favorites
      const legacyRaw = localStorage.getItem(LEGACY_STARS_KEY);
      if (legacyRaw) {
        const legacy = JSON.parse(legacyRaw);
        if (Array.isArray(legacy)) {
          legacy.forEach((mls) => {
            base.statuses[mls] = "favorite";
          });
        }
      }
    } catch {
      // Ignore parse/storage errors
    }
    return base;
  }

  function saveWorkspace(label = "Saved") {
    try {
      localStorage.setItem(WORKSPACE_KEY, JSON.stringify(workspace));
      const pill = document.getElementById("autosave-indicator");
      if (pill) {
        pill.textContent = `${label} \u2713`;
        pill.classList.add("just-saved");
        clearTimeout(pill._t);
        pill._t = setTimeout(() => {
          pill.textContent = "Saved locally";
          pill.classList.remove("just-saved");
        }, 1800);
      }
    } catch {
      // Ignore quota errors
    }
  }

  function showToast(message, undoFn = null) {
    const banner = document.getElementById("toast-banner");
    const msgEl = document.getElementById("toast-message");
    const undoBtn = document.getElementById("toast-undo-btn");
    if (!banner || !msgEl) return;

    msgEl.textContent = message;
    lastUndoAction = undoFn;
    if (undoFn) {
      undoBtn.classList.remove("hidden");
    } else {
      undoBtn.classList.add("hidden");
    }

    banner.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      banner.classList.add("hidden");
      lastUndoAction = null;
    }, 5200);
  }

  /* ---------- Helpers & Financial Math ---------- */

  function docHref(rel) {
    if (!rel) return "#";
    const base = window.DOCS_BASE_URL || "";
    return base ? `${base}${rel}` : rel;
  }

  function pmiRateForDown(downPct) {
    if (downPct >= 0.2) return 0;
    if (downPct >= 0.1) return 0.0038;
    return 0.0055;
  }

  function calcPayment(price, annualTax, monthlyHoa, downPct) {
    const loan = price * (1 - downPct);
    const r = RATE / 12;
    const n = 360;
    const pi = (loan * (r * Math.pow(1 + r, n))) / (Math.pow(1 + r, n) - 1);
    const pmi = (loan * pmiRateForDown(downPct)) / 12;
    const tax = annualTax / 12;
    const ins = Math.max(1800, Math.min(3200, price * 0.0048)) / 12;
    const total = pi + pmi + tax + ins + monthlyHoa;
    return {
      total: Math.round(total),
      pi: Math.round(pi),
      pmi: Math.round(pmi),
      tax: Math.round(tax),
      ins: Math.round(ins),
      hoa: Math.round(monthlyHoa),
      downCash: Math.round(price * downPct),
    };
  }

  function fmtMoney(val) {
    return "$" + Math.round(val).toLocaleString("en-US");
  }

  function parseLotAcres(lotStr) {
    const m = String(lotStr || "").match(/[\d.]+/);
    return m ? parseFloat(m[0]) : 0;
  }

  function targetMid(h) {
    return Math.round((h.target_low + h.target_high) / 2);
  }

  function getActivePrice(h) {
    return state.basis === "target" ? targetMid(h) : h.ask;
  }

  function getActivePayment(h) {
    return calcPayment(getActivePrice(h), h.annual_tax, h.monthly_hoa, state.downPct);
  }

  function getAltPayment(h) {
    const altPrice = state.basis === "target" ? h.ask : targetMid(h);
    return calcPayment(altPrice, h.annual_tax, h.monthly_hoa, state.downPct);
  }

  function fenceStatus(h) {
    const f = (h.fenced || "").toLowerCase();
    if (f.startsWith("yes")) return "yes";
    if (f.startsWith("partial")) return "verify";
    if (f.startsWith("no")) return "no";
    return "verify";
  }

  function hasPool(h) {
    const blob = [h.fenced, ...h.pros, ...h.cons].join(" ").toLowerCase();
    return (
      blob.includes("community pool") ||
      blob.includes("neighborhood pool") ||
      blob.includes("gunite pool") ||
      blob.includes("2 pools")
    );
  }

  function isBlueValley(h) {
    return (h.area || "").toLowerCase().includes("blue valley");
  }

  function scoreClass(score) {
    if (score >= 87) return "score-elite";
    if (score >= 78) return "score-strong";
    return "score-caution";
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function getPhotos(h) {
    if (Array.isArray(h.photos) && h.photos.length > 0) return h.photos;
    if (h.fallback_photo) return [h.fallback_photo];
    return [];
  }

  function getFallbackPhoto(h) {
    return h.fallback_photo || (h.photos && h.photos[0]) || "";
  }

  function imgErrorAttr(h) {
    const fb = escapeHtml(getFallbackPhoto(h));
    if (!fb) return "";
    return `onerror="if(!this.dataset.fb){this.dataset.fb='1';this.src='${fb}';}"`;
  }

  /* ---------- Status, Notes & Custom Ranking ---------- */

  function getStatus(mls) {
    return workspace.statuses[mls] || "";
  }

  function setStatus(mls, status, options = {}) {
    const prev = getStatus(mls);
    const next = prev === status ? "" : status;
    if (next) {
      workspace.statuses[mls] = next;
    } else {
      delete workspace.statuses[mls];
    }
    saveWorkspace(next ? `Marked ${next}` : "Status cleared");

    if (next === "eliminated" && !options.silent) {
      const h = allHouses.find((x) => x.mls === mls);
      const label = h ? h.address.split(",")[0] : mls;
      showToast(`Eliminated ${label}`, () => {
        if (prev) workspace.statuses[mls] = prev;
        else delete workspace.statuses[mls];
        saveWorkspace("Restored");
        render();
        if (pres.open) renderPresentationSlide();
        if (state.modalMls === mls) openHouseModal(mls, state.modalPhotoIdx);
      });
    }

    render();
    if (pres.open) renderPresentationSlide();
    if (state.modalMls === mls && !options.skipModal) {
      openHouseModal(mls, state.modalPhotoIdx);
    }
  }

  function getNote(mls) {
    return workspace.notes[mls] || "";
  }

  function setNote(mls, text) {
    const cleaned = String(text ?? "");
    if (cleaned.trim()) {
      workspace.notes[mls] = cleaned;
    } else {
      delete workspace.notes[mls];
    }
    saveWorkspace("Note saved");
    updateFilterCounts();
  }

  function ensureCustomOrder() {
    if (workspace.customOrder.length === 0) {
      workspace.customOrder = [...allHouses]
        .sort((a, b) => a.rank - b.rank)
        .map((h) => h.mls);
    } else {
      // Ensure every house exists in customOrder
      const existing = new Set(workspace.customOrder);
      allHouses
        .slice()
        .sort((a, b) => a.rank - b.rank)
        .forEach((h) => {
          if (!existing.has(h.mls)) workspace.customOrder.push(h.mls);
        });
    }
  }

  function getMyRank(h) {
    if (workspace.customOrder.length === 0) return h.rank;
    const idx = workspace.customOrder.indexOf(h.mls);
    return idx >= 0 ? idx + 1 : h.rank;
  }

  function activateCustomSort() {
    if (state.sort !== "my_rank") {
      state.sort = "my_rank";
      const sortSel = document.getElementById("sort-select");
      if (sortSel) sortSel.value = "my_rank";
    }
  }

  function moveHouseRank(mls, delta) {
    ensureCustomOrder();
    // Move relative to current visible list if possible so it feels natural
    const visible = filterAndSort().map((h) => h.mls);
    const visIdx = visible.indexOf(mls);
    const targetVisIdx = visIdx + delta;

    if (state.sort === "my_rank" && visIdx >= 0 && targetVisIdx >= 0 && targetVisIdx < visible.length) {
      const targetMls = visible[targetVisIdx];
      const fromIdx = workspace.customOrder.indexOf(mls);
      const toIdx = workspace.customOrder.indexOf(targetMls);
      if (fromIdx >= 0 && toIdx >= 0) {
        workspace.customOrder.splice(fromIdx, 1);
        workspace.customOrder.splice(toIdx, 0, mls);
      }
    } else {
      const idx = workspace.customOrder.indexOf(mls);
      if (idx < 0) return;
      const nextIdx = Math.max(0, Math.min(workspace.customOrder.length - 1, idx + delta));
      if (nextIdx === idx) return;
      workspace.customOrder.splice(idx, 1);
      workspace.customOrder.splice(nextIdx, 0, mls);
    }

    activateCustomSort();
    saveWorkspace("Rank updated");
    render();
    if (pres.open) renderPresentationSlide();
    if (state.modalMls === mls) openHouseModal(mls, state.modalPhotoIdx);
  }

  function setHouseExactRank(mls, targetRank) {
    ensureCustomOrder();
    const n = parseInt(targetRank, 10);
    if (!Number.isFinite(n)) return;
    const clamped = Math.max(1, Math.min(workspace.customOrder.length, n));
    const idx = workspace.customOrder.indexOf(mls);
    if (idx < 0) return;
    workspace.customOrder.splice(idx, 1);
    workspace.customOrder.splice(clamped - 1, 0, mls);
    activateCustomSort();
    saveWorkspace(`Moved to #${clamped}`);
    render();
    if (pres.open) renderPresentationSlide();
    if (state.modalMls === mls) openHouseModal(mls, state.modalPhotoIdx);
  }

  function reorderByDrop(sourceMls, targetMls) {
    if (!sourceMls || !targetMls || sourceMls === targetMls) return;
    ensureCustomOrder();
    const fromIdx = workspace.customOrder.indexOf(sourceMls);
    const toIdx = workspace.customOrder.indexOf(targetMls);
    if (fromIdx < 0 || toIdx < 0) return;
    workspace.customOrder.splice(fromIdx, 1);
    workspace.customOrder.splice(toIdx, 0, sourceMls);
    activateCustomSort();
    saveWorkspace("Reordered");
    render();
  }

  function promptJumpRank(mls) {
    const h = allHouses.find((x) => x.mls === mls);
    if (!h) return;
    const cur = getMyRank(h);
    const input = window.prompt(
      `Move "${h.nickname}" (${h.address.split(",")[0]}) to which rank? (1–${allHouses.length})`,
      String(cur)
    );
    if (input === null) return;
    const num = parseInt(input.trim(), 10);
    if (Number.isFinite(num) && num >= 1 && num <= allHouses.length) {
      setHouseExactRank(mls, num);
    }
  }

  function toggleCompare(mls) {
    const idx = workspace.compare.indexOf(mls);
    if (idx >= 0) {
      workspace.compare.splice(idx, 1);
    } else {
      if (workspace.compare.length >= 4) {
        showToast("Compare supports up to 4 homes at once. Remove one first.");
        return;
      }
      workspace.compare.push(mls);
    }
    saveWorkspace("Compare updated");
    render();
  }

  /* ---------- Filtering & Sorting ---------- */

  function matchesFilter(h, filterName) {
    const st = getStatus(h.mls);
    if (filterName === "active") return st !== "eliminated";
    if (filterName === "all") return true;
    if (filterName === "favorite") return st === "favorite";
    if (filterName === "maybe") return st === "maybe";
    if (filterName === "eliminated") return st === "eliminated";
    if (filterName === "notes") return getNote(h.mls).trim().length > 0;
    if (filterName === "pdf") return Boolean(h.details && h.details.pdf_file);
    if (filterName === "safe") return SAFE_BET_MLS.has(h.mls) && st !== "eliminated";
    if (filterName === "fenced") return fenceStatus(h) === "yes" && st !== "eliminated";
    if (filterName === "bv") return isBlueValley(h) && st !== "eliminated";
    if (filterName === "under3600") return getActivePayment(h).total <= 3600 && st !== "eliminated";
    if (filterName === "commute10") return h.drive_min <= 10 && st !== "eliminated";
    if (filterName === "pool") return hasPool(h) && st !== "eliminated";
    if (filterName === "nohoa") return h.monthly_hoa === 0 && st !== "eliminated";
    return true;
  }

  function sortList(list) {
    return list.slice().sort((a, b) => {
      switch (state.sort) {
        case "my_rank":
          return getMyRank(a) - getMyRank(b);
        case "pmt_asc":
          return getActivePayment(a).total - getActivePayment(b).total;
        case "ask_asc":
          return a.ask - b.ask;
        case "psf_asc":
          return a.psf - b.psf;
        case "drive_asc":
          return a.drive_min - b.drive_min || b.value_score - a.value_score;
        case "sqft_desc":
          return b.sqft - a.sqft;
        case "lot_desc":
          return parseLotAcres(b.lot) - parseLotAcres(a.lot);
        case "score_desc":
        default:
          return b.value_score - a.value_score || a.ask - b.ask;
      }
    });
  }

  function filterAndSort() {
    const q = state.search.trim().toLowerCase();

    const list = allHouses.filter((h) => {
      if (!matchesFilter(h, state.filter)) return false;

      if (q) {
        const d = h.details || {};
        const hay = [
          h.nickname,
          h.address,
          h.area,
          h.mls,
          h.fenced,
          h.category,
          getStatus(h.mls),
          getNote(h.mls),
          d.forensic_grade || "",
          d.executive_verdict || "",
          ...(h.pros || []),
          ...(h.cons || []),
          ...(d.forensic_catches || []),
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return sortList(list);
  }

  /* ---------- Badge & Icon Renderers ---------- */

  function renderFenceBadge(h) {
    const status = fenceStatus(h);
    if (status === "yes") return `<span class="badge badge-fence-yes">Fenced Yard &check;</span>`;
    if ((h.fenced || "").toLowerCase().startsWith("partial")) {
      return `<span class="badge badge-fence-verify">Partial Fence</span>`;
    }
    if (status === "no") return `<span class="badge badge-fence-no">Not Fenced</span>`;
    return `<span class="badge badge-fence-verify">Verify Fence</span>`;
  }

  function renderPoolBadge(h) {
    const prosJoined = h.pros.join(" ").toLowerCase();
    if (prosJoined.includes("gunite pool")) return `<span class="badge badge-pool">Private Pool</span>`;
    if (prosJoined.includes("pool") || prosJoined.includes("2 pools")) {
      return `<span class="badge badge-pool">HOA Pool</span>`;
    }
    return "";
  }

  function extLinkSvg() {
    return `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>`;
  }

  function playSvg(size = 11) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"/></svg>`;
  }

  function statusRibbonHtml(st) {
    if (st === "favorite") return `<span class="tile-status-ribbon ribbon-favorite">&hearts; Favorite</span>`;
    if (st === "maybe") return `<span class="tile-status-ribbon ribbon-maybe">&#9873; Maybe / Tour</span>`;
    if (st === "eliminated") return `<span class="tile-status-ribbon ribbon-eliminated">&times; Eliminated</span>`;
    return "";
  }

  function statusLabelText(st) {
    if (st === "favorite") return "Favorite";
    if (st === "maybe") return "Maybe / Tour";
    if (st === "eliminated") return "Eliminated";
    return "Unreviewed";
  }

  /* ---------- Gallery Tile Card Renderer ---------- */

  function renderTileThumbStrip(h, photos, activeIdx) {
    if (photos.length <= 1) return "";
    const maxThumbs = Math.min(5, photos.length);
    // Keep active thumb visible in the 5-slot window
    let start = 0;
    if (activeIdx >= maxThumbs) {
      start = Math.min(activeIdx - maxThumbs + 1, photos.length - maxThumbs);
    }
    const remainingAfter = photos.length - (start + maxThumbs);
    const items = [];
    for (let i = 0; i < maxThumbs; i++) {
      const photoIdx = start + i;
      const isLastSlot = i === maxThumbs - 1 && remainingAfter > 0;
      items.push(`
        <button type="button" class="tile-thumb-btn ${photoIdx === activeIdx ? "active" : ""}" data-tile-thumb="${escapeHtml(h.mls)}" data-photo-idx="${photoIdx}" aria-label="View photo ${photoIdx + 1} of ${escapeHtml(h.address)}">
          <img src="${escapeHtml(photos[photoIdx])}" alt="" loading="lazy" ${imgErrorAttr(h)} />
          ${isLastSlot ? `<span class="tile-thumb-more">+${remainingAfter}</span>` : ""}
        </button>
      `);
    }
    return `<div class="tile-thumb-strip">${items.join("")}</div>`;
  }

  function renderCards(list) {
    const downLabel = Math.round(state.downPct * 100) + "% Down";
    const altLabel = state.basis === "target" ? "Ask" : "Target";
    const isCustom = workspace.customOrder.length > 0;

    const cards = list
      .map((h) => {
        const pmt = getActivePayment(h);
        const alt = getAltPayment(h);
        const st = getStatus(h.mls);
        const note = getNote(h.mls);
        const myRank = getMyRank(h);
        const compared = workspace.compare.includes(h.mls);
        const hoaTxt = h.monthly_hoa > 0 ? `${fmtMoney(h.monthly_hoa)}/mo HOA` : "$0 HOA";
        const d = h.details || {};
        const hasPdf = Boolean(d.pdf_file);
        const photos = getPhotos(h);
        const curIdx = Math.min(state.tilePhotoIdx[h.mls] || 0, Math.max(0, photos.length - 1));
        const curPhoto = photos[curIdx] || "";

        return `
          <article class="house-card ${st ? `status-${st}` : ""}" data-card-mls="${escapeHtml(h.mls)}" draggable="true">
            <div class="tile-gallery">
              <div class="tile-hero-wrap" data-open-house="${escapeHtml(h.mls)}">
                <img class="tile-hero-img" src="${escapeHtml(curPhoto)}" alt="${escapeHtml(h.address)} photo ${curIdx + 1}" loading="lazy" ${imgErrorAttr(h)} />
                <div class="tile-hero-scrim"></div>

                <div class="tile-overlay-top">
                  <div class="tile-overlay-badges">
                    <button type="button" class="tile-rank-pill num ${isCustom ? "custom-rank" : ""}" data-jump-rank="${escapeHtml(h.mls)}" title="Click to jump to a specific rank">
                      ${isCustom ? `My #${myRank}` : `#${h.rank}`}
                    </button>
                    <span class="tile-score-pill num ${scoreClass(h.value_score)}" title="Value + 5-Yr Resale Score">${h.value_score.toFixed(1)}</span>
                    ${hasPdf ? `<span class="badge badge-pdf">${d.pdf_pages}p PDF</span>` : ""}
                  </div>
                  <div class="tile-photo-right">
                    <span class="tile-photo-count num" data-photo-counter="${escapeHtml(h.mls)}">${curIdx + 1} / ${photos.length}</span>
                    <button type="button" class="tile-tour-icon-btn" data-present-house="${escapeHtml(h.mls)}" title="Open this house in Presentation Mode" aria-label="Present ${escapeHtml(h.address)}">
                      ${playSvg(10)}
                    </button>
                  </div>
                </div>

                ${
                  photos.length > 1
                    ? `<button type="button" class="tile-carousel-btn tile-carousel-prev" data-tile-prev="${escapeHtml(h.mls)}" aria-label="Previous photo">&lsaquo;</button>
                       <button type="button" class="tile-carousel-btn tile-carousel-next" data-tile-next="${escapeHtml(h.mls)}" aria-label="Next photo">&rsaquo;</button>`
                    : ""
                }

                ${statusRibbonHtml(st)}
              </div>

              ${renderTileThumbStrip(h, photos, curIdx)}
            </div>

            <div class="tile-curation-bar">
              <div class="triage-group" role="group" aria-label="House status">
                <button type="button" class="triage-btn triage-fav ${st === "favorite" ? "active" : ""}" data-set-status="${escapeHtml(h.mls)}" data-status="favorite" title="Mark as Favorite">&hearts; Fav</button>
                <button type="button" class="triage-btn triage-maybe ${st === "maybe" ? "active" : ""}" data-set-status="${escapeHtml(h.mls)}" data-status="maybe" title="Mark as Maybe / Tour">&#9873; Maybe</button>
                <button type="button" class="triage-btn triage-elim ${st === "eliminated" ? "active" : ""}" data-set-status="${escapeHtml(h.mls)}" data-status="eliminated" title="Eliminate from active list">&times; Pass</button>
              </div>
              <div class="rerank-group">
                <button type="button" class="compare-check-btn ${compared ? "active" : ""}" data-compare="${escapeHtml(h.mls)}" title="Add to side-by-side compare">${compared ? "&check; Cmp" : "+ Cmp"}</button>
                <button type="button" class="rank-step-btn" data-move-rank="${escapeHtml(h.mls)}" data-delta="-1" title="Move rank up" aria-label="Move rank up">&#9650;</button>
                <button type="button" class="rank-input-chip num" data-jump-rank="${escapeHtml(h.mls)}" title="Click to set exact rank">#${myRank}</button>
                <button type="button" class="rank-step-btn" data-move-rank="${escapeHtml(h.mls)}" data-delta="1" title="Move rank down" aria-label="Move rank down">&#9660;</button>
                <span class="drag-handle" title="Drag card to re-rank" aria-hidden="true">&#8942;&#8942;</span>
              </div>
            </div>

            <div class="card-top">
              <button type="button" class="nickname-btn" data-open-house="${escapeHtml(h.mls)}">
                <span class="nickname">${escapeHtml(h.nickname)}</span>
              </button>
              <a class="address-link" href="${escapeHtml(h.url)}" target="_blank" rel="noopener noreferrer">
                ${escapeHtml(h.address)} ${extLinkSvg()}
              </a>
              <div class="prop-submeta">${escapeHtml(h.area)} &bull; <strong>${h.drive_min} min</strong> &bull; Built ${h.year}</div>
              <div class="tag-row">
                ${renderFenceBadge(h)}
                ${renderPoolBadge(h)}
                <span class="badge badge-neutral">${hoaTxt}</span>
                ${h.status !== "Active" ? `<span class="badge badge-fence-verify">${escapeHtml(h.status)}</span>` : ""}
              </div>
            </div>

            <div class="card-metrics num">
              <div class="card-metric">
                <span class="card-metric-label">Ask / Target</span>
                <span class="card-metric-val">${fmtMoney(h.ask)}</span>
                <span class="card-metric-sub">Tgt $${Math.round(h.target_low / 1000)}K–$${Math.round(h.target_high / 1000)}K</span>
              </div>
              <div class="card-metric">
                <span class="card-metric-label">Est. ${downLabel}</span>
                <span class="card-metric-val">${fmtMoney(pmt.total)}/mo</span>
                <span class="card-metric-sub">${altLabel}: ${fmtMoney(alt.total)}/mo</span>
              </div>
              <div class="card-metric">
                <span class="card-metric-label">Space &amp; Lot</span>
                <span class="card-metric-val">${h.sqft.toLocaleString()} sf</span>
                <span class="card-metric-sub">${h.beds}bd / ${escapeHtml(h.baths)} &bull; ${escapeHtml(h.lot)}</span>
              </div>
            </div>

            <div class="tile-note-panel ${note.trim() ? "" : "empty-note"}">
              ${
                note.trim()
                  ? `<div class="tile-note-header"><span class="tile-note-label">Our Notes</span></div>`
                  : ""
              }
              <textarea
                class="tile-note-input"
                rows="${note.trim() ? Math.min(4, Math.max(2, Math.ceil(note.length / 46))) : 1}"
                data-note-input="${escapeHtml(h.mls)}"
                placeholder="+ Add your own note (pros, layout, yard, tour impressions)..."
                aria-label="Personal notes for ${escapeHtml(h.address)}"
              >${escapeHtml(note)}</textarea>
            </div>

            <div class="card-body">
              <div>
                <h3 class="pc-section-title pros-title">Pros</h3>
                <ul class="bullet-list pros">
                  ${h.pros.slice(0, 4).map((p) => `<li>${escapeHtml(p)}</li>`).join("")}
                </ul>
              </div>
              <div>
                <h3 class="pc-section-title cons-title">Cons &amp; Watchouts</h3>
                <ul class="bullet-list cons">
                  ${h.cons.slice(0, 3).map((c) => `<li>${escapeHtml(c)}</li>`).join("")}
                </ul>
              </div>
            </div>

            <div class="card-footer">
              <div class="card-footer-btns">
                <button type="button" class="btn-primary" data-open-house="${escapeHtml(h.mls)}">Deep Dive &amp; Photos</button>
                <button type="button" class="btn-outline" data-present-house="${escapeHtml(h.mls)}">${playSvg(10)} Tour Slide</button>
              </div>
              <div class="card-footer-btns">
                ${
                  hasPdf
                    ? `<a class="btn-outline" href="${escapeHtml(docHref(d.pdf_file))}" target="_blank" rel="noopener noreferrer" download>PDF</a>`
                    : ""
                }
                <a class="btn-outline" href="${escapeHtml(h.url)}" target="_blank" rel="noopener noreferrer">Listing &rarr;</a>
              </div>
            </div>
          </article>
        `;
      })
      .join("");

    return `<div class="cards-grid">${cards}</div>`;
  }

  /* ---------- Table View Renderer ---------- */

  function renderTable(list) {
    const downLabel = Math.round(state.downPct * 100) + "% Down";
    const basisLabel = state.basis === "target" ? "Target Mid" : "Ask";
    const altLabel = state.basis === "target" ? "Ask" : "Target";

    const rows = list
      .map((h) => {
        const pmt = getActivePayment(h);
        const alt = getAltPayment(h);
        const st = getStatus(h.mls);
        const note = getNote(h.mls);
        const myRank = getMyRank(h);
        const compared = workspace.compare.includes(h.mls);
        const hoaTxt = h.monthly_hoa > 0 ? `${fmtMoney(h.monthly_hoa)}/mo HOA` : "$0 HOA";
        const d = h.details || {};
        const hasPdf = Boolean(d.pdf_file);
        const photos = getPhotos(h);
        const thumb = photos[0] || "";

        return `
          <tr class="${st ? `status-${st}` : ""}" data-card-mls="${escapeHtml(h.mls)}" draggable="true">
            <td class="col-rank">
              <div class="rank-stack">
                <div class="rerank-group">
                  <button type="button" class="rank-step-btn" data-move-rank="${escapeHtml(h.mls)}" data-delta="-1" title="Move up">&#9650;</button>
                  <button type="button" class="rank-input-chip num" data-jump-rank="${escapeHtml(h.mls)}" title="Jump to rank">#${myRank}</button>
                  <button type="button" class="rank-step-btn" data-move-rank="${escapeHtml(h.mls)}" data-delta="1" title="Move down">&#9660;</button>
                </div>
                <span class="score-badge num ${scoreClass(h.value_score)}" title="Value Score">${h.value_score.toFixed(1)}</span>
                <div class="triage-group">
                  <button type="button" class="triage-btn triage-fav ${st === "favorite" ? "active" : ""}" data-set-status="${escapeHtml(h.mls)}" data-status="favorite" title="Favorite">&hearts;</button>
                  <button type="button" class="triage-btn triage-maybe ${st === "maybe" ? "active" : ""}" data-set-status="${escapeHtml(h.mls)}" data-status="maybe" title="Maybe">&#9873;</button>
                  <button type="button" class="triage-btn triage-elim ${st === "eliminated" ? "active" : ""}" data-set-status="${escapeHtml(h.mls)}" data-status="eliminated" title="Eliminate">&times;</button>
                </div>
              </div>
            </td>
            <td class="col-thumb">
              <div class="table-thumb-wrap" data-open-house="${escapeHtml(h.mls)}" title="Click for full photo gallery & facts">
                <img src="${escapeHtml(thumb)}" alt="${escapeHtml(h.address)}" loading="lazy" ${imgErrorAttr(h)} />
                <span class="table-thumb-count num">${photos.length} pics</span>
              </div>
            </td>
            <td class="col-property">
              <button type="button" class="nickname-btn" data-open-house="${escapeHtml(h.mls)}">
                <span class="nickname">${escapeHtml(h.nickname)}</span>
              </button>
              <a class="address-link" href="${escapeHtml(h.url)}" target="_blank" rel="noopener noreferrer">
                ${escapeHtml(h.address)} ${extLinkSvg()}
              </a>
              <div class="prop-submeta">
                ${escapeHtml(h.area)} &bull; <strong>${h.drive_min} min</strong> &bull; MLS #${escapeHtml(h.mls)}
              </div>
              <div class="tag-row">
                ${hasPdf ? `<span class="badge badge-pdf">${d.pdf_pages}p PDF</span>` : ""}
                ${renderFenceBadge(h)}
                ${renderPoolBadge(h)}
                <span class="badge badge-neutral">${hoaTxt}</span>
              </div>
              ${note.trim() ? `<div class="table-note-preview"><strong>Note:</strong> ${escapeHtml(note)}</div>` : ""}
              <div class="row-actions">
                <button type="button" class="mini-btn" data-open-house="${escapeHtml(h.mls)}">Deep Dive &amp; Notes</button>
                <button type="button" class="mini-btn" data-present-house="${escapeHtml(h.mls)}">${playSvg(9)} Tour</button>
                <button type="button" class="compare-check-btn ${compared ? "active" : ""}" data-compare="${escapeHtml(h.mls)}">${compared ? "&check; Cmp" : "+ Cmp"}</button>
                ${
                  hasPdf
                    ? `<a class="mini-btn mini-btn-pdf" href="${escapeHtml(docHref(d.pdf_file))}" target="_blank" rel="noopener noreferrer" download>PDF</a>`
                    : ""
                }
              </div>
            </td>
            <td class="col-specs num">
              <div class="spec-main">${h.sqft.toLocaleString()} sf &bull; ${escapeHtml(h.lot)}</div>
              <div class="spec-sub">${escapeHtml(h.sqft_detail)}</div>
              <div class="spec-main" style="margin-top:6px;">${h.beds} bd / ${escapeHtml(h.baths)}</div>
              <div class="spec-sub">Built ${h.year}</div>
            </td>
            <td class="col-price num">
              <div class="price-ask">${fmtMoney(h.ask)}</div>
              <div class="price-psf">${fmtMoney(h.psf)}/sq ft</div>
              <span class="price-target">Tgt: $${Math.round(h.target_low / 1000)}K–$${Math.round(h.target_high / 1000)}K</span>
            </td>
            <td class="col-payment num">
              <div class="pay-main">${fmtMoney(pmt.total)}/mo</div>
              <div class="pay-alt">${altLabel}: ${fmtMoney(alt.total)}/mo</div>
              <div class="pay-breakdown">
                P&amp;I ${fmtMoney(pmt.pi)} &bull; ${pmt.pmi > 0 ? `PMI ${fmtMoney(pmt.pmi)}` : "No PMI"}<br/>
                Tax ${fmtMoney(pmt.tax)} &bull; Ins ${fmtMoney(pmt.ins)} &bull; HOA ${fmtMoney(pmt.hoa)}<br/>
                Cash (${downLabel}): ${fmtMoney(pmt.downCash)}
              </div>
            </td>
            <td class="col-pros">
              <ul class="bullet-list pros">
                ${h.pros.map((p) => `<li>${escapeHtml(p)}</li>`).join("")}
              </ul>
            </td>
            <td class="col-cons">
              <ul class="bullet-list cons">
                ${h.cons.map((c) => `<li>${escapeHtml(c)}</li>`).join("")}
              </ul>
            </td>
          </tr>
        `;
      })
      .join("");

    return `
      <div class="table-shell">
        <table class="master-table">
          <thead>
            <tr>
              <th class="col-rank">Rank / Status</th>
              <th class="col-thumb">Photos</th>
              <th>Property, Notes &amp; Actions</th>
              <th>Size, Lot &amp; Beds</th>
              <th>Ask &amp; Target</th>
              <th>Est. Pmt (${downLabel} &bull; ${basisLabel})</th>
              <th>Pros</th>
              <th>Cons &amp; Risks</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;
  }

  /* ---------- Fast In-Place Tile Carousel Update ---------- */

  function updateTilePhoto(mls, newIdx) {
    const h = allHouses.find((x) => x.mls === mls);
    if (!h) return;
    const photos = getPhotos(h);
    if (photos.length === 0) return;

    const wrapped = ((newIdx % photos.length) + photos.length) % photos.length;
    state.tilePhotoIdx[mls] = wrapped;

    const card = document.querySelector(`.house-card[data-card-mls="${CSS.escape(mls)}"]`);
    if (!card) return;

    const img = card.querySelector(".tile-hero-img");
    if (img) {
      img.removeAttribute("data-fb");
      img.src = photos[wrapped];
      img.alt = `${h.address} photo ${wrapped + 1}`;
    }

    const counter = card.querySelector(`[data-photo-counter="${CSS.escape(mls)}"]`);
    if (counter) counter.textContent = `${wrapped + 1} / ${photos.length}`;

    const oldStrip = card.querySelector(".tile-thumb-strip");
    if (oldStrip) {
      const wrapper = document.createElement("div");
      wrapper.innerHTML = renderTileThumbStrip(h, photos, wrapped);
      const newStrip = wrapper.firstElementChild;
      if (newStrip) {
        oldStrip.replaceWith(newStrip);
        bindTileThumbEvents(newStrip);
      }
    }
  }

  function bindTileThumbEvents(scope) {
    scope.querySelectorAll("[data-tile-thumb]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const mls = btn.getAttribute("data-tile-thumb");
        const idx = parseInt(btn.getAttribute("data-photo-idx"), 10);
        updateTilePhoto(mls, idx);
      });
    });
  }

  /* ---------- House Deep-Dive Modal ---------- */

  function renderForensicPublicRecords(h, fpr) {
    if (!fpr || typeof fpr !== "object") return "";
    const cids = fpr.county_ids || {};
    const ap = fpr.appraiser || {};
    const tx = fpr.tax_2026 || {};
    const gv = fpr.gis_visual || {};
    const pm = fpr.permits || {};
    const hn = fpr.hoa_neighborhood || {};
    const findings = Array.isArray(fpr.ranked_findings) ? fpr.ranked_findings.slice(0, 6) : [];
    const gated = Array.isArray(fpr.gated_items) ? fpr.gated_items : [];

    const fmtShort = (v, maxLen = 155) => {
      const s = String(v == null ? "" : v).replace(/\s+/g, " ").trim();
      if (!s) return "—";
      return s.length > maxLen ? s.slice(0, maxLen - 1).trimEnd() + "\u2026" : s;
    };
    const fmtOwners = (v) => {
      if (Array.isArray(v)) {
        return v
          .map((x) => (typeof x === "string" ? x : x && x.name ? x.name : ""))
          .filter(Boolean)
          .join(", ") || "See county portal";
      }
      if (v && typeof v === "object" && v.name) return String(v.name);
      return String(v || "See county portal");
    };
    const fmtSa = (v) => {
      if (Array.isArray(v)) {
        return v
          .map((x) => {
            if (typeof x === "string") return x;
            if (x && typeof x === "object" && x.name) {
              return x.tax_2026 != null ? `${x.name} $${Number(x.tax_2026).toFixed(2)}` : x.name;
            }
            return "";
          })
          .filter(Boolean)
          .join("; ");
      }
      return String(v || "");
    };
    const fmtSfla = (v) => (typeof v === "number" ? `${v.toLocaleString()} sf` : String(v || "See PRC"));
    const fmtSchools = (v) => {
      if (v && typeof v === "object") {
        return [v.elementary, v.middle, v.high].filter(Boolean).join(" / ");
      }
      return String(v || "");
    };
    const fmtMoneyDec = (v) =>
      typeof v === "number" && Number.isFinite(v)
        ? "$" + v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
        : "—";

    const idLabel = [cids.quick_ref, cids.parcel_id].filter(Boolean).join(" • ") || cids.county || "ID Pending";
    const appraisedStr = typeof ap.appraised_2026 === "number" ? fmtMoney(ap.appraised_2026) : "Gated / Pending";
    const arrears26 = Number(tx.delinquent_jcw_arrears_2026 || 0);
    const arrears25 = Number(tx.delinquent_jcw_arrears_2025 || 0);
    const sfhaFt = typeof gv.nearest_sfha_ft === "number" ? gv.nearest_sfha_ft : null;
    const floodAlert = sfhaFt != null && sfhaFt <= 300;
    const openPermitCount = Number(pm.true_open_unfinaled_count || 0);
    const permitAlert = openPermitCount > 0;
    const saText = fmtSa(tx.special_assessment_breakdown);

    const permitMain =
      pm.portal_status === "OPEN_API_VERIFIED"
        ? `${pm.portal_name && !pm.portal_name.includes("Overland Park") ? fmtShort(pm.portal_name, 34) : "OP EnerGov"}: ${pm.total_records || 0} rec / ${openPermitCount} open`
        : `${pm.portal_name || "Portal Gated"} (${pm.portal_status || "Gated"})`;

    const findingsHtml = findings.length
      ? `<div class="fpr-findings">
          <div class="fpr-findings-title">Ranked Forensic Findings (${findings.length} shown)</div>
          ${findings
            .map((f) => {
              const sev = ["CRITICAL", "HIGH", "MEDIUM", "POSITIVE"].includes(f.severity) ? f.severity : "MEDIUM";
              return `<div class="fpr-finding-item">
                <span class="fpr-sev fpr-sev-${sev}">${escapeHtml(sev)}</span>
                <div>
                  <strong>${escapeHtml(f.category || "Audit")}: ${escapeHtml(f.headline || "")}</strong>
                  ${f.detail ? `<div style="color:var(--text-secondary);margin-top:2px;">${escapeHtml(fmtShort(f.detail, 260))}</div>` : ""}
                </div>
              </div>`;
            })
            .join("")}
        </div>`
      : "";

    const checklistUrl = docHref(`docs/USER_MANUAL_RECORDS_CHECKLIST.html#${h.mls}`);

    return `
      <div class="fpr-wrap">
        <div class="fpr-head">
          <h3>Verified Public Records &amp; Forensic Audit (Phase 1)</h3>
          <span class="fpr-meta num">${escapeHtml(fmtShort(idLabel, 64))} &bull; ${escapeHtml(fpr.audit_date || "2027-01-02")}</span>
        </div>

        <div class="fpr-grid">
          <div class="fpr-card">
            <span class="fpr-card-label">County Parcel &amp; Valuation</span>
            <span class="fpr-card-main num">2026 Appraised: ${escapeHtml(appraisedStr)}</span>
            <span class="fpr-card-detail">
              ${ap.ask_vs_appraised ? `<strong>${escapeHtml(fmtShort(ap.ask_vs_appraised, 48))}</strong><br/>` : ""}
              County SFLA: ${escapeHtml(fmtSfla(ap.county_sfla))} (MLS: ${escapeHtml(fmtSfla(ap.mls_sqft))})<br/>
              Owner: ${escapeHtml(fmtShort(fmtOwners(ap.owners), 72))}
            </span>
          </div>

          <div class="fpr-card ${arrears26 > 0 ? "fpr-card-alert" : ""}">
            <span class="fpr-card-label">Official 2026 Tax Bill</span>
            <span class="fpr-card-main num">Recurring: ${typeof tx.recurring_annual_tax_2026 === "number" ? fmtMoneyDec(tx.recurring_annual_tax_2026) : "Gated"}</span>
            ${arrears26 > 0 ? `<span class="fpr-alert-chip num">Seller JCW Arrears: ${fmtMoneyDec(arrears26)} (2026)${arrears25 > 0 ? ` / ${fmtMoneyDec(arrears25)} (2025)` : ""} — Clear at Closing</span>` : ""}
            <span class="fpr-card-detail">
              Total Bill: ${fmtMoneyDec(tx.total_tax_2026)} &bull; Mill: ${tx.mill_levy_2026 != null ? escapeHtml(String(tx.mill_levy_2026)) : "—"}<br/>
              Escrow: ${escapeHtml(fmtShort(tx.escrow_servicer || "None listed", 42))}
              ${saText ? `<br/>Specials: ${escapeHtml(fmtShort(saText, 85))}` : ""}
            </span>
          </div>

          <div class="fpr-card ${floodAlert ? "fpr-card-alert" : ""}">
            <span class="fpr-card-label">FEMA Flood &amp; LiDAR Slope</span>
            <span class="fpr-card-main">Zone ${escapeHtml(gv.fema_zone || "X")} &bull; ${sfhaFt != null ? `${sfhaFt.toFixed(1)} ft to ${escapeHtml(gv.nearest_sfha_zone || "SFHA")}` : "SFHA > 1,500 ft"}</span>
            ${floodAlert ? `<span class="fpr-alert-chip">Near 100-Yr Floodplain (${sfhaFt.toFixed(1)} ft)</span>` : ""}
            <span class="fpr-card-detail">
              Elev: ${typeof gv.elevation_ft === "number" ? `${gv.elevation_ft.toFixed(1)} ft` : "—"} &bull; Panel: ${escapeHtml(gv.fema_panel || "—")}<br/>
              ${escapeHtml(fmtShort(gv.drainage_assessment, 125))}
            </span>
          </div>

          <div class="fpr-card">
            <span class="fpr-card-label">Visual Roof-Age Audit (2010–24/26)</span>
            <span class="fpr-card-main">${escapeHtml(fmtShort(gv.roof_replacement_window || "See aerial sheet", 68))}</span>
            <span class="fpr-card-detail">
              ${gv.cardinal_orientation ? `<strong>${escapeHtml(fmtShort(gv.cardinal_orientation, 68))}</strong><br/>` : ""}
              ${escapeHtml(fmtShort(gv.roof_visual_notes || gv.external_obsolescence, 145))}
            </span>
          </div>

          <div class="fpr-card ${permitAlert ? "fpr-card-alert" : ""}">
            <span class="fpr-card-label">Permits &amp; Code Enforcement</span>
            <span class="fpr-card-main">${escapeHtml(fmtShort(permitMain, 64))}</span>
            ${permitAlert ? `<span class="fpr-alert-chip">${openPermitCount} Open / Unfinaled Item${openPermitCount > 1 ? "s" : ""}</span>` : ""}
            <span class="fpr-card-detail">
              ${escapeHtml(fmtShort(pm.code_cases_summary || pm.rental_license_summary || pm.audit_note || pm.true_open_unfinaled_summary, 155))}
            </span>
          </div>

          <div class="fpr-card">
            <span class="fpr-card-label">Verified Schools &amp; HOA</span>
            <span class="fpr-card-main">${escapeHtml(fmtShort(cids.school_district || "Verify district", 56))}</span>
            <span class="fpr-card-detail">
              ${cids.schools ? `${escapeHtml(fmtShort(fmtSchools(cids.schools), 82))}<br/>` : ""}
              ${escapeHtml(fmtShort(hn.hoa_name_and_dues || "HOA: Verify CC&Rs", 110))}
            </span>
          </div>
        </div>

        ${findingsHtml}

        <div class="fpr-gated-strip">
          <div>
            <strong>Still Needed (${gated.length} gated lookup${gated.length === 1 ? "" : "s"}):</strong>
            ${escapeHtml(gated.slice(0, 2).map((g) => g.portal).filter(Boolean).join(", ") || "See checklist for manual portal pulls")}${gated.length > 2 ? ` +${gated.length - 2} more` : ""}
          </div>
          <a class="btn-outline" href="${escapeHtml(checklistUrl)}" target="_blank" rel="noopener noreferrer">Open Lookup Checklist for #${h.rank} &rarr;</a>
        </div>
      </div>
    `;
  }

  function openHouseModal(mls, photoIdx = 0) {
    const h = allHouses.find((x) => x.mls === mls);
    if (!h) return;
    state.modalMls = mls;
    const photos = getPhotos(h);
    state.modalPhotoIdx = Math.max(0, Math.min(photoIdx, Math.max(0, photos.length - 1)));

    const d = h.details || {};
    const v = d.valuation || {};
    const pmt = getActivePayment(h);
    const st = getStatus(h.mls);
    const note = getNote(h.mls);
    const myRank = getMyRank(h);
    const downLabel = Math.round(state.downPct * 100) + "% Down";
    const basisLabel = state.basis === "target" ? "Target Mid" : "Ask";

    document.getElementById("house-modal-head").innerHTML = `
      <div class="card-rank-group">
        <span class="rank-num num">My #${myRank}</span>
        <span class="score-badge num ${scoreClass(h.value_score)}">${h.value_score.toFixed(1)}</span>
        <span class="badge badge-neutral">${escapeHtml(d.audit_level || "Underwriting")}</span>
        ${d.forensic_grade ? `<span class="badge badge-fence-yes">${escapeHtml(d.forensic_grade)}</span>` : ""}
        ${d.pdf_file ? `<span class="badge badge-pdf">${d.pdf_pages}-Page PDF</span>` : ""}
      </div>
      <h2 id="house-modal-title">${escapeHtml(h.nickname)}</h2>
      <div class="prop-submeta" style="margin:0;">
        <strong>${escapeHtml(h.address)}</strong> &bull; ${escapeHtml(h.area)} &bull; ${h.drive_min} min drive &bull; MLS #${escapeHtml(h.mls)} &bull; ${escapeHtml(h.status)}
      </div>
    `;

    const galleryHtml = photos.length
      ? `<div class="hm-gallery">
          <div class="hm-gallery-stage">
            <img id="hm-main-img" src="${escapeHtml(photos[state.modalPhotoIdx])}" alt="${escapeHtml(h.address)} photo ${state.modalPhotoIdx + 1}" ${imgErrorAttr(h)} />
            <div class="tile-overlay-top" style="pointer-events:none;">
              <span></span>
              <span class="tile-photo-count num" id="hm-photo-counter">${state.modalPhotoIdx + 1} / ${photos.length}</span>
            </div>
            ${
              photos.length > 1
                ? `<button type="button" class="tile-carousel-btn tile-carousel-prev" id="hm-prev-photo" aria-label="Previous photo">&lsaquo;</button>
                   <button type="button" class="tile-carousel-btn tile-carousel-next" id="hm-next-photo" aria-label="Next photo">&rsaquo;</button>`
                : ""
            }
          </div>
          ${
            photos.length > 1
              ? `<div class="hm-gallery-thumbs" id="hm-thumbs">
                  ${photos
                    .map(
                      (url, idx) => `
                    <button type="button" class="hm-gallery-thumb ${idx === state.modalPhotoIdx ? "active" : ""}" data-hm-thumb="${idx}" aria-label="Photo ${idx + 1}">
                      <img src="${escapeHtml(url)}" alt="" loading="lazy" ${imgErrorAttr(h)} />
                    </button>`
                    )
                    .join("")}
                </div>`
              : ""
          }
        </div>`
      : "";

    const pdfButtons = d.pdf_file
      ? `<a class="btn-primary" href="${escapeHtml(docHref(d.pdf_file))}" target="_blank" rel="noopener noreferrer">Open ${d.pdf_pages}-Page Forensic PDF (${escapeHtml(d.pdf_size)})</a>
         <a class="btn-outline" href="${escapeHtml(docHref(d.pdf_file))}" download>Download PDF</a>`
      : "";

    const compsHtml =
      d.comps && d.comps.length
        ? `<div class="hm-section">
            <h3>Verified Local Comparables</h3>
            <div class="table-shell" style="box-shadow:none;">
              <table class="mini-table">
                <thead><tr><th>Comp Address</th><th>Price / Status</th><th>Specs</th><th>Takeaway</th></tr></thead>
                <tbody>
                  ${d.comps
                    .map(
                      (c) => `<tr>
                        <td><strong>${escapeHtml(c.address)}</strong></td>
                        <td class="num">${escapeHtml(c.price)}</td>
                        <td>${escapeHtml(c.specs)}</td>
                        <td>${escapeHtml(c.takeaway)}</td>
                      </tr>`
                    )
                    .join("")}
                </tbody>
              </table>
            </div>
          </div>`
        : "";

    const questions = d.realtor_questions || [];
    const questionsText =
      `Questions about ${h.address} (MLS #${h.mls}):\n` +
      questions.map((q, idx) => `${idx + 1}. ${q}`).join("\n");

    const relatedDocs = (d.related_docs || [])
      .map(
        (doc) =>
          `<a class="btn-outline" href="${escapeHtml(docHref(doc.href))}" target="_blank" rel="noopener noreferrer">${doc.type === "pdf" ? "PDF: " : "Report: "}${escapeHtml(doc.title)} &rarr;</a>`
      )
      .join("");

    document.getElementById("house-modal-body").innerHTML = `
      ${galleryHtml}

      <div class="hm-curation-card">
        <div class="hm-curation-row">
          <div class="triage-group">
            <button type="button" class="triage-btn triage-fav ${st === "favorite" ? "active" : ""}" data-hm-status="favorite">&hearts; Favorite</button>
            <button type="button" class="triage-btn triage-maybe ${st === "maybe" ? "active" : ""}" data-hm-status="maybe">&#9873; Maybe / Tour</button>
            <button type="button" class="triage-btn triage-elim ${st === "eliminated" ? "active" : ""}" data-hm-status="eliminated">&times; Eliminate</button>
          </div>
          <div class="rerank-group">
            <span style="font-size:11px;font-weight:700;color:var(--text-muted);margin-right:4px;">My Rank:</span>
            <button type="button" class="rank-step-btn" id="hm-rank-up" title="Move Up">&#9650;</button>
            <button type="button" class="rank-input-chip num" id="hm-rank-jump">#${myRank}</button>
            <button type="button" class="rank-step-btn" id="hm-rank-down" title="Move Down">&#9660;</button>
          </div>
        </div>
        <textarea class="hm-note-textarea" id="hm-note-input" placeholder="Write your own notes, layout impressions, questions, or offer thoughts for this house...">${escapeHtml(note)}</textarea>
      </div>

      <div class="hm-cta-bar">
        ${pdfButtons}
        <a class="btn-outline" href="${escapeHtml(h.url)}" target="_blank" rel="noopener noreferrer">Open Live Zillow / Redfin Listing ${extLinkSvg()}</a>
      </div>

      <div class="hm-metrics-grid num">
        <div class="hm-metric">
          <span class="hm-metric-label">Ask / Sq Ft</span>
          <span class="hm-metric-val">${fmtMoney(h.ask)}</span>
          <span class="hm-metric-sub">${fmtMoney(h.psf)}/sf &bull; Built ${h.year}</span>
        </div>
        <div class="hm-metric">
          <span class="hm-metric-label">Target Offer Band</span>
          <span class="hm-metric-val">${escapeHtml(v.target_close || `$${Math.round(h.target_low / 1000)}K–$${Math.round(h.target_high / 1000)}K`)}</span>
          <span class="hm-metric-sub">Anchor: ${escapeHtml(v.anchor_offer || "TBD")}</span>
        </div>
        <div class="hm-metric">
          <span class="hm-metric-label">Est. ${downLabel} (${basisLabel})</span>
          <span class="hm-metric-val">${fmtMoney(pmt.total)}/mo</span>
          <span class="hm-metric-sub">Cash ${fmtMoney(pmt.downCash)} &bull; ${pmt.pmi ? `PMI ${fmtMoney(pmt.pmi)}` : "No PMI"}</span>
        </div>
        <div class="hm-metric">
          <span class="hm-metric-label">Size, Lot &amp; Fence</span>
          <span class="hm-metric-val">${h.sqft.toLocaleString()} sf &bull; ${escapeHtml(h.lot)}</span>
          <span class="hm-metric-sub">${h.beds}bd/${escapeHtml(h.baths)} &bull; ${escapeHtml(h.fenced)}</span>
        </div>
        <div class="hm-metric">
          <span class="hm-metric-label">Est. As-Is FMV</span>
          <span class="hm-metric-val" style="font-size:13px;">${escapeHtml(v.fmv_range || "See comps")}</span>
          <span class="hm-metric-sub">Walk away: ${escapeHtml(v.walk_away || "—")}</span>
        </div>
        <div class="hm-metric">
          <span class="hm-metric-label">5-Yr Exit / CapEx</span>
          <span class="hm-metric-val" style="font-size:13px;">${escapeHtml(v.yr5_profit || "—")}</span>
          <span class="hm-metric-sub">CapEx: ${escapeHtml(v.est_capex || "—")}</span>
        </div>
      </div>

      <div class="hm-verdict">
        <div class="hm-verdict-title">Executive Verdict</div>
        ${escapeHtml(d.executive_verdict || "")}
      </div>

      ${renderForensicPublicRecords(h, d.forensic_public_records)}

      <div class="hm-section">
        <h3>Key Forensic Catches &amp; Session Facts</h3>
        <div class="hm-box">
          <ul class="hm-catches">
            ${(d.forensic_catches || []).map((c) => `<li>${escapeHtml(c)}</li>`).join("")}
          </ul>
        </div>
      </div>

      ${compsHtml}

      <div class="hm-two-col">
        <div class="hm-box">
          <h4 class="pc-section-title pros-title">Verified Pros</h4>
          <ul class="bullet-list pros">${h.pros.map((p) => `<li>${escapeHtml(p)}</li>`).join("")}</ul>
        </div>
        <div class="hm-box">
          <h4 class="pc-section-title cons-title">Cons &amp; Risks</h4>
          <ul class="bullet-list cons">${h.cons.map((c) => `<li>${escapeHtml(c)}</li>`).join("")}</ul>
        </div>
      </div>

      ${
        questions.length
          ? `<div class="hm-section">
              <h3>
                <span>Pre-Tour Realtor Questions &amp; Checklist</span>
                <button type="button" class="btn-outline" id="copy-realtor-btn">Copy Questions for Realtor</button>
              </h3>
              <div class="hm-questions-box">
                <ol class="hm-questions-list">
                  ${questions.map((q) => `<li>${escapeHtml(q)}</li>`).join("")}
                </ol>
              </div>
            </div>`
          : ""
      }

      ${
        relatedDocs
          ? `<div class="hm-section" style="margin-bottom:0;">
              <h3>Downloadable Reports &amp; PDFs</h3>
              <div class="hm-cta-bar" style="margin-bottom:0;">${relatedDocs}</div>
            </div>`
          : ""
      }
    `;

    // Bind modal gallery controls
    const setModalPhoto = (idx) => {
      if (!photos.length) return;
      state.modalPhotoIdx = ((idx % photos.length) + photos.length) % photos.length;
      const mainImg = document.getElementById("hm-main-img");
      if (mainImg) {
        mainImg.removeAttribute("data-fb");
        mainImg.src = photos[state.modalPhotoIdx];
      }
      const counter = document.getElementById("hm-photo-counter");
      if (counter) counter.textContent = `${state.modalPhotoIdx + 1} / ${photos.length}`;
      document.querySelectorAll("#hm-thumbs .hm-gallery-thumb").forEach((el, i) => {
        el.classList.toggle("active", i === state.modalPhotoIdx);
        if (i === state.modalPhotoIdx) {
          el.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
        }
      });
    };

    const prevBtn = document.getElementById("hm-prev-photo");
    const nextBtn = document.getElementById("hm-next-photo");
    if (prevBtn) prevBtn.addEventListener("click", () => setModalPhoto(state.modalPhotoIdx - 1));
    if (nextBtn) nextBtn.addEventListener("click", () => setModalPhoto(state.modalPhotoIdx + 1));
    document.querySelectorAll("[data-hm-thumb]").forEach((btn) => {
      btn.addEventListener("click", () => setModalPhoto(parseInt(btn.getAttribute("data-hm-thumb"), 10)));
    });

    // Bind modal curation controls
    document.querySelectorAll("[data-hm-status]").forEach((btn) => {
      btn.addEventListener("click", () => setStatus(mls, btn.getAttribute("data-hm-status")));
    });
    const upBtn = document.getElementById("hm-rank-up");
    const downBtn = document.getElementById("hm-rank-down");
    const jumpBtn = document.getElementById("hm-rank-jump");
    if (upBtn) upBtn.addEventListener("click", () => moveHouseRank(mls, -1));
    if (downBtn) downBtn.addEventListener("click", () => moveHouseRank(mls, 1));
    if (jumpBtn) jumpBtn.addEventListener("click", () => promptJumpRank(mls));

    const noteInput = document.getElementById("hm-note-input");
    if (noteInput) {
      noteInput.addEventListener("input", () => {
        setNote(mls, noteInput.value);
        // Sync card note input if visible
        const cardNote = document.querySelector(`[data-note-input="${CSS.escape(mls)}"]`);
        if (cardNote && cardNote.value !== noteInput.value) {
          cardNote.value = noteInput.value;
        }
        if (pres.open) {
          const presNote = document.getElementById("pres-note-input");
          if (presNote && pres.deckMls[pres.houseIdx] === mls) {
            presNote.value = noteInput.value;
          }
        }
      });
    }

    const copyBtn = document.getElementById("copy-realtor-btn");
    if (copyBtn) {
      copyBtn.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(questionsText);
          copyBtn.textContent = "Copied \u2713";
          setTimeout(() => {
            copyBtn.textContent = "Copy Questions for Realtor";
          }, 2200);
        } catch {
          copyBtn.textContent = "Select & Copy Above";
        }
      });
    }

    document.getElementById("house-modal").classList.remove("hidden");
  }

  function closeHouseModal() {
    state.modalMls = null;
    document.getElementById("house-modal").classList.add("hidden");
  }

  /* ==========================================================================
     FULL-SCREEN PRESENTATION MODE (Virtual House Tour PowerPoint)
     ========================================================================== */

  function buildPresentationDeck(mode, customList = null) {
    if (Array.isArray(customList) && customList.length > 0) {
      return customList;
    }
    if (mode === "current") {
      const cur = filterAndSort().map((h) => h.mls);
      return cur.length ? cur : sortList(allHouses).map((h) => h.mls);
    }
    const filtered = allHouses.filter((h) => matchesFilter(h, mode));
    return sortList(filtered).map((h) => h.mls);
  }

  function openPresentation({ deckMode = "current", startMls = null, customMlsList = null } = {}) {
    const deck = buildPresentationDeck(deckMode, customMlsList);
    if (!deck.length) {
      showToast("No homes match that deck filter yet.");
      return;
    }

    pres.open = true;
    pres.deckMode = customMlsList ? "current" : deckMode;
    pres.deckMls = deck;
    pres.houseIdx = startMls ? Math.max(0, deck.indexOf(startMls)) : 0;
    pres.photoIdx = 0;

    const deckSelect = document.getElementById("pres-deck-select");
    if (deckSelect) deckSelect.value = pres.deckMode;

    document.getElementById("presentation-overlay").classList.remove("hidden");
    document.body.classList.add("no-scroll");
    renderPresentationSlide({ resetScroll: true });
  }

  function closePresentation() {
    pres.open = false;
    stopPresAutoplay();
    const topbar = document.getElementById("pres-topbar");
    const optBtn = document.getElementById("pres-options-toggle");
    if (topbar) topbar.classList.remove("options-open");
    if (optBtn) optBtn.setAttribute("aria-expanded", "false");
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    }
    document.getElementById("presentation-overlay").classList.add("hidden");
    document.body.classList.remove("no-scroll");
    render();
  }

  function stopPresAutoplay() {
    pres.autoplay = false;
    if (pres.autoplayTimer) {
      clearInterval(pres.autoplayTimer);
      pres.autoplayTimer = null;
    }
    const btn = document.getElementById("pres-autoplay-btn");
    const label = document.getElementById("pres-autoplay-label");
    if (btn) btn.classList.remove("active");
    if (label) label.textContent = "Auto Photos: Off";
  }

  function togglePresAutoplay() {
    if (pres.autoplay) {
      stopPresAutoplay();
      return;
    }
    pres.autoplay = true;
    const btn = document.getElementById("pres-autoplay-btn");
    const label = document.getElementById("pres-autoplay-label");
    if (btn) btn.classList.add("active");
    if (label) label.textContent = "Auto Photos: On";
    pres.autoplayTimer = setInterval(() => {
      if (!pres.open) return;
      stepPresPhoto(1);
    }, 3800);
  }

  function preloadNearbyPhotos(photos, idx) {
    [idx + 1, idx + 2, idx - 1].forEach((i) => {
      if (i >= 0 && i < photos.length) {
        const pre = new Image();
        pre.src = photos[i];
      }
    });
  }

  function stepPresPhoto(delta) {
    const mls = pres.deckMls[pres.houseIdx];
    const h = allHouses.find((x) => x.mls === mls);
    if (!h) return;
    const photos = getPhotos(h);
    if (!photos.length) return;
    pres.photoIdx = ((pres.photoIdx + delta) % photos.length + photos.length) % photos.length;
    updatePresPhotoOnly(h, photos);
  }

  function setPresPhoto(idx) {
    const mls = pres.deckMls[pres.houseIdx];
    const h = allHouses.find((x) => x.mls === mls);
    if (!h) return;
    const photos = getPhotos(h);
    if (!photos.length) return;
    pres.photoIdx = Math.max(0, Math.min(idx, photos.length - 1));
    updatePresPhotoOnly(h, photos);
  }

  function updatePresPhotoOnly(h, photos) {
    const img = document.getElementById("pres-main-img");
    const counter = document.getElementById("pres-photo-counter");
    if (img && photos[pres.photoIdx]) {
      img.removeAttribute("data-fb");
      img.onerror = () => {
        if (!img.dataset.fb) {
          img.dataset.fb = "1";
          img.src = getFallbackPhoto(h);
        }
      };
      img.src = photos[pres.photoIdx];
      img.alt = `${h.address} photo ${pres.photoIdx + 1}`;
    }
    if (counter) {
      counter.textContent = `Photo ${pres.photoIdx + 1} / ${photos.length}`;
    }
    const thumbsBarEl = document.getElementById("pres-thumbs-bar");
    document.querySelectorAll("#pres-thumbs-bar .pres-thumb-btn").forEach((btn, i) => {
      const isAct = i === pres.photoIdx;
      btn.classList.toggle("active", isAct);
      btn.setAttribute("aria-selected", isAct ? "true" : "false");
      if (isAct && thumbsBarEl) {
        const targetLeft = Math.max(0, btn.offsetLeft - thumbsBarEl.clientWidth / 2 + btn.clientWidth / 2);
        thumbsBarEl.scrollTo({ left: targetLeft, behavior: "smooth" });
      }
    });
    preloadNearbyPhotos(photos, pres.photoIdx);
  }

  function stepPresHouse(delta) {
    const nextIdx = pres.houseIdx + delta;
    if (nextIdx < 0 || nextIdx >= pres.deckMls.length) return;
    pres.houseIdx = nextIdx;
    pres.photoIdx = 0;
    renderPresentationSlide({ resetScroll: true });
  }

  function renderPresentationSlide({ resetScroll = false } = {}) {
    if (!pres.open || !pres.deckMls.length) return;
    if (pres.houseIdx >= pres.deckMls.length) pres.houseIdx = pres.deckMls.length - 1;
    if (pres.houseIdx < 0) pres.houseIdx = 0;

    const stageEl = document.getElementById("pres-stage");
    const infoPaneEl = document.getElementById("pres-info-pane");
    const savedStageScroll = stageEl ? stageEl.scrollTop : 0;
    const savedInfoScroll = infoPaneEl ? infoPaneEl.scrollTop : 0;

    const mls = pres.deckMls[pres.houseIdx];
    const h = allHouses.find((x) => x.mls === mls);
    if (!h) return;

    const photos = getPhotos(h);
    if (pres.photoIdx >= photos.length) pres.photoIdx = 0;

    const d = h.details || {};
    const v = d.valuation || {};
    const pmt = getActivePayment(h);
    const alt = getAltPayment(h);
    const st = getStatus(h.mls);
    const note = getNote(h.mls);
    const myRank = getMyRank(h);
    const downLabel = Math.round(state.downPct * 100) + "% Down";
    const altLabel = state.basis === "target" ? "Ask" : "Target";
    const hoaTxt = h.monthly_hoa > 0 ? `${fmtMoney(h.monthly_hoa)}/mo HOA` : "$0 HOA";

    // Top bar & progress
    document.getElementById("pres-slide-counter").textContent =
      `House ${pres.houseIdx + 1} of ${pres.deckMls.length}`;
    document.getElementById("pres-progress-fill").style.width =
      `${((pres.houseIdx + 1) / pres.deckMls.length) * 100}%`;

    // Jump dropdown
    const jumpSel = document.getElementById("pres-jump-select");
    if (jumpSel) {
      jumpSel.innerHTML = pres.deckMls
        .map((id, i) => {
          const item = allHouses.find((x) => x.mls === id);
          if (!item) return "";
          const s = getStatus(id);
          const prefix = s === "favorite" ? "\u2665 " : s === "eliminated" ? "\u00d7 " : s === "maybe" ? "\u2691 " : "";
          return `<option value="${i}" ${i === pres.houseIdx ? "selected" : ""}>${i + 1}. ${prefix}${escapeHtml(item.address.split(",")[0])} (${fmtMoney(item.ask)})</option>`;
        })
        .join("");
    }

    // Hero photo & link
    const liveLink = document.getElementById("pres-live-link");
    if (liveLink) liveLink.href = h.url;

    const viewport = document.getElementById("pres-photo-viewport");
    if (viewport) viewport.classList.toggle("fit-cover", pres.fitCover);

    const thumbsBar = document.getElementById("pres-thumbs-bar");
    thumbsBar.innerHTML = photos
      .map(
        (url, i) => `
        <button type="button" class="pres-thumb-btn ${i === pres.photoIdx ? "active" : ""}" data-pres-thumb="${i}" role="option" aria-selected="${i === pres.photoIdx ? "true" : "false"}" aria-label="Photo ${i + 1}">
          <img src="${escapeHtml(url)}" alt="" loading="lazy" ${imgErrorAttr(h)} />
        </button>`
      )
      .join("");

    thumbsBar.querySelectorAll("[data-pres-thumb]").forEach((btn) => {
      btn.addEventListener("click", () => setPresPhoto(parseInt(btn.getAttribute("data-pres-thumb"), 10)));
    });

    updatePresPhotoOnly(h, photos);

    // Right PowerPoint briefing panel
    const fencePillClass =
      fenceStatus(h) === "yes" ? "pres-pill-green" : fenceStatus(h) === "no" ? "pres-pill-red" : "pres-pill-amber";

    const infoPane = document.getElementById("pres-info-pane");
    infoPane.innerHTML = `
      <div>
        <div class="pres-badges-row">
          <span class="pres-rank-tag num">My #${myRank}</span>
          <span class="pres-pill pres-pill-green num">Value ${h.value_score.toFixed(1)}</span>
          ${d.forensic_grade ? `<span class="pres-pill">${escapeHtml(d.forensic_grade)}</span>` : ""}
          <span class="pres-pill">${h.drive_min} min drive</span>
          ${d.pdf_file ? `<span class="pres-pill pres-pill-amber">${d.pdf_pages}p Forensic PDF</span>` : ""}
        </div>
        <h2 class="pres-house-title" style="margin-top:9px;">${escapeHtml(h.nickname)}</h2>
        <div class="pres-address-line">
          <a href="${escapeHtml(h.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(h.address)} &#8599;</a>
          &bull; ${escapeHtml(h.area)}
        </div>
      </div>

      <div class="pres-metrics-grid num">
        <div class="pres-metric-box">
          <span class="pres-metric-label">Ask Price</span>
          <span class="pres-metric-val">${fmtMoney(h.ask)}</span>
          <span class="pres-metric-sub">${fmtMoney(h.psf)}/sq ft &bull; Built ${h.year}</span>
        </div>
        <div class="pres-metric-box">
          <span class="pres-metric-label">Target Offer</span>
          <span class="pres-metric-val">$${Math.round(h.target_low / 1000)}K–$${Math.round(h.target_high / 1000)}K</span>
          <span class="pres-metric-sub">Walk away: ${escapeHtml(v.walk_away || "See facts")}</span>
        </div>
        <div class="pres-metric-box">
          <span class="pres-metric-label">Est. ${downLabel}</span>
          <span class="pres-metric-val">${fmtMoney(pmt.total)}/mo</span>
          <span class="pres-metric-sub">${altLabel}: ${fmtMoney(alt.total)}/mo &bull; Cash ${fmtMoney(pmt.downCash)}</span>
        </div>
        <div class="pres-metric-box">
          <span class="pres-metric-label">Size &amp; Lot</span>
          <span class="pres-metric-val">${h.sqft.toLocaleString()} sf</span>
          <span class="pres-metric-sub">${h.beds} bd / ${escapeHtml(h.baths)} &bull; ${escapeHtml(h.lot)}</span>
        </div>
      </div>

      <div class="pres-vitals-strip">
        <span class="pres-pill ${fencePillClass}">${escapeHtml(h.fenced)}</span>
        <span class="pres-pill">${hoaTxt}</span>
        <span class="pres-pill num">Tax ${fmtMoney(h.annual_tax)}/yr</span>
        ${hasPool(h) ? `<span class="pres-pill pres-pill-green">Pool Access</span>` : ""}
        ${h.status !== "Active" ? `<span class="pres-pill pres-pill-amber">${escapeHtml(h.status)}</span>` : ""}
      </div>

      ${
        d.executive_verdict
          ? `<div class="pres-verdict-box">
              <strong>Executive Takeaway</strong>
              ${escapeHtml(d.executive_verdict)}
            </div>`
          : ""
      }

      <div class="pres-decision-dock">
        <div class="pres-decision-header">
          <span class="pres-decision-label">Your Verdict &amp; Notes</span>
          <div class="pres-rank-inline">
            <button type="button" class="pres-rank-btn" id="pres-rank-up" title="Move Rank Up">&#9650; Rank Up</button>
            <button type="button" class="pres-rank-btn" id="pres-rank-down" title="Move Rank Down">&#9660; Down</button>
            <button type="button" class="pres-rank-btn num" id="pres-rank-jump" title="Set Exact Rank">#${myRank}</button>
          </div>
        </div>
        <div class="pres-triage-row">
          <button type="button" class="pres-triage-btn fav ${st === "favorite" ? "active" : ""}" data-pres-status="favorite">&hearts; Favorite</button>
          <button type="button" class="pres-triage-btn maybe ${st === "maybe" ? "active" : ""}" data-pres-status="maybe">&#9873; Maybe</button>
          <button type="button" class="pres-triage-btn elim ${st === "eliminated" ? "active" : ""}" data-pres-status="eliminated">&times; Eliminate</button>
        </div>
        <textarea id="pres-note-input" class="pres-note-input" placeholder="Type your live tour notes, thoughts, or dealbreakers here (saves automatically)...">${escapeHtml(note)}</textarea>
      </div>

      <div class="pres-pc-grid">
        <div class="pres-pc-card pros">
          <h4>Top Highlights</h4>
          <ul class="pres-pc-list">
            ${h.pros.map((p) => `<li>${escapeHtml(p)}</li>`).join("")}
          </ul>
        </div>
        <div class="pres-pc-card cons">
          <h4>Watchouts &amp; Risks</h4>
          <ul class="pres-pc-list">
            ${h.cons.map((c) => `<li>${escapeHtml(c)}</li>`).join("")}
          </ul>
        </div>
      </div>

      <div class="pres-extra-actions">
        <button type="button" class="pres-tool-btn" id="pres-open-deepdive">Full Comps, Catches &amp; Realtor Qs</button>
        ${
          d.pdf_file
            ? `<a class="pres-tool-btn" href="${escapeHtml(docHref(d.pdf_file))}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;">Open ${d.pdf_pages}p Forensic PDF &#8599;</a>`
            : ""
        }
      </div>
    `;

    // Reset scroll back to top photos when moving to a new house; preserve scroll when toggling fav/notes
    if (resetScroll) {
      if (stageEl) stageEl.scrollTo({ top: 0, behavior: "instant" });
      infoPane.scrollTop = 0;
      const scrollTopBtn = document.getElementById("pres-scroll-top-btn");
      if (scrollTopBtn) scrollTopBtn.classList.add("hidden");
    } else {
      if (stageEl) stageEl.scrollTo({ top: savedStageScroll, behavior: "instant" });
      infoPane.scrollTop = savedInfoScroll;
    }

    // Bind live slide controls
    infoPane.querySelectorAll("[data-pres-status]").forEach((btn) => {
      btn.addEventListener("click", () => {
        setStatus(h.mls, btn.getAttribute("data-pres-status"), { silent: true, skipModal: true });
      });
    });

    document.getElementById("pres-rank-up").addEventListener("click", () => moveHouseRank(h.mls, -1));
    document.getElementById("pres-rank-down").addEventListener("click", () => moveHouseRank(h.mls, 1));
    document.getElementById("pres-rank-jump").addEventListener("click", () => promptJumpRank(h.mls));

    const presNote = document.getElementById("pres-note-input");
    presNote.addEventListener("input", () => setNote(h.mls, presNote.value));

    document.getElementById("pres-open-deepdive").addEventListener("click", () => {
      openHouseModal(h.mls, pres.photoIdx);
    });

    // Footer Prev / Next House buttons with preview titles
    const prevBtn = document.getElementById("pres-prev-house-btn");
    const nextBtn = document.getElementById("pres-next-house-btn");
    const prevPreview = document.getElementById("pres-prev-preview");
    const nextPreview = document.getElementById("pres-next-preview");

    const prevHouse = pres.houseIdx > 0 ? allHouses.find((x) => x.mls === pres.deckMls[pres.houseIdx - 1]) : null;
    const nextHouse =
      pres.houseIdx < pres.deckMls.length - 1 ? allHouses.find((x) => x.mls === pres.deckMls[pres.houseIdx + 1]) : null;

    prevBtn.disabled = !prevHouse;
    nextBtn.disabled = !nextHouse;
    prevPreview.textContent = prevHouse ? `${prevHouse.address.split(",")[0]} • ${fmtMoney(prevHouse.ask)}` : "Start of tour";
    nextPreview.textContent = nextHouse ? `${nextHouse.address.split(",")[0]} • ${fmtMoney(nextHouse.ask)}` : "End of tour";
  }

  /* ---------- Research Library & Docs ---------- */

  function renderDocsLibrary() {
    const pdfGrid = document.getElementById("pdf-cards-grid");
    pdfGrid.innerHTML = (docsCatalog.pdfs || [])
      .map(
        (p) => `
        <article class="doc-card">
          <div class="doc-card-top">
            <span class="badge badge-pdf">${p.pages} Pages &bull; ${escapeHtml(p.size)}</span>
            <span class="badge badge-fence-yes">${escapeHtml(p.grade)}</span>
          </div>
          <h4>${escapeHtml(p.title)}</h4>
          <div class="doc-meta">${escapeHtml(p.address)} &bull; ${escapeHtml(p.date)}</div>
          <p>${escapeHtml(p.summary)}</p>
          <div class="doc-actions">
            <a class="btn-primary" href="${escapeHtml(docHref(p.url))}" target="_blank" rel="noopener noreferrer">Open PDF</a>
            <a class="btn-outline" href="${escapeHtml(docHref(p.url))}" download>Download</a>
            <button type="button" class="btn-outline" data-open-house="${escapeHtml(p.mls)}">House Facts</button>
          </div>
        </article>`
      )
      .join("");

    const reportGrid = document.getElementById("report-cards-grid");
    reportGrid.innerHTML = (docsCatalog.reports || [])
      .map(
        (r) => `
        <article class="doc-card">
          <div class="doc-card-top">
            <span class="badge badge-neutral">Market &amp; Comps Report</span>
            <span class="doc-meta">${escapeHtml(r.date)}</span>
          </div>
          <h4>${escapeHtml(r.title)}</h4>
          <p>${escapeHtml(r.summary)}</p>
          <div class="doc-actions">
            <a class="btn-primary" href="${escapeHtml(docHref(r.html_url))}">Read Web Report &rarr;</a>
            <a class="btn-outline" href="${escapeHtml(docHref(r.md_url))}" download>Download .md</a>
          </div>
        </article>`
      )
      .join("");

    const guidesGrid = document.getElementById("guides-grid");
    guidesGrid.innerHTML = (docsCatalog.guides || [])
      .map((g) => {
        if (g.table) {
          const rows = g.table
            .map(
              (r) =>
                `<tr>${r.map((cell, i) => `<td>${i === 0 ? `<strong>${escapeHtml(cell)}</strong>` : escapeHtml(cell)}</td>`).join("")}</tr>`
            )
            .join("");
          return `
            <article class="guide-card" style="grid-column: 1 / -1;">
              <span class="badge badge-neutral">${escapeHtml(g.tag)}</span>
              <h4>${escapeHtml(g.title)}</h4>
              <div class="table-shell" style="box-shadow:none;">
                <table class="mini-table">
                  <thead><tr><th>Property</th><th>Forensic Grade</th><th>Ask</th><th>Target Offer</th><th>Schools</th><th>Key Factor / Verdict</th></tr></thead>
                  <tbody>${rows}</tbody>
                </table>
              </div>
            </article>
          `;
        }
        return `
          <article class="guide-card">
            <span class="badge badge-neutral">${escapeHtml(g.tag)}</span>
            <h4>${escapeHtml(g.title)}</h4>
            <ul class="guide-list">
              ${(g.bullets || []).map((b) => `<li>${escapeHtml(b)}</li>`).join("")}
            </ul>
          </article>
        `;
      })
      .join("");

    document.getElementById("docs-library").querySelectorAll("[data-open-house]").forEach((el) => {
      el.addEventListener("click", () => openHouseModal(el.getAttribute("data-open-house")));
    });
  }

  /* ---------- Compare Modal & Sync Modal ---------- */

  function openCompareModal() {
    const selected = workspace.compare
      .map((mls) => allHouses.find((h) => h.mls === mls))
      .filter(Boolean)
      .slice(0, 4);
    if (selected.length === 0) return;

    const downLabel = Math.round(state.downPct * 100) + "% Down";
    const headers = selected
      .map((h) => {
        const photo = getPhotos(h)[0] || "";
        return `
        <td style="min-width:215px;">
          ${photo ? `<img class="compare-thumb" src="${escapeHtml(photo)}" alt="${escapeHtml(h.address)}" ${imgErrorAttr(h)} />` : ""}
          <strong style="font-family:var(--font-serif);font-size:14px;display:block;margin-bottom:3px;">${escapeHtml(h.nickname)}</strong>
          <a href="${escapeHtml(h.url)}" target="_blank" rel="noopener noreferrer" style="font-weight:700;font-size:12px;">${escapeHtml(h.address)}</a>
        </td>`;
      })
      .join("");

    const row = (label, fn) =>
      `<tr><th>${label}</th>${selected.map((h) => `<td class="num">${fn(h)}</td>`).join("")}</tr>`;

    document.getElementById("compare-modal-body").innerHTML = `
      <table class="compare-table">
        <tbody>
          <tr><th>Property</th>${headers}</tr>
          ${row("My Status & Rank", (h) => `<strong>My #${getMyRank(h)}</strong> &bull; ${escapeHtml(statusLabelText(getStatus(h.mls)))}`)}
          ${row("Our Notes", (h) => {
            const n = getNote(h.mls).trim();
            return n ? `<span style="white-space:pre-wrap;">${escapeHtml(n)}</span>` : `<span style="color:var(--text-muted);font-style:italic;">No notes yet</span>`;
          })}
          ${row("Value Score", (h) => `<span class="score-badge ${scoreClass(h.value_score)}">${h.value_score.toFixed(1)} (Orig #${h.rank})</span>`)}
          ${row("Forensic Grade", (h) => escapeHtml((h.details && h.details.forensic_grade) || "—"))}
          ${row("Ask / Target", (h) => `<strong>${fmtMoney(h.ask)}</strong> (${fmtMoney(h.psf)}/sf)<br/>Tgt: $${Math.round(h.target_low / 1000)}K–$${Math.round(h.target_high / 1000)}K`)}
          ${row(`Est. ${downLabel}`, (h) => {
            const p = getActivePayment(h);
            return `<strong>${fmtMoney(p.total)}/mo</strong><br/><span style="font-size:11.5px;color:var(--text-muted);">Cash: ${fmtMoney(p.downCash)} \u2022 PMI ${fmtMoney(p.pmi)}</span>`;
          })}
          ${row("Specs & Lot", (h) => `${h.sqft.toLocaleString()} sf \u2022 ${h.beds} bd / ${escapeHtml(h.baths)}<br/>${escapeHtml(h.lot)} \u2022 Built ${h.year}`)}
          ${row("Commute & Area", (h) => `<strong>${h.drive_min} min</strong><br/>${escapeHtml(h.area)}`)}
          ${row("Fenced Yard", (h) => escapeHtml(h.fenced))}
          ${row("Taxes & HOA", (h) => `${fmtMoney(h.annual_tax)}/yr tax \u2022 ${h.monthly_hoa ? fmtMoney(h.monthly_hoa) + "/mo" : "$0"} HOA`)}
          ${row("Pros", (h) => `<ul class="bullet-list pros">${h.pros.map((p) => `<li>${escapeHtml(p)}</li>`).join("")}</ul>`)}
          ${row("Cons", (h) => `<ul class="bullet-list cons">${h.cons.map((c) => `<li>${escapeHtml(c)}</li>`).join("")}</ul>`)}
        </tbody>
      </table>
    `;

    document.getElementById("compare-modal").classList.remove("hidden");
  }

  function openSyncModal() {
    const favCount = Object.values(workspace.statuses).filter((s) => s === "favorite").length;
    const maybeCount = Object.values(workspace.statuses).filter((s) => s === "maybe").length;
    const elimCount = Object.values(workspace.statuses).filter((s) => s === "eliminated").length;
    const noteCount = Object.values(workspace.notes).filter((n) => n && n.trim()).length;

    document.getElementById("sync-summary").innerHTML = `
      <div class="sync-stat"><strong class="num">${favCount}</strong><span>Favorites</span></div>
      <div class="sync-stat"><strong class="num">${maybeCount}</strong><span>Maybe</span></div>
      <div class="sync-stat"><strong class="num">${elimCount}</strong><span>Eliminated</span></div>
      <div class="sync-stat"><strong class="num">${noteCount}</strong><span>Notes</span></div>
    `;
    document.getElementById("sync-feedback").textContent = "";
    document.getElementById("sync-paste-input").value = "";
    document.getElementById("sync-modal").classList.remove("hidden");
  }

  function exportWorkspacePayload() {
    return JSON.stringify(
      {
        version: 2,
        exportedAt: new Date().toISOString(),
        statuses: workspace.statuses,
        notes: workspace.notes,
        customOrder: workspace.customOrder,
        compare: workspace.compare,
      },
      null,
      2
    );
  }

  function importWorkspacePayload(rawText) {
    const parsed = JSON.parse(rawText);
    if (!parsed || typeof parsed !== "object") throw new Error("Invalid backup format.");
    workspace.statuses = parsed.statuses && typeof parsed.statuses === "object" ? parsed.statuses : {};
    workspace.notes = parsed.notes && typeof parsed.notes === "object" ? parsed.notes : {};
    workspace.customOrder = Array.isArray(parsed.customOrder) ? parsed.customOrder : [];
    workspace.compare = Array.isArray(parsed.compare) ? parsed.compare : [];
    if (workspace.customOrder.length > 0) activateCustomSort();
    saveWorkspace("Backup restored");
    render();
  }

  /* ---------- Stats, Counts & CSV Export ---------- */

  function updateFilterCounts() {
    const activeCount = allHouses.filter((h) => getStatus(h.mls) !== "eliminated").length;
    const favCount = allHouses.filter((h) => getStatus(h.mls) === "favorite").length;
    const maybeCount = allHouses.filter((h) => getStatus(h.mls) === "maybe").length;
    const elimCount = allHouses.filter((h) => getStatus(h.mls) === "eliminated").length;
    const notesCount = allHouses.filter((h) => getNote(h.mls).trim().length > 0).length;

    const setTxt = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.textContent = String(val);
    };

    setTxt("stat-active", activeCount);
    setTxt("stat-favorites", favCount);
    setTxt("stat-eliminated", elimCount);
    setTxt("tab-shortlist-count", activeCount);
    setTxt("count-active", activeCount);
    setTxt("count-favorite", favCount);
    setTxt("count-maybe", maybeCount);
    setTxt("count-eliminated", elimCount);
    setTxt("count-notes", notesCount);

    const activeHomes = allHouses.filter((h) => getStatus(h.mls) !== "eliminated");
    const poolForLowest = activeHomes.length ? activeHomes : allHouses;
    if (poolForLowest.length) {
      const lowestPmt = Math.min(...poolForLowest.map((h) => getActivePayment(h).total));
      setTxt("stat-lowest", `${fmtMoney(lowestPmt)}/mo`);
    }

    const resetRankBtn = document.getElementById("reset-rank-btn");
    if (resetRankBtn) {
      resetRankBtn.classList.toggle("hidden", workspace.customOrder.length === 0);
    }
  }

  function updateFormulaBar() {
    const downPctStr = Math.round(state.downPct * 100) + "%";
    const ltvStr = Math.round((1 - state.downPct) * 100) + "% LTV";
    const pmiStr =
      state.downPct >= 0.2
        ? "No PMI"
        : `+ ${(pmiRateForDown(state.downPct) * 100).toFixed(2)}% PMI`;
    const basisStr = state.basis === "target" ? "Target Offer Midpoint" : "Current Ask Price";
    document.getElementById("formula-text").textContent =
      `${basisStr} \u2022 ${downPctStr} down (${ltvStr}), 6.85% 30-yr fixed ${pmiStr} + verified tax + est. KC insurance (0.48%/yr) + HOA.`;
  }

  function updateCompareTray() {
    const count = workspace.compare.length;
    const tray = document.getElementById("compare-tray");
    if (count > 0) {
      tray.classList.remove("hidden");
      document.getElementById("compare-tray-label").textContent =
        `${count} ${count === 1 ? "home" : "homes"} selected`;
    } else {
      tray.classList.add("hidden");
    }
  }

  function setActiveFilter(filterName) {
    state.filter = filterName;
    document.querySelectorAll("#filter-pills .filter-pill").forEach((p) => {
      p.classList.toggle("active", p.getAttribute("data-filter") === filterName);
    });
    if (state.tab !== "shortlist") switchTab("shortlist");
    render();
  }

  function switchTab(tabName) {
    state.tab = tabName === "docs" ? "docs" : "shortlist";
    const isDocs = state.tab === "docs";
    document.getElementById("tab-shortlist").classList.toggle("active", !isDocs);
    document.getElementById("tab-docs").classList.toggle("active", isDocs);
    document.getElementById("controls-panel").classList.toggle("hidden", isDocs);
    document.getElementById("shortlist-section").classList.toggle("hidden", isDocs);
    document.getElementById("docs-library").classList.toggle("hidden", !isDocs);
    if (isDocs) {
      window.location.hash = "docs";
    } else if (window.location.hash === "#docs") {
      history.replaceState(null, "", window.location.pathname + window.location.search);
    }
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function exportCsv(list) {
    const downLabel = Math.round(state.downPct * 100) + "%";
    const cols = [
      "My Rank",
      "Original Rank",
      "My Status",
      "My Notes",
      "Value Score",
      "Audit Level",
      "Forensic Grade",
      "Nickname",
      "Address",
      "MLS",
      "Area / Schools",
      "Drive (min)",
      "Lot",
      "Sq Ft",
      "Beds",
      "Baths",
      "Year",
      "Ask",
      "$/SqFt",
      "Target Low",
      "Target High",
      "FMV Range",
      "Walk-Away Ceiling",
      `Est Pmt @ ${downLabel} Down (Ask)`,
      `Est Pmt @ ${downLabel} Down (Target)`,
      "Annual Tax",
      "Monthly HOA",
      "Fenced Yard",
      "Pros",
      "Cons",
      "PDF Report",
      "Link",
    ];
    const csvEsc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const rows = list.map((h) => {
      const d = h.details || {};
      const v = d.valuation || {};
      const pAsk = calcPayment(h.ask, h.annual_tax, h.monthly_hoa, state.downPct).total;
      const pTgt = calcPayment(targetMid(h), h.annual_tax, h.monthly_hoa, state.downPct).total;
      return [
        getMyRank(h),
        h.rank,
        statusLabelText(getStatus(h.mls)),
        getNote(h.mls),
        h.value_score,
        d.audit_level || "",
        d.forensic_grade || "",
        h.nickname,
        h.address,
        h.mls,
        h.area,
        h.drive_min,
        h.lot,
        h.sqft,
        h.beds,
        h.baths,
        h.year,
        h.ask,
        h.psf,
        h.target_low,
        h.target_high,
        v.fmv_range || "",
        v.walk_away || "",
        pAsk,
        pTgt,
        h.annual_tax,
        h.monthly_hoa,
        h.fenced,
        h.pros.join(" | "),
        h.cons.join(" | "),
        d.pdf_file ? docHref(d.pdf_file) : "",
        h.url,
      ]
        .map(csvEsc)
        .join(",");
    });
    const csv = [cols.map(csvEsc).join(","), ...rows].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "kc_metro_house_shortlist_curated.csv";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  /* ---------- Main Render & Event Binding ---------- */

  function render() {
    updateFilterCounts();
    updateFormulaBar();
    updateCompareTray();

    const list = filterAndSort();
    document.getElementById("results-count").textContent =
      `Showing ${list.length} of ${allHouses.length} homes`;
    const presCountEl = document.getElementById("present-count");
    if (presCountEl) presCountEl.textContent = `(${list.length})`;

    const container = document.getElementById("listings-container");
    if (list.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <p style="font-weight:700;font-size:15px;margin:0 0 6px;">No houses match this view.</p>
          <p style="margin:0 0 12px;">Try clearing your search or switching back to <strong>Active</strong> or <strong>All 30</strong>.</p>
          <button type="button" class="btn-primary" id="empty-reset-btn">Show All Active Homes</button>
        </div>
      `;
      const resetBtn = document.getElementById("empty-reset-btn");
      if (resetBtn) {
        resetBtn.addEventListener("click", () => {
          state.search = "";
          document.getElementById("search-input").value = "";
          setActiveFilter("active");
        });
      }
      return;
    }

    container.innerHTML = state.view === "table" ? renderTable(list) : renderCards(list);

    // Inline tile photo carousel prev / next / thumbs
    container.querySelectorAll("[data-tile-prev]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const mls = btn.getAttribute("data-tile-prev");
        updateTilePhoto(mls, (state.tilePhotoIdx[mls] || 0) - 1);
      });
    });
    container.querySelectorAll("[data-tile-next]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const mls = btn.getAttribute("data-tile-next");
        updateTilePhoto(mls, (state.tilePhotoIdx[mls] || 0) + 1);
      });
    });
    bindTileThumbEvents(container);

    // Triage status buttons
    container.querySelectorAll("[data-set-status]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        setStatus(btn.getAttribute("data-set-status"), btn.getAttribute("data-status"));
      });
    });

    // Re-rank buttons & jump-to-rank
    container.querySelectorAll("[data-move-rank]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        moveHouseRank(btn.getAttribute("data-move-rank"), parseInt(btn.getAttribute("data-delta"), 10));
      });
    });
    container.querySelectorAll("[data-jump-rank]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        promptJumpRank(btn.getAttribute("data-jump-rank"));
      });
    });

    // Compare toggles
    container.querySelectorAll("[data-compare]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        toggleCompare(btn.getAttribute("data-compare"));
      });
    });

    // Present individual house button
    container.querySelectorAll("[data-present-house]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const mls = btn.getAttribute("data-present-house");
        openPresentation({ deckMode: "current", startMls: mls });
      });
    });

    // Inline personal note inputs (auto-save without re-rendering full DOM)
    container.querySelectorAll("[data-note-input]").forEach((textarea) => {
      textarea.addEventListener("click", (e) => e.stopPropagation());
      textarea.addEventListener("focus", () => {
        textarea.closest(".tile-note-panel")?.classList.remove("empty-note");
        if (textarea.rows < 2) textarea.rows = 2;
      });
      textarea.addEventListener("input", () => {
        const mls = textarea.getAttribute("data-note-input");
        setNote(mls, textarea.value);
      });
      textarea.addEventListener("blur", () => {
        if (!textarea.value.trim()) {
          textarea.closest(".tile-note-panel")?.classList.add("empty-note");
          textarea.rows = 1;
        }
      });
    });

    // Drag-and-drop custom re-ranking
    container.querySelectorAll("[data-card-mls]").forEach((el) => {
      el.addEventListener("dragstart", (e) => {
        if (e.target.closest("textarea, input, button, a")) {
          e.preventDefault();
          return;
        }
        dragSourceMls = el.getAttribute("data-card-mls");
        el.classList.add("is-dragging");
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", dragSourceMls);
        }
      });
      el.addEventListener("dragend", () => {
        el.classList.remove("is-dragging");
        container.querySelectorAll(".drag-over").forEach((x) => x.classList.remove("drag-over"));
        dragSourceMls = null;
      });
      el.addEventListener("dragover", (e) => {
        if (!dragSourceMls) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
        if (el.getAttribute("data-card-mls") !== dragSourceMls) {
          el.classList.add("drag-over");
        }
      });
      el.addEventListener("dragleave", () => {
        el.classList.remove("drag-over");
      });
      el.addEventListener("drop", (e) => {
        e.preventDefault();
        el.classList.remove("drag-over");
        const targetMls = el.getAttribute("data-card-mls");
        if (dragSourceMls && targetMls && dragSourceMls !== targetMls) {
          reorderByDrop(dragSourceMls, targetMls);
        }
      });
    });

    // Deep-dive modal triggers
    container.querySelectorAll("[data-open-house]").forEach((el) => {
      el.addEventListener("click", (e) => {
        if (
          e.target.closest("a") ||
          e.target.closest("button:not([data-open-house])") ||
          e.target.closest("textarea")
        ) {
          return;
        }
        e.stopPropagation();
        const mls = el.getAttribute("data-open-house");
        openHouseModal(mls, state.tilePhotoIdx[mls] || 0);
      });
    });
  }

  /* ---------- Global Control Wiring ---------- */

  function bindControls() {
    document.getElementById("tab-shortlist").addEventListener("click", () => switchTab("shortlist"));
    document.getElementById("tab-docs").addEventListener("click", () => switchTab("docs"));
    document.getElementById("jump-to-docs-btn").addEventListener("click", () => switchTab("docs"));
    document.getElementById("back-to-shortlist-btn").addEventListener("click", () => switchTab("shortlist"));

    const bindChipJump = (id, fn) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener("click", fn);
      el.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          fn();
        }
      });
    };

    bindChipJump("stat-docs-jump", () => switchTab("docs"));
    bindChipJump("stat-active-jump", () => setActiveFilter("active"));
    bindChipJump("stat-fav-jump", () => setActiveFilter("favorite"));
    bindChipJump("stat-elim-jump", () => setActiveFilter("eliminated"));

    // Launch Presentation Mode buttons
    document.getElementById("hero-present-btn").addEventListener("click", () => {
      openPresentation({ deckMode: "current" });
    });
    document.getElementById("bar-present-btn").addEventListener("click", () => {
      openPresentation({ deckMode: "current" });
    });
    document.getElementById("modal-present-btn").addEventListener("click", () => {
      const mls = state.modalMls;
      closeHouseModal();
      openPresentation({ deckMode: "current", startMls: mls });
    });

    // Search, finance, sort controls
    document.getElementById("search-input").addEventListener("input", (e) => {
      state.search = e.target.value;
      render();
    });
    document.getElementById("down-select").addEventListener("change", (e) => {
      state.downPct = parseFloat(e.target.value);
      render();
    });
    document.getElementById("basis-select").addEventListener("change", (e) => {
      state.basis = e.target.value;
      render();
    });

    const sortSel = document.getElementById("sort-select");
    sortSel.value = state.sort;
    sortSel.addEventListener("change", (e) => {
      state.sort = e.target.value;
      render();
    });

    const tableBtn = document.getElementById("view-table-btn");
    const cardsBtn = document.getElementById("view-cards-btn");
    const syncViewButtons = () => {
      tableBtn.classList.toggle("active", state.view === "table");
      cardsBtn.classList.toggle("active", state.view === "cards");
    };
    syncViewButtons();

    tableBtn.addEventListener("click", () => {
      state.view = "table";
      syncViewButtons();
      render();
    });
    cardsBtn.addEventListener("click", () => {
      state.view = "cards";
      syncViewButtons();
      render();
    });

    document.querySelectorAll("#filter-pills .filter-pill").forEach((pill) => {
      pill.addEventListener("click", () => {
        setActiveFilter(pill.getAttribute("data-filter"));
      });
    });

    document.getElementById("reset-rank-btn").addEventListener("click", () => {
      if (!window.confirm("Reset your custom ranking back to the default Value Score order?")) return;
      workspace.customOrder = [];
      state.sort = "score_desc";
      sortSel.value = "score_desc";
      saveWorkspace("Rank reset");
      render();
    });

    document.getElementById("export-csv-btn").addEventListener("click", () => {
      exportCsv(filterAndSort());
    });

    // Compare tray
    document.getElementById("open-compare-btn").addEventListener("click", openCompareModal);
    document.getElementById("present-compare-btn").addEventListener("click", () => {
      if (workspace.compare.length > 0) {
        openPresentation({ customMlsList: [...workspace.compare] });
      }
    });
    document.getElementById("clear-compare-btn").addEventListener("click", () => {
      workspace.compare = [];
      saveWorkspace("Compare cleared");
      render();
    });

    // Toast undo button
    document.getElementById("toast-undo-btn").addEventListener("click", () => {
      if (typeof lastUndoAction === "function") {
        lastUndoAction();
        lastUndoAction = null;
      }
      document.getElementById("toast-banner").classList.add("hidden");
    });

    // Modals close handlers
    const compareModal = document.getElementById("compare-modal");
    document.getElementById("close-compare-btn").addEventListener("click", () => compareModal.classList.add("hidden"));
    compareModal.addEventListener("click", (e) => {
      if (e.target === compareModal) compareModal.classList.add("hidden");
    });

    const houseModal = document.getElementById("house-modal");
    document.getElementById("close-house-btn").addEventListener("click", closeHouseModal);
    houseModal.addEventListener("click", (e) => {
      if (e.target === houseModal) closeHouseModal();
    });

    // Sync / Backup modal
    const syncModal = document.getElementById("sync-modal");
    document.getElementById("open-sync-btn").addEventListener("click", openSyncModal);
    document.getElementById("close-sync-btn").addEventListener("click", () => syncModal.classList.add("hidden"));
    syncModal.addEventListener("click", (e) => {
      if (e.target === syncModal) syncModal.classList.add("hidden");
    });

    document.getElementById("download-state-btn").addEventListener("click", () => {
      const blob = new Blob([exportWorkspacePayload()], { type: "application/json;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "kc_house_shortlist_notes_backup.json";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      document.getElementById("sync-feedback").textContent = "Backup JSON downloaded \u2713";
    });

    document.getElementById("copy-state-btn").addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(exportWorkspacePayload());
        document.getElementById("sync-feedback").textContent = "Sync code copied to clipboard \u2713";
      } catch {
        document.getElementById("sync-paste-input").value = exportWorkspacePayload();
        document.getElementById("sync-feedback").textContent = "Backup placed in box below — select & copy it.";
      }
    });

    document.getElementById("import-state-file").addEventListener("change", async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      try {
        const text = await file.text();
        importWorkspacePayload(text);
        openSyncModal();
        document.getElementById("sync-feedback").textContent = "Backup imported successfully \u2713";
      } catch (err) {
        document.getElementById("sync-feedback").textContent = `Import error: ${err.message}`;
      }
      e.target.value = "";
    });

    document.getElementById("restore-paste-btn").addEventListener("click", () => {
      const raw = document.getElementById("sync-paste-input").value.trim();
      if (!raw) return;
      try {
        importWorkspacePayload(raw);
        openSyncModal();
        document.getElementById("sync-feedback").textContent = "Backup restored successfully \u2713";
      } catch (err) {
        document.getElementById("sync-feedback").textContent = `Invalid JSON: ${err.message}`;
      }
    });

    document.getElementById("reset-all-user-data-btn").addEventListener("click", () => {
      if (!window.confirm("Erase ALL your personal notes, favorites, eliminations, and custom rankings?")) return;
      workspace.statuses = {};
      workspace.notes = {};
      workspace.customOrder = [];
      workspace.compare = [];
      state.sort = "score_desc";
      sortSel.value = "score_desc";
      saveWorkspace("Cleared");
      render();
      openSyncModal();
      document.getElementById("sync-feedback").textContent = "All personal data reset.";
    });

    // Presentation Mode Controls
    document.getElementById("pres-exit-btn").addEventListener("click", closePresentation);
    const mobileExitBtn = document.getElementById("pres-exit-btn-mobile");
    if (mobileExitBtn) mobileExitBtn.addEventListener("click", closePresentation);

    const optionsToggle = document.getElementById("pres-options-toggle");
    const presTopbar = document.getElementById("pres-topbar");
    if (optionsToggle && presTopbar) {
      optionsToggle.addEventListener("click", () => {
        const isOpen = presTopbar.classList.toggle("options-open");
        optionsToggle.setAttribute("aria-expanded", isOpen ? "true" : "false");
        optionsToggle.classList.toggle("active", isOpen);
      });
    }

    const scrollPresToTop = () => {
      const stageEl = document.getElementById("pres-stage");
      const infoEl = document.getElementById("pres-info-pane");
      if (stageEl) stageEl.scrollTo({ top: 0, behavior: "smooth" });
      if (infoEl) infoEl.scrollTo({ top: 0, behavior: "smooth" });
    };

    const slideCounterBtn = document.getElementById("pres-slide-counter");
    if (slideCounterBtn) slideCounterBtn.addEventListener("click", scrollPresToTop);

    const scrollTopBtn = document.getElementById("pres-scroll-top-btn");
    if (scrollTopBtn) scrollTopBtn.addEventListener("click", scrollPresToTop);

    const presStageEl = document.getElementById("pres-stage");
    if (presStageEl && scrollTopBtn) {
      presStageEl.addEventListener(
        "scroll",
        () => {
          scrollTopBtn.classList.toggle("hidden", presStageEl.scrollTop < 180);
        },
        { passive: true }
      );
    }

    // Horizontal touch swipe on Presentation photo carousel (leaves vertical scroll native)
    const photoViewport = document.getElementById("pres-photo-viewport");
    if (photoViewport) {
      let touchStartX = 0;
      let touchStartY = 0;
      photoViewport.addEventListener(
        "touchstart",
        (e) => {
          if (e.touches.length !== 1) return;
          touchStartX = e.touches[0].clientX;
          touchStartY = e.touches[0].clientY;
        },
        { passive: true }
      );
      photoViewport.addEventListener(
        "touchend",
        (e) => {
          if (!e.changedTouches.length) return;
          const dx = e.changedTouches[0].clientX - touchStartX;
          const dy = e.changedTouches[0].clientY - touchStartY;
          if (Math.abs(dx) >= 44 && Math.abs(dx) > Math.abs(dy) * 1.25) {
            stepPresPhoto(dx < 0 ? 1 : -1);
          }
        },
        { passive: true }
      );
    }

    document.getElementById("pres-photo-prev").addEventListener("click", () => stepPresPhoto(-1));
    document.getElementById("pres-photo-next").addEventListener("click", () => stepPresPhoto(1));
    document.getElementById("pres-prev-house-btn").addEventListener("click", () => stepPresHouse(-1));
    document.getElementById("pres-next-house-btn").addEventListener("click", () => stepPresHouse(1));
    document.getElementById("pres-autoplay-btn").addEventListener("click", togglePresAutoplay);

    document.getElementById("pres-fit-btn").addEventListener("click", () => {
      pres.fitCover = !pres.fitCover;
      document.getElementById("pres-fit-label").textContent = pres.fitCover ? "Fit: Fill Crop" : "Fit: Full Photo";
      document.getElementById("pres-photo-viewport").classList.toggle("fit-cover", pres.fitCover);
    });

    document.getElementById("pres-fullscreen-btn").addEventListener("click", () => {
      const overlay = document.getElementById("presentation-overlay");
      if (!document.fullscreenElement) {
        overlay.requestFullscreen?.().catch(() => {});
      } else {
        document.exitFullscreen?.().catch(() => {});
      }
    });

    document.getElementById("pres-deck-select").addEventListener("change", (e) => {
      const mode = e.target.value;
      const newDeck = buildPresentationDeck(mode);
      if (!newDeck.length) {
        showToast("No homes in that category yet.");
        e.target.value = pres.deckMode;
        return;
      }
      pres.deckMode = mode;
      pres.deckMls = newDeck;
      pres.houseIdx = 0;
      pres.photoIdx = 0;
      if (presTopbar) presTopbar.classList.remove("options-open");
      if (optionsToggle) {
        optionsToggle.setAttribute("aria-expanded", "false");
        optionsToggle.classList.remove("active");
      }
      renderPresentationSlide({ resetScroll: true });
    });

    document.getElementById("pres-jump-select").addEventListener("change", (e) => {
      const idx = parseInt(e.target.value, 10);
      if (Number.isFinite(idx) && idx >= 0 && idx < pres.deckMls.length) {
        pres.houseIdx = idx;
        pres.photoIdx = 0;
        renderPresentationSlide({ resetScroll: true });
      }
    });

    // Keyboard shortcuts
    document.addEventListener("keydown", (e) => {
      const isTyping =
        e.target &&
        (e.target.tagName === "TEXTAREA" ||
          e.target.tagName === "INPUT" ||
          e.target.tagName === "SELECT" ||
          e.target.isContentEditable);

      if (e.key === "Escape") {
        if (!houseModal.classList.contains("hidden")) {
          closeHouseModal();
          return;
        }
        if (!compareModal.classList.contains("hidden")) {
          compareModal.classList.add("hidden");
          return;
        }
        if (!syncModal.classList.contains("hidden")) {
          syncModal.classList.add("hidden");
          return;
        }
        if (pres.open) {
          closePresentation();
        }
        return;
      }

      if (isTyping) return;

      // Deep-dive modal photo arrow support
      if (!houseModal.classList.contains("hidden")) {
        if (e.key === "ArrowRight") {
          document.getElementById("hm-next-photo")?.click();
          return;
        }
        if (e.key === "ArrowLeft") {
          document.getElementById("hm-prev-photo")?.click();
          return;
        }
      }

      // Presentation Mode shortcuts
      if (pres.open) {
        const curMls = pres.deckMls[pres.houseIdx];
        if (e.key === "ArrowRight" && !e.shiftKey) {
          e.preventDefault();
          stepPresPhoto(1);
        } else if (e.key === "ArrowLeft" && !e.shiftKey) {
          e.preventDefault();
          stepPresPhoto(-1);
        } else if (e.key === "n" || e.key === "N" || e.key === "PageDown" || (e.key === "ArrowRight" && e.shiftKey)) {
          e.preventDefault();
          stepPresHouse(1);
        } else if (e.key === "p" || e.key === "P" || e.key === "PageUp" || (e.key === "ArrowLeft" && e.shiftKey)) {
          e.preventDefault();
          stepPresHouse(-1);
        } else if (e.key === "f" || e.key === "F") {
          e.preventDefault();
          setStatus(curMls, "favorite", { silent: true, skipModal: true });
        } else if (e.key === "m" || e.key === "M") {
          e.preventDefault();
          setStatus(curMls, "maybe", { silent: true, skipModal: true });
        } else if (e.key === "x" || e.key === "X") {
          e.preventDefault();
          setStatus(curMls, "eliminated", { silent: true, skipModal: true });
        }
      }
    });
  }

  /* ---------- Init ---------- */

  async function init() {
    bindControls();
    if (state.tab === "docs") {
      switchTab("docs");
    }
    try {
      if (window.INLINE_DATA && window.INLINE_DOCS) {
        allHouses = window.INLINE_DATA;
        docsCatalog = window.INLINE_DOCS;
      } else {
        const [housesRes, docsRes] = await Promise.all([fetch("data.json"), fetch("docs.json")]);
        if (!housesRes.ok) throw new Error("Failed to load data.json");
        if (!docsRes.ok) throw new Error("Failed to load docs.json");
        allHouses = await housesRes.json();
        docsCatalog = await docsRes.json();
      }
      render();
      renderDocsLibrary();
    } catch (err) {
      document.getElementById("listings-container").innerHTML = `
        <div class="empty-state">
          <p style="font-weight:700;color:var(--con-text);">Unable to load listing dataset.</p>
          <p>${escapeHtml(err.message)}</p>
        </div>
      `;
    }
  }

  init();
})();
