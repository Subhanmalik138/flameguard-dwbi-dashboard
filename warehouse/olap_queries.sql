-- FlameGuard DWBI — OLAP queries (run against warehouse/flameguard_dw.db)
-- sqlite3 flameguard_dw.db < olap_queries.sql
-- All counts come from the real loaded records. Oxygen bands use the
-- percentages parsed from free-text conditions (NULL = not stated, never guessed).

-- Q1. Slice: observations by experiment x verification status
SELECT e.experiment_name,
       f.verification_status,
       COUNT(*) AS observations
FROM Fact_Flame_Observation f
JOIN Dim_Experiment e ON e.experiment_key = f.experiment_key
GROUP BY e.experiment_name, f.verification_status
ORDER BY observations DESC;

-- Q2. Roll-up: observations by material family (all experiments)
SELECT m.material_family,
       COUNT(*) AS observations,
       SUM(CASE WHEN f.verification_status = 'verified_from_opened_pdf' THEN 1 ELSE 0 END) AS verified
FROM Fact_Flame_Observation f
JOIN Dim_Material m ON m.material_key = f.material_key
GROUP BY m.material_family
ORDER BY observations DESC;

-- Q3. Oxygen-band analysis: how many observations state an oxygen range,
--     bucketed by the lowest oxygen % mentioned (drill-down by experiment)
SELECT e.experiment_name,
       CASE
         WHEN f.oxygen_min_pct IS NULL THEN 'not stated'
         WHEN f.oxygen_min_pct < 14 THEN '< 14% O2'
         WHEN f.oxygen_min_pct < 16 THEN '14-16% O2'
         WHEN f.oxygen_min_pct < 18 THEN '16-18% O2'
         WHEN f.oxygen_min_pct < 21 THEN '18-21% O2'
         ELSE '>= 21% O2'
       END AS oxygen_band,
       COUNT(*) AS observations,
       ROUND(AVG(f.oxygen_min_pct), 1) AS avg_min_o2_pct
FROM Fact_Flame_Observation f
JOIN Dim_Experiment e ON e.experiment_key = f.experiment_key
GROUP BY e.experiment_name, oxygen_band
ORDER BY e.experiment_name, oxygen_band;

-- Q4. Data-quality roll-up: evidence depth and missing fields by experiment
SELECT e.experiment_name,
       COUNT(*) AS observations,
       ROUND(AVG(f.evidence_passage_count), 1) AS avg_evidence_passages,
       ROUND(AVG(f.missing_field_count), 1) AS avg_missing_fields,
       ROUND(100.0 * SUM(CASE WHEN f.missing_field_count > 0 THEN 1 ELSE 0 END) / COUNT(*), 1)
         AS pct_with_missing_fields
FROM Fact_Flame_Observation f
JOIN Dim_Experiment e ON e.experiment_key = f.experiment_key
GROUP BY e.experiment_name
ORDER BY avg_missing_fields DESC;

-- Q5. Drill-down: verified-core detail for one experiment (change the value)
SELECT f.study_id, f.title, f.verification_status,
       f.evidence_passage_count, f.missing_field_count,
       f.oxygen_min_pct, f.oxygen_max_pct, f.moon_mars_rank
FROM Fact_Flame_Observation f
JOIN Dim_Experiment e ON e.experiment_key = f.experiment_key
WHERE e.experiment_name = 'FLEX'
  AND f.record_kind = 'verified_core'
ORDER BY f.study_id;

-- Q6. Source coverage: records per source file, and DOI coverage
SELECT COALESCE(f.source_file, 'verified core (no source_file field)') AS source_file,
       COUNT(*) AS observations,
       SUM(CASE WHEN s.doi IS NOT NULL AND s.doi <> '' THEN 1 ELSE 0 END) AS with_doi
FROM Fact_Flame_Observation f
LEFT JOIN Dim_Source s ON s.source_key = f.source_key
GROUP BY f.source_file
ORDER BY observations DESC;

-- Q7. SCD Type 2 check: current status history rows (one per study_id)
SELECT verification_status, COUNT(*) AS current_rows
FROM Record_Status_History
WHERE is_current = 1
GROUP BY verification_status;
