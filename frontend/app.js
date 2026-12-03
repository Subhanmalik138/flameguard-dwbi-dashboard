/* FlameGuard DWBI — live dashboard. Vanilla JS, no backend.
   Data comes straight from the public source repo on GitHub (raw URLs),
   so this page works on GitHub Pages with no server at all. */
"use strict";

var BASE = "https://raw.githubusercontent.com/mrpsyco815-cyber/FlameGuard-AI/main/data/";
var URLS = {
  manifest: BASE + "subhan_manifest.json",
  verified: BASE + "processed/subhan_verified_core.json",
  extended: BASE + "processed/subhan_extended_preliminary.json",
  register: BASE + "documentation/subhan_source_register.csv"
};

var DATA = { manifest: null, records: [], register: [] };

/* ---- same normalisation rules as warehouse/etl.py (documented there) ---- */
var EXP_RULES = [
  ["BASS-II", ["bass-ii", "bass ii"]], ["BASS", ["bass"]],
  ["SAFFIRE-VI", ["saffire-vi", "saffire vi"]],
  ["SAFFIRE-IV/V", ["saffire-iv", "saffire iv", "saffire-v", "saffire v"]],
  ["SAFFIRE-I", ["saffire-i", "saffire i"]], ["SAFFIRE", ["saffire"]],
  ["SoFIE-GEL", ["sofie-gel", "sofie gel", "gel"]],
  ["FLEX", ["flex"]], ["SPICE", ["spice"]], ["SAME", ["same"]],
  ["SLICE", ["slice"]], ["ACME", ["acme"]]
];
function canonicalExperiment(raw) {
  if (!raw) return "Other / not classified";
  var low = String(raw).toLowerCase();
  for (var i = 0; i < EXP_RULES.length; i++) {
    for (var j = 0; j < EXP_RULES[i][1].length; j++) {
      if (low.indexOf(EXP_RULES[i][1][j]) !== -1) return EXP_RULES[i][0];
    }
  }
  return "Other / not classified";
}
function materialFamily(rec) {
  var text = [rec.fuel, rec.comparison_keys, rec.title].filter(Boolean).join(" ").toLowerCase();
  if (text.indexOf("pmma") !== -1) return "PMMA";
  if (/sibal|cotton|fabric|jersey/.test(text)) return "SIBAL / fabric";
  if (/methanol|heptane|droplet/.test(text)) return "Droplet fuels";
  if (/gas-jet|gas jet|ethylene|propane|propylene/.test(text)) return "Gas-jet fuels";
  if (/cellulose|kapton|teflon|silicone/.test(text)) return "Cellulose / polymers";
  return "Other / not stated";
}
function statusBadge(status) {
  if (status === "verified_from_opened_pdf")
    return '<span class="badge verified">Verified</span>';
  if (status === "psi_record_verified")
    return '<span class="badge psi">PSI verified</span>';
  return '<span class="badge prelim">Preliminary</span>';
}
function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
  });
}
/* Minimal CSV parser: handles quoted fields with commas and newlines. */
function parseCSV(text) {
  var rows = [], row = [], field = "", inQ = false;
  for (var i = 0; i < text.length; i++) {
    var c = text[i];
    if (inQ) {
      if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else inQ = false; }
      else field += c;
    } else if (c === '"') inQ = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n") { row.push(field); field = ""; rows.push(row); row = []; }
    else if (c !== "\r") field += c;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows;
}
function groupBy(items, keyFn) {
  var m = {};
  items.forEach(function (it) { var k = keyFn(it); m[k] = (m[k] || 0) + 1; });
  return Object.keys(m).map(function (k) { return { name: k, count: m[k] }; })
    .sort(function (a, b) { return b.count - a.count; });
}
function barChart(el, groups, max) {
  el.innerHTML = groups.map(function (g) {
    var w = max ? Math.round(100 * g.count / max) : 0;
    return '<div class="bar-row"><span class="name">' + esc(g.name) + '</span>' +
      '<span class="bar"><i style="width:' + w + '%"></i></span>' +
      '<span class="cnt">' + g.count + '</span></div>';
  }).join("") || '<p class="muted">No data.</p>';
}
function oxygenBand(rec) {
  if (rec.oxygen_min == null) return "not stated";
  if (rec.oxygen_min < 14) return "< 14% O2";
  if (rec.oxygen_min < 16) return "14-16% O2";
  if (rec.oxygen_min < 18) return "16-18% O2";
  if (rec.oxygen_min < 21) return "18-21% O2";
  return ">= 21% O2";
}
/* Oxygen % only when anchored to O2 in the text (same rule as etl.py). */
var O2_RE = /(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)\s*%\s*(?:O2|oxygen)|(\d+(?:\.\d+)?)\s*%\s*(?:O2|oxygen)|(?:O2|oxygen)\s*(?:=|:|at|around|of|is)?\s*(\d+(?:\.\d+)?)\s*%|(?:O2|oxygen)[^0-9%]{0,25}?(\d+(?:\.\d+)?)\s*%\s*(?:-|to|–)\s*(\d+(?:\.\d+)?)\s*%/g;
function parseOxygen(text) {
  if (!text) return [null, null];
  var nums = [], m; O2_RE.lastIndex = 0;
  while ((m = O2_RE.exec(text)) !== null) {
    for (var i = 1; i < m.length; i++) if (m[i] != null) nums.push(parseFloat(m[i]));
  }
  return nums.length ? [Math.min.apply(null, nums), Math.max.apply(null, nums)] : [null, null];
}
function ckSegment(ck, key) {
  if (!ck) return null;
  var parts = String(ck).split(";");
  for (var i = 0; i < parts.length; i++) {
    var p = parts[i].trim();
    if (p.toLowerCase().indexOf(key.toLowerCase() + " =") === 0 ||
        p.toLowerCase().indexOf(key.toLowerCase() + "=") === 0) {
      var v = p.split("=").slice(1).join("=").trim();
      return v || null;
    }
  }
  return null;
}

