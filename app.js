(() => {
  const RATE = 0.0685;
  const STORAGE_KEY = "kc_house_shortlist_stars_v1";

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
  let state = {
    tab: window.location.hash === "#docs" ? "docs" : "shortlist",
    search: "",
    filter: "all",
    sort: "score_desc",
    downPct: 0.05,
    basis: "ask",
    view: window.innerWidth < 960 ? "cards" : "table",
    starred: loadStars(),
  };

  function docHref(rel) {
    if (!rel) return "#";
    // Standalone preview can set window.DOCS_BASE_URL to absolute GitHub Pages URL
    const base = window.DOCS_BASE_URL || "";
    return base ? `${base}${rel}` : rel;
  }

  function loadStars() {
    try {
      const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
      return new Set(Array.isArray(parsed) ? parsed : []);
    } catch {
      return new Set();
    }
  }

  function saveStars() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify([...state.starred]));
    } catch {
      // Ignore storage quota errors
    }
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

  function filterAndSort() {
    const q = state.search.trim().toLowerCase();

    let list = allHouses.filter((h) => {
      if (state.filter === "pdf" && !(h.details && h.details.pdf_file)) return false;
      if (state.filter === "safe" && !SAFE_BET_MLS.has(h.mls)) return false;
      if (state.filter === "fenced" && fenceStatus(h) !== "yes") return false;
      if (state.filter === "bv" && !isBlueValley(h)) return false;
      if (state.filter === "under3600" && getActivePayment(h).total > 3600) return false;
      if (state.filter === "commute10" && h.drive_min > 10) return false;
      if (state.filter === "pool" && !hasPool(h)) return false;
      if (state.filter === "nohoa" && h.monthly_hoa > 0) return false;
      if (state.filter === "starred" && !state.starred.has(h.mls)) return false;

      if (q) {
        const d = h.details || {};
        const hay = [
          h.nickname,
          h.address,
          h.area,
          h.mls,
          h.fenced,
          h.category,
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

    list.sort((a, b) => {
      switch (state.sort) {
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

    return list;
  }

  function renderFenceBadge(h) {
    const status = fenceStatus(h);
    if (status === "yes") {
      return `<span class="badge badge-fence-yes">Fenced Yard &check;</span>`;
    }
    if ((h.fenced || "").toLowerCase().startsWith("partial")) {
      return `<span class="badge badge-fence-verify">Partial Fence</span>`;
    }
    if (status === "no") {
      return `<span class="badge badge-fence-no">Not Fenced</span>`;
    }
    return `<span class="badge badge-fence-verify">Verify Fence</span>`;
  }

  function renderPoolBadge(h) {
    const prosJoined = h.pros.join(" ").toLowerCase();
    if (prosJoined.includes("gunite pool")) {
      return `<span class="badge badge-pool">Private Pool</span>`;
    }
    if (prosJoined.includes("pool") || prosJoined.includes("2 pools")) {
      return `<span class="badge badge-pool">HOA Pool</span>`;
    }
    return "";
  }

  function starSvg(filled) {
    return filled
      ? `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="2"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`
      : `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>`;
  }

  function extLinkSvg() {
    return `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>`;
  }

  function renderTable(list) {
    const downLabel = Math.round(state.downPct * 100) + "% Down";
    const basisLabel = state.basis === "target" ? "Target Mid" : "Ask";
    const altLabel = state.basis === "target" ? "Ask" : "Target";

    const rows = list
      .map((h) => {
        const pmt = getActivePayment(h);
        const alt = getAltPayment(h);
        const starred = state.starred.has(h.mls);
        const hoaTxt = h.monthly_hoa > 0 ? `${fmtMoney(h.monthly_hoa)}/mo HOA` : "$0 HOA";
        const d = h.details || {};
        const hasPdf = Boolean(d.pdf_file);

        return `
          <tr class="${starred ? "row-starred" : ""}" data-open-house="${escapeHtml(h.mls)}">
            <td class="col-rank">
              <div class="rank-stack">
                <span class="rank-num num">#${h.rank}</span>
                <span class="score-badge num ${scoreClass(h.value_score)}" title="Composite Value + 5-Yr Resale Score">${h.value_score.toFixed(1)}</span>
                <button type="button" class="star-btn ${starred ? "active" : ""}" data-star="${escapeHtml(h.mls)}" aria-label="Star ${escapeHtml(h.address)}" title="${starred ? "Remove from shortlist" : "Add to shortlist"}">
                  ${starSvg(starred)}
                </button>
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
                ${h.status !== "Active" ? `<span class="badge badge-fence-verify">${escapeHtml(h.status)}</span>` : ""}
              </div>
              <div class="row-actions">
                <button type="button" class="mini-btn" data-open-house="${escapeHtml(h.mls)}">Deep Dive &amp; Facts &rarr;</button>
                ${
                  hasPdf
                    ? `<a class="mini-btn mini-btn-pdf" href="${escapeHtml(docHref(d.pdf_file))}" target="_blank" rel="noopener noreferrer" download>PDF (${escapeHtml(d.pdf_size)})</a>`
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
              <th class="col-rank">Rank / Score</th>
              <th>Nickname, Link &amp; Deep Dive</th>
              <th>Size, Lot &amp; Beds/Baths</th>
              <th>Ask &amp; Target</th>
              <th>Est. Pmt (${downLabel} &bull; ${basisLabel})</th>
              <th>Pros (Fence, Pool, Area)</th>
              <th>Cons (Fence, CapEx, Risks)</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;
  }

  function renderCards(list) {
    const downLabel = Math.round(state.downPct * 100) + "% Down";
    const altLabel = state.basis === "target" ? "Ask" : "Target";

    const cards = list
      .map((h) => {
        const pmt = getActivePayment(h);
        const alt = getAltPayment(h);
        const starred = state.starred.has(h.mls);
        const hoaTxt = h.monthly_hoa > 0 ? `${fmtMoney(h.monthly_hoa)}/mo HOA` : "$0 HOA";
        const d = h.details || {};
        const hasPdf = Boolean(d.pdf_file);

        return `
          <article class="house-card ${starred ? "card-starred" : ""}">
            <div class="card-top">
              <div class="card-header-row">
                <div class="card-rank-group">
                  <span class="rank-num num">#${h.rank}</span>
                  <span class="score-badge num ${scoreClass(h.value_score)}">Score ${h.value_score.toFixed(1)}</span>
                  ${hasPdf ? `<span class="badge badge-pdf">${d.pdf_pages}p PDF</span>` : ""}
                  <span class="badge badge-neutral">${h.drive_min} min</span>
                </div>
                <button type="button" class="star-btn ${starred ? "active" : ""}" data-star="${escapeHtml(h.mls)}" aria-label="Star ${escapeHtml(h.address)}">
                  ${starSvg(starred)}
                </button>
              </div>
              <button type="button" class="nickname-btn" data-open-house="${escapeHtml(h.mls)}">
                <span class="nickname">${escapeHtml(h.nickname)}</span>
              </button>
              <a class="address-link" href="${escapeHtml(h.url)}" target="_blank" rel="noopener noreferrer">
                ${escapeHtml(h.address)} ${extLinkSvg()}
              </a>
              <div class="prop-submeta">${escapeHtml(h.area)} &bull; MLS #${escapeHtml(h.mls)} &bull; Built ${h.year}</div>
              <div class="tag-row" style="margin-bottom:0;">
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

            <div class="card-body">
              <div>
                <h3 class="pc-section-title pros-title">Pros</h3>
                <ul class="bullet-list pros">
                  ${h.pros.map((p) => `<li>${escapeHtml(p)}</li>`).join("")}
                </ul>
              </div>
              <div>
                <h3 class="pc-section-title cons-title">Cons &amp; Watchouts</h3>
                <ul class="bullet-list cons">
                  ${h.cons.map((c) => `<li>${escapeHtml(c)}</li>`).join("")}
                </ul>
              </div>
            </div>

            <div class="card-footer">
              <button type="button" class="btn-primary" data-open-house="${escapeHtml(h.mls)}">Deep Dive &amp; Facts</button>
              <div class="card-footer-btns">
                ${
                  hasPdf
                    ? `<a class="btn-outline" href="${escapeHtml(docHref(d.pdf_file))}" target="_blank" rel="noopener noreferrer" download>PDF (${escapeHtml(d.pdf_size)})</a>`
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

  function openHouseModal(mls) {
    const h = allHouses.find((x) => x.mls === mls);
    if (!h) return;
    const d = h.details || {};
    const v = d.valuation || {};
    const pmt = getActivePayment(h);
    const downLabel = Math.round(state.downPct * 100) + "% Down";
    const basisLabel = state.basis === "target" ? "Target Mid" : "Ask";

    document.getElementById("house-modal-head").innerHTML = `
      <div class="card-rank-group">
        <span class="rank-num num">#${h.rank}</span>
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
    const questionsText = `Questions about ${h.address} (MLS #${h.mls}):\n` + questions.map((q, idx) => `${idx + 1}. ${q}`).join("\n");

    const relatedDocs = (d.related_docs || [])
      .map(
        (doc) => `<a class="btn-outline" href="${escapeHtml(docHref(doc.href))}" target="_blank" rel="noopener noreferrer">${doc.type === "pdf" ? "PDF: " : "Report: "}${escapeHtml(doc.title)} &rarr;</a>`
      )
      .join("");

    document.getElementById("house-modal-body").innerHTML = `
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

  function updateHeaderStats() {
    document.getElementById("stat-total").textContent = String(allHouses.length);
    const fencedCount = allHouses.filter((h) => fenceStatus(h) === "yes").length;
    document.getElementById("stat-fenced").textContent = `${fencedCount}/${allHouses.length}`;

    if (allHouses.length) {
      const lowestPmt = Math.min(...allHouses.map((h) => getActivePayment(h).total));
      document.getElementById("stat-lowest").textContent = `${fmtMoney(lowestPmt)}/mo`;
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
    const count = state.starred.size;
    document.getElementById("fav-count").textContent = String(count);
    const tray = document.getElementById("compare-tray");
    if (count > 0) {
      tray.classList.remove("hidden");
      document.getElementById("compare-tray-label").textContent =
        `${count} ${count === 1 ? "home" : "homes"} shortlisted`;
    } else {
      tray.classList.add("hidden");
    }
  }

  function openCompareModal() {
    const selected = allHouses.filter((h) => state.starred.has(h.mls)).slice(0, 4);
    if (selected.length === 0) return;

    const downLabel = Math.round(state.downPct * 100) + "% Down";
    const headers = selected
      .map(
        (h) => `
        <td style="min-width:210px;">
          <strong style="font-family:var(--font-serif);font-size:14px;display:block;margin-bottom:3px;">${escapeHtml(h.nickname)}</strong>
          <a href="${escapeHtml(h.url)}" target="_blank" rel="noopener noreferrer" style="font-weight:700;font-size:12.5px;">${escapeHtml(h.address)}</a>
        </td>`
      )
      .join("");

    const row = (label, fn) =>
      `<tr><th>${label}</th>${selected.map((h) => `<td class="num">${fn(h)}</td>`).join("")}</tr>`;

    document.getElementById("compare-modal-body").innerHTML = `
      <table class="compare-table">
        <tbody>
          <tr><th>Property</th>${headers}</tr>
          ${row("Value Score", (h) => `<span class="score-badge ${scoreClass(h.value_score)}">${h.value_score.toFixed(1)} (#${h.rank})</span>`)}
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

  function exportCsv(list) {
    const downLabel = Math.round(state.downPct * 100) + "%";
    const cols = [
      "Rank",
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
        h.rank,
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
    a.download = "kc_metro_house_shortlist_30_homes.csv";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function render() {
    updateHeaderStats();
    updateFormulaBar();
    updateCompareTray();

    const list = filterAndSort();
    document.getElementById("results-count").textContent =
      `Showing ${list.length} of ${allHouses.length} homes`;

    const container = document.getElementById("listings-container");
    if (list.length === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <p style="font-weight:700;font-size:15px;margin:0 0 6px;">No houses match your current filters.</p>
          <p style="margin:0;">Try clearing your search or switching back to <strong>All 30</strong>.</p>
        </div>
      `;
      return;
    }

    container.innerHTML = state.view === "table" ? renderTable(list) : renderCards(list);

    // Bind star toggles
    container.querySelectorAll("[data-star]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const mls = btn.getAttribute("data-star");
        if (state.starred.has(mls)) {
          state.starred.delete(mls);
        } else {
          state.starred.add(mls);
        }
        saveStars();
        render();
      });
    });

    // Bind row/card deep-dive modal triggers (ignore clicks on links or star buttons)
    container.querySelectorAll("[data-open-house]").forEach((el) => {
      el.addEventListener("click", (e) => {
        if (e.target.closest("a") || e.target.closest("[data-star]")) return;
        e.stopPropagation();
        openHouseModal(el.getAttribute("data-open-house"));
      });
    });
  }

  function bindControls() {
    document.getElementById("tab-shortlist").addEventListener("click", () => switchTab("shortlist"));
    document.getElementById("tab-docs").addEventListener("click", () => switchTab("docs"));
    document.getElementById("jump-to-docs-btn").addEventListener("click", () => switchTab("docs"));
    document.getElementById("back-to-shortlist-btn").addEventListener("click", () => switchTab("shortlist"));

    const statDocsJump = document.getElementById("stat-docs-jump");
    statDocsJump.addEventListener("click", () => switchTab("docs"));
    statDocsJump.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        switchTab("docs");
      }
    });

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

    document.getElementById("sort-select").addEventListener("change", (e) => {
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
        state.filter = pill.getAttribute("data-filter");
        document
          .querySelectorAll("#filter-pills .filter-pill")
          .forEach((p) => p.classList.toggle("active", p === pill));
        render();
      });
    });

    document.getElementById("export-csv-btn").addEventListener("click", () => {
      exportCsv(filterAndSort());
    });

    document.getElementById("open-compare-btn").addEventListener("click", openCompareModal);
    document.getElementById("clear-stars-btn").addEventListener("click", () => {
      state.starred.clear();
      saveStars();
      render();
    });

    const compareModal = document.getElementById("compare-modal");
    document.getElementById("close-compare-btn").addEventListener("click", () => {
      compareModal.classList.add("hidden");
    });
    compareModal.addEventListener("click", (e) => {
      if (e.target === compareModal) compareModal.classList.add("hidden");
    });

    const houseModal = document.getElementById("house-modal");
    document.getElementById("close-house-btn").addEventListener("click", () => {
      houseModal.classList.add("hidden");
    });
    houseModal.addEventListener("click", (e) => {
      if (e.target === houseModal) houseModal.classList.add("hidden");
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        compareModal.classList.add("hidden");
        houseModal.classList.add("hidden");
      }
    });
  }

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
