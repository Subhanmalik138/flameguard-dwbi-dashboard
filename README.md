# FlameGuard DWBI Dashboard

A complete, working **Data Warehouse & Business Intelligence** implementation for
**FlameGuard AI** — NASA microgravity combustion research by team **PAKNOVA AI**
(NASA Space Apps Challenge 2026, challenge: *Flame in Freefall: AI-Powered Fire
Safety Insights from Microgravity Combustion Data*).

**Live site (mobile-friendly): https://subhanmalik138.github.io/flameguard-dwbi-dashboard/**

Data source (public repo, read-only use): https://github.com/mrpsyco815-cyber/FlameGuard-AI

## What it answers

In space there is no gravity, so flames behave differently — they go round, spread
slowly, and can hide. FlameGuard collects NASA's real ISS experiments (BASS-II,
SAFFIRE, FLEX, SPICE, SAME, SoFIE-GEL) and turns them into traceable fire-safety
insight: which materials were tested, at what oxygen levels flames survived, and
how complete the evidence is.

## Honest status (read this first)

| Item | Count | Meaning |
|---|---|---|
| Verified core records | **10** | Checked against opened PDFs, 68 evidence passages |
| Extended records | **176** | 174 **preliminary** (summary-level) + 2 PSI-verified |
| Source register rows | **14** | Lineage for the source files |
| Facts loaded in warehouse | **186** | 10 + 176 |
| Records with a DOI | 2 | Most sources have no DOI printed in the file |
| Records with an oxygen range | 4 | Only where the source states a % next to O₂ |
| Records with a publication year | 143 | Year parsed from publication details |

Preliminary records are labelled **Preliminary** everywhere — in the warehouse,
the API, and the dashboard. They are never presented as verified.

`data/processed/research_records.json` is **excluded on purpose**: it holds a single
fictional `DEMO-001` record ("This fictional test record…"). The ETL refuses it and
logs the skip in `Load_Audit`.