function normalise(rec, kind) {
  var ec = rec.experiment_conditions || {};
  var ck = typeof rec.comparison_keys === "string" ? rec.comparison_keys
    : (rec.comparison_keys ? JSON.stringify(rec.comparison_keys) : null);
  var o2text = kind === "verified_core" ? ec.oxygen : ckSegment(ck, "oxygen");
  var o2 = parseOxygen(o2text);
  var fuel = kind === "verified_core" ? ec.fuel_or_material : ckSegment(ck, "fuel");
  return {
    study_id: rec.study_id, title: rec.title, kind: kind,
    experiment: canonicalExperiment(rec.investigation),
    material: materialFamily({ fuel: fuel, comparison_keys: ck, title: rec.title }),
    status: rec.verification_status || "unknown",
    summary: rec.plain_summary || "",
    passages: (rec.evidence_passages || []).length,
    missing: (rec.missing_fields || []).length,
    oxygen_min: o2[0], oxygen_max: o2[1],
    source_file: rec.source_file || null
  };
}

/* ---- render ---- */
function renderDashboard() {
  var m = DATA.manifest, counts = (m && m.counts) || {};
  var verified = DATA.records.filter(function (r) { return r.status === "verified_from_opened_pdf"; }).length;
  var prelim = DATA.records.filter(function (r) { return r.status === "preliminary"; }).length;
  var psi = DATA.records.filter(function (r) { return r.status === "psi_record_verified"; }).length;
  var exps = new Set(DATA.records.map(function (r) { return r.experiment; })).size;
  document.getElementById("kpis").innerHTML =
    kpi(verified, "Verified records", "from opened PDFs") +
    kpi(prelim, "Preliminary records", "summary-level, not verified") +
    kpi(psi, "PSI-verified records", "record-level PSI check") +
    kpi(exps, "Experiments", "canonical groups") +
    kpi(counts.verified_core_passages || 0, "Evidence passages", "in verified core") +
    kpi(DATA.register.length, "Source register rows", "lineage");
  var byExp = groupBy(DATA.records, function (r) { return r.experiment; });
  barChart(document.getElementById("dash-by-exp"), byExp, byExp.length ? byExp[0].count : 0);
}
function kpi(num, lbl, sub) {
  return '<div class="kpi"><div class="num">' + num + '</div><div class="lbl">' + esc(lbl) +
    '</div><div class="sub">' + esc(sub) + '</div></div>';
}
function renderExplorer() {
  var expSel = document.getElementById("f-exp"),
      matSel = document.getElementById("f-mat"),
      stSel = document.getElementById("f-status"),
      q = document.getElementById("f-q").value.trim().toLowerCase();
  var list = DATA.records.filter(function (r) {
    if (expSel.value && r.experiment !== expSel.value) return false;
    if (matSel.value && r.material !== matSel.value) return false;
    if (stSel.value && r.status !== stSel.value) return false;
    if (q && (r.title + " " + r.study_id).toLowerCase().indexOf(q) === -1) return false;
    return true;
  });
  document.getElementById("exp-count").textContent =
    list.length + " of " + DATA.records.length + " records";
  document.getElementById("exp-list").innerHTML = list.slice(0, 100).map(function (r) {
    var o2 = r.oxygen_min != null
      ? "O₂ " + r.oxygen_min + (r.oxygen_max !== r.oxygen_min ? "–" + r.oxygen_max : "") + "% (from text)"
      : "O₂ not stated";
    return '<div class="rec"><h3>' + esc(r.title || r.study_id) + '</h3>' +
      '<div class="meta">' + esc(r.study_id) + " · " + esc(r.experiment) + " · " + esc(r.material) +
      " · " + o2 + " · " + r.passages + " passages · " + r.missing + " missing fields</div>" +
      statusBadge(r.status) + " <span class='muted'>" + esc(r.kind === "verified_core" ? "verified core" : "extended set") + "</span>" +
      (r.summary ? "<p>" + esc(r.summary) + "</p>" : "") + "</div>";
  }).join("") || '<p class="muted">No records match the filters.</p>';
}
function renderOlap() {
  var byExp = groupBy(DATA.records, function (r) { return r.experiment; });
  barChart(document.getElementById("olap-exp"), byExp, byExp.length ? byExp[0].count : 0);
  var byMat = groupBy(DATA.records, function (r) { return r.material; });
  barChart(document.getElementById("olap-mat"), byMat, byMat.length ? byMat[0].count : 0);
  var byO2 = groupBy(DATA.records, oxygenBand);
  barChart(document.getElementById("olap-o2"), byO2, byO2.length ? byO2[0].count : 0);
}
function renderQuality() {
  var total = DATA.records.length;
  var withMissing = DATA.records.filter(function (r) { return r.missing > 0; }).length;
  var withO2 = DATA.records.filter(function (r) { return r.oxygen_min != null; }).length;
  var passages = DATA.records.reduce(function (a, r) { return a + r.passages; }, 0);
  document.getElementById("quality-kpis").innerHTML =
    kpi(total, "Total facts", "10 verified + 176 extended") +
    kpi(withMissing, "With missing fields", Math.round(100 * withMissing / total) + "% of records") +
    kpi(withO2, "With oxygen range", "only where source states a %") +
    kpi(passages, "Evidence passages", "68 in verified core");
  var byExp = {};
  DATA.records.forEach(function (r) {
    byExp[r.experiment] = byExp[r.experiment] || { n: 0, miss: 0 };
    byExp[r.experiment].n++; byExp[r.experiment].miss += r.missing;
  });
  var rows = Object.keys(byExp).map(function (k) {
    return { name: k + " (avg " + (byExp[k].miss / byExp[k].n).toFixed(1) + " missing)", count: byExp[k].miss };
  }).sort(function (a, b) { return b.count - a.count; });
  barChart(document.getElementById("quality-missing"), rows, rows.length ? rows[0].count : 0);
  var tb = document.querySelector("#reg-table tbody");
  tb.innerHTML = DATA.register.map(function (r, i) {
    return "<tr><td>" + (i + 1) + "</td><td>" + esc(r.file_name || "—") + "</td><td>" +
      esc(r.file_format || "") + "</td><td>" + esc(r.file_size || "") + "</td><td>" +
      esc(r.doi || "—") + "</td><td>" +
      (r.source_url ? '<a href="' + esc(r.source_url) + '" target="_blank" rel="noopener">source</a>' : "—") +
      "</td></tr>";
  }).join("");
}
function fillFilterOptions() {
  var exps = groupBy(DATA.records, function (r) { return r.experiment; });
  var mats = groupBy(DATA.records, function (r) { return r.material; });
  var expSel = document.getElementById("f-exp"), matSel = document.getElementById("f-mat");
  exps.forEach(function (g) { expSel.add(new Option(g.name + " (" + g.count + ")", g.name)); });
  mats.forEach(function (g) { matSel.add(new Option(g.name + " (" + g.count + ")", g.name)); });
}

