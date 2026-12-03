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