Oxygen percentages are **parsed from free-text conditions** (e.g. "13.6% O₂ steady
spreading…") and only numbers anchored to O₂ are taken — a stray "CO₂ 70%" in the
same sentence is not counted. The source field is recorded per fact
(`oxygen_parsed_from`). No oxygen number in the text means NULL, never a guess.

## Architecture

```
data/ (Bronze, vendored) ──▶ warehouse/etl.py ──▶ flameguard_dw.db (Gold)
   raw JSON/CSV as published        star schema + SCD Type 2
                                        │                 │
                              api/ (FastAPI, local)   frontend/ (GitHub Pages)
```

- **Bronze** — `data/`: raw files exactly as published in the source repo.
- **Silver** — cleaned records produced by the ETL (normalised experiment /
  material names, parsed oxygen ranges and years).
- **Gold** — SQLite star schema in `warehouse/flameguard_dw.db` (prebuilt copy
  included; rebuild any time with `python3 etl.py`).

### Star schema (`warehouse/schema.sql`)

- **Fact_Flame_Observation** — one row per study record. Measures:
  `evidence_passage_count`, `missing_field_count`,
  `oxygen_min_pct` / `oxygen_max_pct` (parsed, nullable).
- **Dim_Experiment** — BASS-II, BASS, SAFFIRE, SAFFIRE-I, SAFFIRE-IV/V,
  SAFFIRE-VI, FLEX, SPICE, SAME, SoFIE-GEL, SLICE, ACME, Other (13 rows).
- **Dim_Material** — PMMA, SIBAL / fabric, Droplet fuels, Gas-jet fuels,
  Cellulose / polymers, Other (6 rows).
- **Dim_Environment** — gravity, pressure, oxygen and flow text (70 rows).
- **Dim_Source** — DOI, licence, source URL, file name (162 rows).
- **Dim_Date** — publication year (parsed, 143 of 186 facts).
- **Record_Status_History** — **SCD Type 2** on `verification_status`:
  a record moving preliminary → verified keeps its history
  (`valid_from` / `valid_to` / `is_current`). The loader closes the old row
  and opens a new one when a status changes.
- **Source_Register** — the 14 lineage rows, as published.
- **Load_Audit** — every load, including the refused DEMO-001 file.

`warehouse/olap_queries.sql` has 7 working OLAP queries: slice by
experiment × status, roll-up by material, oxygen-band analysis, data-quality
roll-up, drill-down (verified FLEX detail), source coverage, SCD2 check.

## Run the warehouse locally

```bash
cd warehouse
python3 etl.py                 # rebuilds flameguard_dw.db (stdlib + sqlite3 only)
sqlite3 flameguard_dw.db < olap_queries.sql
```

Verified load (2026-12-03): 10 verified-core + 176 extended facts,
14 source-register rows, 186 current SCD2 history rows.

## Run the API locally

```bash
cd api
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt   # fastapi + uvicorn
.venv/bin/uvicorn main:app                  # http://127.0.0.1:8000/docs
```

Endpoints (all tested 2026-12-03, 10 × HTTP 200 + 1 × 404 for unknown id):
`GET /`, `/experiments`, `/observations` (filters: `experiment`, `material`,
`oxygen_min`, `oxygen_max`, `verification_status`, `record_kind`),
`/observations/{study_id}`, `/olap/by-experiment`, `/olap/by-material`,
`/olap/oxygen-bands`, `/sources`, `/quality`, `/status-history/{study_id}`.

Note: the VM's system pip is blocked by a Debian-owned package, so the API is
meant to run from a venv as above.

## The live site

`frontend/` is a static single-page app (vanilla JS, no build step, no framework
CDN). It fetches the same source files live from
`raw.githubusercontent.com/mrpsyco815-cyber/FlameGuard-AI/main/data/...`
(manifest, verified core, extended set, source register CSV) — so it works with
**no backend**, on a phone, straight from GitHub Pages. If a fetch fails it shows
an error message, not a blank page. `docs/` is an identical copy of `frontend/`
because GitHub Pages serves from `/` or `/docs`.

Views: **Dashboard** (KPI cards from the live manifest), **Experiments**
(filter by experiment / material / status / text — verified vs preliminary
badged), **OLAP** (group by experiment, material, oxygen band),
**DWBI Concepts** (lake layers, ETL audit, star schema, SCD Type 2 table +
simulation, Data Vault, data marts, OLAP drill-down, streaming status),
**Data Quality** (missing-field summary + source register table), **About**
(Bronze/Silver/Gold layers, star schema, honest status).

## AI chat (LLM + RAG pipeline)

The **AI Chat** tab is a proper LLM chatbot, not just keyword replies:

1. **Retrieve** — the question is matched against the live loaded records
   (keyword scoring over title / study / experiment / material / summary);
   the top 5 records plus dataset stats become the context.
2. **Ground** — a system prompt forces the LLM to answer *only* from that
   context, cite study IDs, and say so when the data doesn't contain the
   answer. Roman Urdu questions get Roman Urdu answers.
3. **Generate** — the call goes to the provider the user chose:
   **Groq** (default, `llama-3.3-70b-versatile`, free), **Google Gemini**
   (free, `gemini-2.0-flash`), or **OpenRouter** (free models).
   Conversation memory: the last 4 exchanges are included as context.
4. **Fall back** — with no key set, or if the LLM call fails, the built-in
   local data assistant answers from the same live data and says so.

**API key:** the user pastes their own free key in the chat settings
(Groq console or Google AI Studio, ~2 minutes). The key is stored only in
that browser's `localStorage` — it is never committed to the repo and never
sent anywhere except the chosen provider. No key of ours is shipped.

## Files

```
README.md
data/            vendored source files (manifest, verified core, extended, source register)
warehouse/       schema.sql, etl.py, olap_queries.sql, flameguard_dw.db (prebuilt)
api/             main.py, requirements.txt
frontend/        index.html, app.js, styles.css   (source of truth for the site)
docs/            identical copy of frontend/ (GitHub Pages source)
```

## Related work

A PostgreSQL version of the same star schema (same 186 studies, same SCD Type 2
rules) lives at `~/workspace/your_files/flameguard-dwbi-star-schema/` — this repo
is the SQLite + API + live-dashboard implementation of the same design.