/* ---- boot ---- */
function showError(msg) {
  var el = document.getElementById("load-error");
  el.style.display = "block";
  el.textContent = "Could not load live data from GitHub: " + msg +
    " — check your connection and try again. The warehouse (warehouse/) and API (api/) still work locally.";
  document.getElementById("loading").style.display = "none";
}
function boot() {
  Promise.all([
    fetch(URLS.manifest).then(function (r) { if (!r.ok) throw new Error("manifest HTTP " + r.status); return r.json(); }),
    fetch(URLS.verified).then(function (r) { if (!r.ok) throw new Error("verified core HTTP " + r.status); return r.json(); }),
    fetch(URLS.extended).then(function (r) { if (!r.ok) throw new Error("extended HTTP " + r.status); return r.json(); }),
    fetch(URLS.register).then(function (r) { if (!r.ok) throw new Error("source register HTTP " + r.status); return r.text(); })
  ]).then(function (res) {
    DATA.manifest = res[0];
    DATA.records = res[1].map(function (r) { return normalise(r, "verified_core"); })
      .concat(res[2].map(function (r) { return normalise(r, "extended"); }));
    var csvRows = parseCSV(res[3]);
    var head = csvRows[0] || [];
    DATA.register = csvRows.slice(1).filter(function (row) { return row.join("").trim() !== ""; })
      .map(function (row) {
        var o = {}; head.forEach(function (h, i) { o[h] = row[i] || ""; }); return o;
      });
    document.getElementById("loading").style.display = "none";
    fillFilterOptions();
    renderDashboard(); renderExplorer(); renderOlap(); renderQuality();
    renderDwbi(); initChat();
  }).catch(function (err) { showError(err.message); });
}
document.getElementById("tabs").addEventListener("click", function (e) {
  var b = e.target.closest("button[data-view]"); if (!b) return;
  document.querySelectorAll("#tabs button").forEach(function (x) { x.classList.toggle("active", x === b); });
  document.querySelectorAll("section.view").forEach(function (s) { s.classList.remove("active"); });
  document.getElementById("view-" + b.dataset.view).classList.add("active");
});
["f-exp", "f-mat", "f-status"].forEach(function (id) {
  document.getElementById(id).addEventListener("change", renderExplorer);
});
document.getElementById("f-q").addEventListener("input", renderExplorer);
boot();

/* ================= DWBI Concepts view (live from DATA + warehouse load figures) ================= */
/* Warehouse load figures below are the real 2026-12-03 load (verified from flameguard_dw.db):
   Fact 186, Dim_Environment 70, Dim_Source 162, Dim_Date 30, SCD2 rows 186, Load_Audit 4. */
