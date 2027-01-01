-- 模块：annotation_result.label 最终标签回填与索引（2027-01-02）
-- 职责：把历史管理员终判（label_type=0）与满五票多数≥3 的最终标签写入 annotation_result.label；label 成为下游导出用的当前最终标签。
-- 边界：不改五票列、管理员终判表或计件；未定稿/抄送未处理保持 NULL；若发现无法归类的旧 label 非空值，迁移主动报错避免静默覆盖。
-- 关联：docs/adr/ADR-0028、docs/数据模型对齐.md、apps/api/src/routes/pose-annotations.ts、routes/admin-annotations.ts。

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM annotation_result ar
    WHERE ar.label IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM admin_annotation_result a
        WHERE a.label_type = 0 AND a.source_id = ar.data_id
      )
      AND NOT (
        ar.labeler_1 IS NOT NULL AND ar.labeler_2 IS NOT NULL AND ar.labeler_3 IS NOT NULL
        AND ar.labeler_4 IS NOT NULL AND ar.labeler_5 IS NOT NULL
        AND (
          SELECT max(cnt) FROM (
            SELECT count(*) AS cnt
            FROM (VALUES (ar.labeler_1), (ar.labeler_2), (ar.labeler_3), (ar.labeler_4), (ar.labeler_5)) AS votes(label)
            GROUP BY votes.label
          ) AS grouped
        ) >= 3
      )
  ) THEN
    RAISE EXCEPTION 'annotation_result.label has non-null value without a final result; review legacy data before migration';
  END IF;
END;
$$;

WITH vote_counts AS (
  SELECT ar.result_id, votes.label, count(*) AS cnt
  FROM annotation_result ar
  CROSS JOIN LATERAL (VALUES (ar.labeler_1), (ar.labeler_2), (ar.labeler_3), (ar.labeler_4), (ar.labeler_5)) AS votes(label)
  WHERE ar.labeler_1 IS NOT NULL AND ar.labeler_2 IS NOT NULL AND ar.labeler_3 IS NOT NULL
    AND ar.labeler_4 IS NOT NULL AND ar.labeler_5 IS NOT NULL
  GROUP BY ar.result_id, votes.label
)
UPDATE annotation_result ar
SET label = vote_counts.label
FROM vote_counts
WHERE ar.result_id = vote_counts.result_id
  AND vote_counts.cnt >= 3;

UPDATE annotation_result ar
SET label = a.final_label
FROM admin_annotation_result a
WHERE a.label_type = 0
  AND a.source_id = ar.data_id;

CREATE INDEX "annotation_result_label_idx" ON "annotation_result" ("label");