var WH = { env: 70, source: 162, date: 30, load: "2026-12-03" };
var ETL_AUDIT = [
  { file: "data/processed/subhan_verified_core.json", loaded: 10, skipped: 0, note: "Verified core — checked against opened PDFs." },
  { file: "data/processed/subhan_extended_preliminary.json", loaded: 176, skipped: 0, note: "Extended set: 174 preliminary + 2 PSI-verified." },
  { file: "data/documentation/subhan_source_register.csv", loaded: 14, skipped: 0, note: "Source register — lineage rows." },
  { file: "data/processed/research_records.json", loaded: 0, skipped: 1, note: "SKIPPED on purpose: single fictional DEMO-001 record, not real data." }
];
function distinctCount(items, keyFn) {
  var s = {};
  items.forEach(function (it) { s[keyFn(it)] = 1; });
  return Object.keys(s).length;
}
function renderDwbi() {
  var recs = DATA.records;
  var verified = recs.filter(function (r) { return r.status === "verified_from_opened_pdf"; }).length;
  var prelim = recs.filter(function (r) { return r.status === "preliminary"; }).length;
  /* Lake layers */
  document.getElementById("lake-layers").innerHTML =
    '<div class="step"><span class="n">1</span><span><b>BRONZE — raw</b> · <code>data/raw</code> — NASA PDFs &amp; text exactly as downloaded (nasa_pdf, nasa_text, bass2). Nothing cleaned, nothing deleted.</span></div>' +
    '<div class="step"><span class="n">2</span><span><b>SILVER — processed</b> · <code>data/processed</code> — ' + recs.length + ' structured JSON records (' + verified + ' verified core + ' + (recs.length - verified) + ' extended). Cleaned, typed, de-duplicated.</span></div>' +
    '<div class="step"><span class="n">3</span><span><b>GOLD — warehouse</b> · star schema — ' + recs.length + ' facts loaded, 5 conformed dimensions, SCD Type 2 history. This is what the dashboards and the API read.</span></div>';
  /* ETL audit */
  document.getElementById("etl-audit").innerHTML = ETL_AUDIT.map(function (a, i) {
    var ok = a.skipped === 0;
    return '<div class="step"><span class="n">' + (i + 1) + '</span><span><b>' + esc(a.file) + '</b> — ' +
      a.loaded + ' loaded' + (a.skipped ? ', ' + a.skipped + ' skipped' : ', 0 skipped') +
      ' <span class="muted">(' + esc(a.note) + ')</span>' +
      (ok ? ' <span class="badge verified">OK</span>' : ' <span class="badge prelim">REFUSED</span>') + '</span></div>';
  }).join("");
  /* Star schema */
  var nExp = distinctCount(recs, function (r) { return r.experiment; });
  var nMat = distinctCount(recs, function (r) { return r.material; });
  document.getElementById("schema-fact").innerHTML =
    "⭐ Fact_Flame_Observation — " + recs.length + " rows<br><span style='font-weight:400;font-size:.88rem'>Measures: evidence passages, missing fields, oxygen min/max %</span>";
  document.getElementById("schema-dims").innerHTML =
    '<div class="dim"><b>Dim_Experiment</b>' + nExp + ' rows · live</div>' +
    '<div class="dim"><b>Dim_Material</b>' + nMat + ' rows · live</div>' +
    '<div class="dim"><b>Dim_Environment</b>' + WH.env + ' rows · warehouse</div>' +
    '<div class="dim"><b>Dim_Source</b>' + WH.source + ' rows · warehouse</div>' +
    '<div class="dim"><b>Dim_Date</b>' + WH.date + ' rows · warehouse</div>';
  /* SCD Type 2 — live current rows */
  var byStatus = {};
  recs.forEach(function (r) { byStatus[r.status] = (byStatus[r.status] || 0) + 1; });
  document.getElementById("scd-count").textContent = recs.length + " current rows (" +
    (byStatus.verified_from_opened_pdf || 0) + " verified, " +
    (byStatus.preliminary || 0) + " preliminary, " +
    (byStatus.psi_record_verified || 0) + " PSI-verified)";
  document.querySelector("#scd-table tbody").innerHTML = recs.slice(0, 8).map(function (r) {
    return "<tr><td>" + esc(r.study_id) + "</td><td>" + esc(r.status) + "</td><td>" + WH.load +
      "</td><td>—</td><td>Yes</td></tr>";
  }).join("");
  /* Data Vault */
  var expMatPairs = distinctCount(recs, function (r) { return r.experiment + "|" + r.material; });
  var expSrcPairs = distinctCount(recs, function (r) { return r.experiment + "|" + (r.source_file || "none"); });
  document.getElementById("vault-hubs").innerHTML =
    '<div class="hub"><b>Hub_Experiment</b><br>' + nExp + ' keys</div>' +
    '<div class="hub"><b>Hub_Material</b><br>' + nMat + ' keys</div>' +
    '<div class="hub"><b>Hub_Source</b><br>' + WH.source + ' keys · warehouse</div>';
  document.getElementById("vault-links").innerHTML =
    "<b>Links (live):</b> Experiment–Material " + expMatPairs + " relationships · Experiment–Source " +
    expSrcPairs + " relationships. Links only store keys — all description lives in Satellites.";
  /* Data marts */
  var marts = [
    { name: "🔥 Fire Safety Mart", pred: function (r) { return r.experiment.indexOf("BASS") === 0 || r.experiment.indexOf("SAFFIRE") === 0; },
      desc: "Flammability limits, flame spread, extinction — the fire-safety team's view." },
    { name: "💨 Smoke & Soot Mart", pred: function (r) { return ["SAME", "SPICE", "SLICE"].indexOf(r.experiment) !== -1; },
      desc: "Smoke detection, smoke point, soot onset — the detection team's view." },
    { name: "🧪 Materials Mart", pred: function (r) { return r.material === "PMMA" || r.material === "SIBAL / fabric"; },
      desc: "PMMA and fabric behaviour across every experiment — the materials team's view." }
  ];
  document.getElementById("marts").innerHTML = marts.map(function (m) {
    var rows = recs.filter(m.pred);
    var top = rows.slice(0, 2).map(function (r) { return esc(r.title || r.study_id); }).join("<br>· ");
    return '<div class="concept mart"><b>' + m.name + ' — ' + rows.length + ' records</b><p>' + m.desc +
      '</p><p style="color:var(--text)">· ' + (top || "—") + '</p></div>';
  }).join("");
  /* Drill-down */
  var sel = document.getElementById("drill-exp");
  groupBy(recs, function (r) { return r.experiment; }).forEach(function (g) {
    sel.add(new Option(g.name + " (" + g.count + ")", g.name));
  });
  sel.addEventListener("change", function () { renderDrill(sel.value); });
  document.getElementById("drill-reset").addEventListener("click", function () {
    sel.value = ""; renderDrill("");
  });
  document.getElementById("scd-sim-btn").addEventListener("click", runScdSim);
}
function renderDrill(exp) {
  var out = document.getElementById("drill-out");
  if (!exp) { out.innerHTML = '<p class="muted">Select an experiment above to drill down from experiment → material.</p>'; return; }
  var rows = DATA.records.filter(function (r) { return r.experiment === exp; });
  var byMat = groupBy(rows, function (r) { return r.material; });
  out.innerHTML = '<p><b>' + esc(exp) + '</b> — ' + rows.length + ' records, drilled down to material:</p><div id="drill-bars"></div>' +
    '<p class="muted">Drill path: All experiments → ' + esc(exp) + ' → material. Roll up returns to the full view.</p>';
  barChart(document.getElementById("drill-bars"), byMat, byMat.length ? byMat[0].count : 0);
}
function runScdSim() {
  var rec = null;
  for (var i = 0; i < DATA.records.length; i++) {
    if (DATA.records[i].status === "preliminary") { rec = DATA.records[i]; break; }
  }
  if (!rec) { document.getElementById("scd-sim").innerHTML = '<p class="muted">No preliminary record found to simulate with.</p>'; return; }
  var today = new Date().toISOString().slice(0, 10);
  document.getElementById("scd-sim").innerHTML =
    '<div class="note"><b>SCD Type 2 simulation — in-memory only, real data unchanged.</b><br>' +
    'Record <code>' + esc(rec.study_id) + '</code> moves preliminary → verified:</div>' +
    '<div class="wrap"><table><thead><tr><th></th><th>Status</th><th>Valid from</th><th>Valid to</th><th>Current?</th></tr></thead><tbody>' +
    '<tr><td>BEFORE — old row</td><td>preliminary</td><td>' + WH.load + '</td><td>—</td><td>Yes</td></tr>' +
    '<tr><td>AFTER — old row closed</td><td>preliminary</td><td>' + WH.load + '</td><td>' + today + '</td><td>No</td></tr>' +
    '<tr><td>AFTER — new row opened</td><td>verified_from_opened_pdf</td><td>' + today + '</td><td>—</td><td>Yes</td></tr>' +
    '</tbody></table></div>' +
    '<p class="muted">Type 1 would have overwritten the row and lost the history. Type 2 keeps both rows — that is why the warehouse uses it for verification_status.</p>';
}

/* ================= AI Assistant — answers ONLY from the loaded live data ================= */
var RU_TOKENS = ["kitna", "kitne", "kitni", "kya", "hai", "hy", "hn", "mein", "main", "batao", "bata", "kaun", "kaisa", "kaisi", "mujhe", "karo", "kr", "do", "hoga", "hogi", "wala", "wali", "bro"];
function isRomanUrdu(q) {
  var low = " " + q.toLowerCase() + " ";
  for (var i = 0; i < RU_TOKENS.length; i++) {
    if (low.indexOf(" " + RU_TOKENS[i] + " ") !== -1) return true;
  }
  return false;
}
function expStats(name) {
  var rows = DATA.records.filter(function (r) { return r.experiment === name; });
  if (!rows.length) return null;
  var mats = {};
  rows.forEach(function (r) { mats[r.material] = (mats[r.material] || 0) + 1; });
  var o2 = rows.filter(function (r) { return r.oxygen_min != null; });
  var o2txt = o2.length
    ? "Oxygen " + Math.min.apply(null, o2.map(function (r) { return r.oxygen_min; })) + "–" +
      Math.max.apply(null, o2.map(function (r) { return r.oxygen_max; })) + "% (as stated in the source text)"
    : "Oxygen % not stated in these records";
  var titles = rows.slice(0, 2).map(function (r) { return r.title || r.study_id; });
  return { n: rows.length, mats: Object.keys(mats), o2: o2txt, titles: titles };
}
function answerQuestion(q) {
  var low = q.toLowerCase();
  var ru = isRomanUrdu(q);
  var recs = DATA.records;
  function pick(en, r) { return ru ? r : en; }
  function counts() {
    var v = recs.filter(function (r) { return r.status === "verified_from_opened_pdf"; }).length;
    var p = recs.filter(function (r) { return r.status === "preliminary"; }).length;
    var psi = recs.filter(function (r) { return r.status === "psi_record_verified"; }).length;
    var exps = distinctCount(recs, function (r) { return r.experiment; });
    var passages = recs.reduce(function (a, r) { return a + r.passages; }, 0);
    return { v: v, p: p, psi: psi, exps: exps, passages: passages, total: recs.length };
  }
  /* greeting */
  if (/\b(hi|hello|salam|aoa|assalam|hey|bro)\b/.test(low) && low.length < 30) {
    return pick("Hello! I answer from the live FlameGuard data — ask me about an experiment (BASS-II, SAFFIRE, FLEX, SPICE, SAME), oxygen limits, materials, or verified vs preliminary records.",
      "Salam! Main live FlameGuard data se jawab deta hoon — kisi experiment (BASS-II, SAFFIRE, FLEX, SPICE, SAME), oxygen limit, material, ya verified vs preliminary ke baare mein poocho.");
  }
  /* counts */
  if (/kitn|how many|count|total/.test(low)) {
    var c = counts();
    if (/verif/.test(low)) return pick("Verified records: " + c.v + " (checked against opened PDFs, " + c.passages + " evidence passages). Preliminary: " + c.p + ". PSI-verified: " + c.psi + ". Total: " + c.total + ".",
      "Verified records: " + c.v + " (khuli hui PDFs se check kiye hue, " + c.passages + " evidence passages). Preliminary: " + c.p + ". PSI-verified: " + c.psi + ". Total: " + c.total + ".");
    if (/experiment/.test(low)) return pick("There are " + c.exps + " experiment groups in the data: BASS-II, SAFFIRE, FLEX, SPICE, SAME, SoFIE-GEL, SLICE, ACME and others — see the OLAP tab for the full breakdown.",
      "Data mein " + c.exps + " experiment groups hain: BASS-II, SAFFIRE, FLEX, SPICE, SAME, SoFIE-GEL, SLICE, ACME aur baaki — poora breakdown OLAP tab mein hai.");
    if (/passage|evidence/.test(low)) return pick("Evidence passages: " + c.passages + " in total, all inside the 10 verified core records. Preliminary records carry 0 passages.",
      "Evidence passages: total " + c.passages + ", saare 10 verified core records mein hain. Preliminary records mein 0 passages hain.");
    if (/source|doi/.test(low)) return pick("Source register: 14 rows. Only 2 of " + c.total + " records carry a DOI — the rest are traced by source file and URL, not DOI.",
      "Source register: 14 rows. Sirf 2 records mein DOI hai " + c.total + " mein se — baaki source file aur URL se trace hote hain, DOI se nahi.");
    return pick("Total records: " + c.total + " — " + c.v + " verified, " + c.p + " preliminary, " + c.psi + " PSI-verified, across " + c.exps + " experiment groups.",
      "Total records: " + c.total + " — " + c.v + " verified, " + c.p + " preliminary, " + c.psi + " PSI-verified, " + c.exps + " experiment groups mein.");
  }
  /* experiment detail */
  var EXP_NAMES = ["BASS-II", "BASS", "SAFFIRE-VI", "SAFFIRE-IV/V", "SAFFIRE-I", "SAFFIRE", "SoFIE-GEL", "FLEX", "SPICE", "SAME", "SLICE", "ACME"];
  for (var e = 0; e < EXP_NAMES.length; e++) {
    if (low.indexOf(EXP_NAMES[e].toLowerCase()) !== -1) {
      var s = expStats(EXP_NAMES[e]);
      if (!s) continue;
      return pick(EXP_NAMES[e] + ": " + s.n + " record(s). Materials: " + s.mats.join(", ") + ". " + s.o2 + ". Example: " + s.titles.join(" | "),
        EXP_NAMES[e] + ": " + s.n + " record(s). Materials: " + s.mats.join(", ") + ". " + s.o2 + ". Misaal: " + s.titles.join(" | "));
    }
  }
  /* oxygen */
  if (/oxygen|o2|oxygen limit/.test(low)) {
    var lines = [];
    EXP_NAMES.forEach(function (n) {
      var s = expStats(n);
      if (s) {
        var o2rows = DATA.records.filter(function (r) { return r.experiment === n && r.oxygen_min != null; });
        if (o2rows.length) lines.push(n + ": " + Math.min.apply(null, o2rows.map(function (r) { return r.oxygen_min; })) + "–" + Math.max.apply(null, o2rows.map(function (r) { return r.oxygen_max; })) + "%");
      }
    });
    if (!lines.length) return pick("No record in this data states an oxygen % next to O2 — the dashboard never guesses it.", "Is data mein kisi record mein O2 ke saath oxygen % nahi likha — dashboard kabhi andaza nahi lagata.");
    return pick("Oxygen ranges stated in the source text (only where stated):\n" + lines.join("\n") + "\nAnything not listed here has no oxygen number in the data.",
      "Source text mein likhe hue oxygen ranges (sirf jahan likha hai):\n" + lines.join("\n") + "\nJo is list mein nahi hai, uska oxygen number data mein nahi hai.");
  }
  /* materials */
  if (/material|pmma|sibal|fabric|droplet|gas-?jet|fuel/.test(low)) {
    var byMat = groupBy(recs, function (r) { return r.material; });
    return pick("Materials tested (by family):\n" + byMat.map(function (g) { return g.name + ": " + g.count; }).join("\n"),
      "Test kiye gaye materials (family ke hisaab se):\n" + byMat.map(function (g) { return g.name + ": " + g.count; }).join("\n"));
  }
  /* verified vs preliminary */
  if (/verif|prelim/.test(low)) {
    return pick("Verified = checked against an opened PDF (10 records, 68 evidence passages). Preliminary = summary-level research, not yet verified (174 records). PSI-verified = record-level PSI check (2 records). Preliminary is never shown as verified anywhere on this site.",
      "Verified = khuli hui PDF se check kiya hua (10 records, 68 evidence passages). Preliminary = summary-level research, abhi verify nahi hua (174 records). PSI-verified = record-level PSI check (2 records). Preliminary ko site pe kahin bhi verified nahi dikhaya jata.");
  }
  /* DWBI concepts */
  if (/star schema/.test(low)) return pick("Star schema: one fact table (Fact_Flame_Observation, 186 rows) + 5 dimensions — Experiment (13), Material (6), Environment (70), Source (162), Date (30). See the DWBI Concepts tab for the live diagram.",
    "Star schema: ek fact table (Fact_Flame_Observation, 186 rows) + 5 dimensions — Experiment (13), Material (6), Environment (70), Source (162), Date (30). Live diagram DWBI Concepts tab mein hai.");
  if (/scd|slowly changing/.test(low)) return pick("SCD Type 2 is used for verification_status: when a record moves preliminary → verified, the old row is closed (valid_to set, is_current = 0) and a new current row opens — history is kept. Try the live simulation in the DWBI Concepts tab.",
    "SCD Type 2 verification_status ke liye use hota hai: jab record preliminary → verified banta hai, purani row band hoti hai (valid_to set, is_current = 0) aur nayi current row khulti hai — history mehfooz rehti hai. Live simulation DWBI Concepts tab mein hai.");
  if (/etl/.test(low)) return pick("ETL: Extract (NASA PDFs/text from data/raw) → Transform (cleaned JSON records in data/processed) → Load (star-schema SQLite warehouse, 186 facts). The full load audit is on the DWBI Concepts tab — including the DEMO-001 file the loader refused.",
    "ETL: Extract (NASA PDFs/text, data/raw se) → Transform (saaf JSON records, data/processed mein) → Load (star-schema SQLite warehouse, 186 facts). Poora load audit DWBI Concepts tab pe hai — DEMO-001 file bhi jisay loader ne refuse kiya tha.");
  if (/data lake|bronze|silver|gold/.test(low)) return pick("Data lake: Bronze = raw files as downloaded (data/raw). Silver = cleaned structured records (data/processed, 186). Gold = the star-schema warehouse. See the DWBI Concepts tab.",
    "Data lake: Bronze = raw files jaisi download hui (data/raw). Silver = saaf structured records (data/processed, 186). Gold = star-schema warehouse. DWBI Concepts tab mein dekho.");
  if (/data vault/.test(low)) return pick("Data Vault 2.0: Hubs (Experiment, Material, Source) hold business keys, Links hold relationships, Satellites hold descriptive attributes with their own load dates. Counts are live on the DWBI Concepts tab.",
    "Data Vault 2.0: Hubs (Experiment, Material, Source) mein business keys, Links mein relationships, Satellites mein descriptive attributes apni load dates ke saath. Counts DWBI Concepts tab pe live hain.");
  if (/olap/.test(low)) return pick("OLAP here: slice by experiment/material/status, dice by oxygen band, drill down experiment → material, roll back up. Use the OLAP tab and the drill-down in DWBI Concepts.",
    "OLAP yahan: experiment/material/status se slice, oxygen band se dice, experiment → material drill-down, aur roll-up. OLAP tab aur DWBI Concepts mein drill-down use karo.");
  if (/data mart/.test(low)) return pick("Data marts are subject-area views of the same facts: Fire Safety Mart (BASS-II + SAFFIRE), Smoke & Soot Mart (SAME + SPICE + SLICE), Materials Mart (PMMA + fabric). Live counts are on the DWBI Concepts tab.",
    "Data marts same facts ke subject-area views hain: Fire Safety Mart (BASS-II + SAFFIRE), Smoke & Soot Mart (SAME + SPICE + SLICE), Materials Mart (PMMA + fabric). Live counts DWBI Concepts tab pe hain.");
  /* demo-001 */
  if (/demo/.test(low)) return pick("DEMO-001 is a single fictional record inside research_records.json. The ETL loader refuses it on purpose and logs the skip in the load audit — it is not in the warehouse, the API, or any chart.",
    "DEMO-001 research_records.json ke andar ek fictional record hai. ETL loader use jaan boojh kar refuse karta hai aur skip load audit mein likhta hai — wo warehouse, API, ya kisi chart mein nahi hai.");
  /* what is flameguard */
  if (/flameguard|project|nasa/.test(low)) return pick("FlameGuard AI (team PAKNOVA AI, NASA Space Apps Challenge 2026) studies how fire behaves in microgravity using NASA ISS experiments. In space there is no gravity, so flames go round, spread slowly and can hide — dangerous inside a spacecraft. This dashboard is the DWBI layer: lake + warehouse + BI on that research data.",
    "FlameGuard AI (team PAKNOVA AI, NASA Space Apps Challenge 2026) microgravity mein aag ke behaviour ko NASA ISS experiments se study karta hai. Space mein gravity nahi hoti, to flames gol ho jati hain, slow spread karti hain aur chhup sakti hain — spacecraft ke andar ye khatarnak hai. Ye dashboard iska DWBI layer hai: lake + warehouse + BI, usi research data par.");
  /* team */
  if (/who|team|subhan|made|built/.test(low)) return pick("Team PAKNOVA AI, NASA Space Apps Challenge 2026. Data engineering by Subhan Malik (NASA Data Engineer & Scientific Research Data Specialist). This dashboard was built from the public FlameGuard-AI repo data.",
    "Team PAKNOVA AI, NASA Space Apps Challenge 2026. Data engineering: Subhan Malik (NASA Data Engineer & Scientific Research Data Specialist). Ye dashboard public FlameGuard-AI repo ke data se bana hai.");
  /* fallback */
  return pick("I don't have that in this data — I only answer from the loaded FlameGuard records, so I won't guess. Try: 'How many verified records are there?', 'BASS-II oxygen?', 'What is SAFFIRE?' or 'What is SCD Type 2?'",
    "Iska jawab is data mein nahi hai — main sirf loaded FlameGuard records se jawab deta hoon, andaza nahi lagata. Try karo: 'How many verified records are there?', 'BASS-II oxygen?', 'What is SAFFIRE?' ya 'What is SCD Type 2?'");
}
function addMsg(text, who) {
  var log = document.getElementById("chat-log");
  var div = document.createElement("div");
  div.className = "msg " + who;
  div.textContent = text;
  log.appendChild(div);
  log.scrollTop = log.scrollHeight;
}
function sendChat() {
  var inp = document.getElementById("chat-q");
  var q = inp.value.trim();
  if (!q) return;
  addMsg(q, "user");
  inp.value = "";
  var typing = document.createElement("div");
  typing.className = "msg bot typing";
  typing.textContent = "Thinking…";
  document.getElementById("chat-log").appendChild(typing);
  document.getElementById("chat-log").scrollTop = document.getElementById("chat-log").scrollHeight;
  askLLM(q, function (text) {
    typing.remove();
    addMsg(text, "bot");
  });
}
function initChat() {
  addMsg("Hi! I'm the FlameGuard AI assistant. Ask me about experiments, oxygen limits, materials, or DWBI concepts — I answer only from the live data on this page.", "bot");
  var chips = [
    "How many verified records are there?",
    "BASS-II mein oxygen kitna hai?",
    "What is SAFFIRE?",
    "Star schema kya hai?",
    "Which materials were tested?",
    "What is SCD Type 2?"
  ];
  var box = document.getElementById("chat-chips");
  chips.forEach(function (c) {
    var b = document.createElement("button");
    b.className = "chip";
    b.textContent = c;
    b.addEventListener("click", function () {
      document.getElementById("chat-q").value = c;
      sendChat();
    });
    box.appendChild(b);
  });
  document.getElementById("chat-send").addEventListener("click", sendChat);
  document.getElementById("chat-q").addEventListener("keydown", function (e) {
    if (e.key === "Enter") sendChat();
  });
  document.getElementById("chat-fab").addEventListener("click", function () {
    document.querySelector('#tabs button[data-view="chat"]').click();
    window.scrollTo({ top: 0, behavior: "smooth" });
  });
}

/* ================= LLM pipeline (RAG: retrieve live records → ground the LLM) =================
   No API key is ever shipped in this repo. The user pastes their own FREE key in the
   chat settings; it lives only in their browser's localStorage and is sent only to the
   provider they chose. Without a key, askLLM falls back to the local rule-based
   answerQuestion() and says so. */
var LLM_PROVIDERS = {
  groq: {
    label: "Groq", keyUrl: "https://console.groq.com/keys",
    endpoint: "https://api.groq.com/openai/chat/completions",
    models: ["llama-3.3-70b-versatile", "llama-3.1-8b-instant"],
    chat: true
  },
  gemini: {
    label: "Google Gemini", keyUrl: "https://aistudio.google.com/apikey",
    endpoint: "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
    models: ["gemini-2.0-flash", "gemini-2.0-flash-lite"],
    chat: false
  },
  openrouter: {
    label: "OpenRouter", keyUrl: "https://openrouter.ai/keys",
    endpoint: "https://openrouter.ai/api/v1/chat/completions",
    models: ["meta-llama/llama-3.3-70b-instruct:free", "google/gemma-3-27b-it:free", "qwen/qwen-2.5-72b-instruct:free"],
    chat: true
  }
};
var CHAT_HISTORY = []; /* last exchanges, in-memory only: {q, a} */
function llmSettings() {
  return {
    provider: localStorage.getItem("fg_llm_provider") || "groq",
    model: localStorage.getItem("fg_llm_model") || "",
    key: localStorage.getItem("fg_llm_key") || ""
  };
}
function llmStatusLine() {
  var s = llmSettings(), el = document.getElementById("llm-status");
  if (!el) return;
  if (s.key) {
    el.textContent = "LLM ready: " + LLM_PROVIDERS[s.provider].label + " • " + (s.model || LLM_PROVIDERS[s.provider].models[0]) + " • key saved on this device only.";
  } else {
    el.textContent = "LLM not set — answering with the local data assistant. Paste a free key above for full LLM answers.";
  }
}
function fillModelSelect() {
  var prov = document.getElementById("llm-provider").value || "groq";
  if (!LLM_PROVIDERS[prov]) prov = "groq";
  var sel = document.getElementById("llm-model");
  var saved = llmSettings();
  sel.innerHTML = "";
  LLM_PROVIDERS[prov].models.forEach(function (m) {
    sel.add(new Option(m, m));
  });
  sel.value = (saved.provider === prov && saved.model) ? saved.model : LLM_PROVIDERS[prov].models[0];
}
/* Keyword retrieval over the live records — top 5 most relevant. */
function retrieveRecords(q, topN) {
  var toks = q.toLowerCase().split(/[^a-z0-9%]+/).filter(function (t) { return t.length > 2; });
  if (!toks.length) return [];
  var scored = DATA.records.map(function (r) {
    var hay = [r.study_id, r.title, r.experiment, r.material, r.status, r.summary].join(" ").toLowerCase();
    var score = 0;
    toks.forEach(function (t) { if (hay.indexOf(t) !== -1) score += (t.length > 5 ? 2 : 1); });
    return { r: r, score: score };
  }).filter(function (x) { return x.score > 0; })
    .sort(function (a, b) { return b.score - a.score; });
  return scored.slice(0, topN || 5).map(function (x) { return x.r; });
}
function buildContext(q) {
  var v = DATA.records.filter(function (r) { return r.status === "verified_from_opened_pdf"; }).length;
  var p = DATA.records.filter(function (r) { return r.status === "preliminary"; }).length;
  var psi = DATA.records.filter(function (r) { return r.status === "psi_record_verified"; }).length;
  var stats = "DATASET: " + DATA.records.length + " records total (" + v + " verified from opened PDFs, " +
    p + " preliminary, " + psi + " PSI-verified). Evidence passages: 68, all in verified core. " +
    "Source register: 14 rows. Only 2 records carry a DOI. Oxygen % exists only where the source states it.";
  var top = retrieveRecords(q, 5).map(function (r) {
    var o2 = r.oxygen_min != null ? ("O2 " + r.oxygen_min + (r.oxygen_max !== r.oxygen_min ? "–" + r.oxygen_max : "") + "%") : "O2 not stated";
    return "- [" + r.study_id + "] " + (r.title || "") + " | " + r.experiment + " | " + r.material +
      " | " + r.status + " | " + o2 + " | " + r.passages + " passages";
  }).join("\n");
  return stats + "\nMOST RELEVANT RECORDS:\n" + (top || "(none matched)") +
    "\nNOTE: preliminary records are summary-level, NOT verified. Never present them as verified.";
}
function llmSystemPrompt(ru) {
  return "You are the FlameGuard AI assistant. Answer ONLY using the DATA CONTEXT below — real NASA " +
    "microgravity combustion research records. If the answer is not in the context, say so clearly and " +
    "do not invent numbers, facts, or citations. Cite study IDs when you use them. Keep answers short " +
    "(3–6 lines). " + (ru ? "Reply in Roman Urdu (Urdu written in Latin letters)." : "Reply in English.");
}
function askLLM(q, done) {
  var s = llmSettings();
  var ru = isRomanUrdu(q);
  if (!s.key) {
    setTimeout(function () {
      done(answerQuestion(q) + "\n\n— Local data assistant (no LLM key set — paste a free key above for full LLM answers.)");
    }, 400);
    return;
  }
  var provider = LLM_PROVIDERS[s.provider];
  var model = s.model || provider.models[0];
  var ctx = buildContext(q);
  var sys = llmSystemPrompt(ru);
  var hist = CHAT_HISTORY.slice(-4).map(function (h) { return "Q: " + h.q + "\nA: " + h.a; }).join("\n");
  var userText = ctx + "\n\nUSER QUESTION: " + q;
  var payload, url, headers = { "Content-Type": "application/json" };
  if (provider.chat) {
    var messages = [{ role: "system", content: sys }];
    if (hist) messages.push({ role: "user", content: "Previous conversation (for context only):\n" + hist });
    messages.push({ role: "user", content: userText });
    payload = { model: model, messages: messages, temperature: 0.3, max_tokens: 900 };
    url = provider.endpoint;
    headers["Authorization"] = "Bearer " + s.key;
    if (s.provider === "openrouter") {
      headers["HTTP-Referer"] = location.href;
      headers["X-Title"] = "FlameGuard DWBI";
    }
  } else {
    var fullText = sys + "\n\n" + (hist ? "Previous conversation:\n" + hist + "\n\n" : "") + userText;
    payload = { contents: [{ parts: [{ text: fullText }] }], generationConfig: { temperature: 0.3, maxOutputTokens: 900 } };
    url = provider.endpoint.replace("{model}", model) + "?key=" + encodeURIComponent(s.key);
  }
  fetch(url, { method: "POST", headers: headers, body: JSON.stringify(payload) })
    .then(function (r) {
      if (!r.ok) throw new Error("LLM HTTP " + r.status);
      return r.json();
    })
    .then(function (j) {
      var text = "";
      if (provider.chat) text = ((j.choices || [])[0] || {}).message ? j.choices[0].message.content : "";
      else text = (((j.candidates || [])[0] || {}).content || {}).parts ? j.candidates[0].content.parts.map(function (p) { return p.text || ""; }).join("") : "";
      text = (text || "").trim();
      if (!text) throw new Error("empty LLM reply");
      CHAT_HISTORY.push({ q: q, a: text });
      if (CHAT_HISTORY.length > 8) CHAT_HISTORY.shift();
      done(text + "\n\n— Answered by " + provider.label + " • " + model + ", grounded in the live data above.");
    })
    .catch(function (err) {
      done(answerQuestion(q) + "\n\n— LLM call failed (" + err.message + ") — fell back to the local data assistant. Check your key and connection.");
    });
}
function initLlmSettings() {
  var provSel = document.getElementById("llm-provider");
  var keyInput = document.getElementById("llm-key");
  var s = llmSettings();
  provSel.value = s.provider;
  keyInput.value = s.key;
  fillModelSelect();
  provSel.addEventListener("change", function () {
    localStorage.setItem("fg_llm_provider", provSel.value);
    fillModelSelect();
    localStorage.setItem("fg_llm_model", document.getElementById("llm-model").value);
    llmStatusLine();
  });
  document.getElementById("llm-model").addEventListener("change", function (e) {
    localStorage.setItem("fg_llm_model", e.target.value);
    llmStatusLine();
  });
  document.getElementById("llm-save").addEventListener("click", function () {
    var k = keyInput.value.trim();
    if (!k) { llmStatusLine(); return; }
    localStorage.setItem("fg_llm_key", k);
    localStorage.setItem("fg_llm_provider", provSel.value);
    localStorage.setItem("fg_llm_model", document.getElementById("llm-model").value);
    keyInput.value = k;
    llmStatusLine();
  });
  document.getElementById("llm-clear").addEventListener("click", function () {
    localStorage.removeItem("fg_llm_key");
    keyInput.value = "";
    llmStatusLine();
  });
  llmStatusLine();
}
initLlmSettings();
