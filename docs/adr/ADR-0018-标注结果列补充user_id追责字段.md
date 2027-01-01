# ADR-0018-标注结果列补充 user_id 追责字段

- 日期：2027-01-01
- 状态：Accepted（补充 ADR-0017，不取代；`user_id` 归属保持有效，`labeler_N_at` 首次完成语义与 `labeler_N_updated_at` 乐观 token 由 [ADR-0022](ADR-0022-五人众数抄送与管理员终判.md) 补充）
- 关联：[ADR-0017](ADR-0017-多标注员结果列与逐窗写入.md)、[数据模型对齐](../数据模型对齐.md)、[性能记录-标注写入](../性能记录-标注写入.md)、[labelerSlot.ts](../../apps/api/src/auth/labelerSlot.ts)

## 背景

用户提出：标注结果要用于**计算工资与追责**；当前 `annotation_result` 只有 `labeler_1..5`（标签）与 `labeler_1_at..5_at`（时间），只能靠“`labeler_N` 列固定对应 `labeler_N` 账号”的约定推断标注人，用户名可变、账号可停用/改名，无法作为可靠追责与工资核对依据。用户确认“更新表字段”，补记录标注人 `user_id`。

## 决策

1. **新增 5 个不可变标注人列**：`annotation_result.labeler_1_user_id`～`labeler_5_user_id`（`UUID NULL`，外键 → `user.user_id`，`ON DELETE RESTRICT`，各建索引）。
2. **一致性 CHECK**：每个槽位增加 `labeler_N`、`labeler_N_at`、`labeler_N_user_id` 三者同空同有的 CHECK（`annotation_result_labeler_N_trace_check`），避免出现“有标签无标注人/无时间”的记录。
3. **回填现有结果**：按固定账号映射把现有 `labeler_N` 非空行的 `labeler_N_user_id` 回填为 `labeler_N` 账号的 `user_id`（当前 1 行：`labeler_1='站'` → labeler_1 的 user_id）；回填失败则迁移 `RAISE EXCEPTION`。
4. **写入/读取按 user_id 归属**：
   - `PUT /api/pose/clips/:videoId/annotation` 首次占列/改标签时同事务写入 `labeler_N_user_id = viewer.userId`；若该列已有标签且 `labeler_N_user_id` 为其他用户，返回 `409 COLUMN_WRITE_CONFLICT`，防止串改追责记录。
   - `GET /api/pose/clips` 的“我的标注/`slotNo`”改为按 `labeler_N_user_id === viewer.userId` 查找，不再依赖用户名推断；`nextSlot` 仍按 labeler_N 账号可写列返回。
   - `auth/activity.ts` 按 `labeler_N_user_id = userId` 找对应 `labeler_N_at` 统计（同时保留旧 `annotator_id` 兼容查询）。
   - `DELETE /api/auth/me` 按 `labeler_N_user_id = userId` 清空对应槽位（标签/时间/user_id），不删整行以保留其他标注员结果。
5. **工资/追责核对**：任意标注员的实际结果数可直接核对：
   ```sql
   SELECT
     (SELECT count(*) FROM annotation_result WHERE labeler_1_user_id = $1) +
     (SELECT count(*) FROM annotation_result WHERE labeler_2_user_id = $1) +
     (SELECT count(*) FROM annotation_result WHERE labeler_3_user_id = $1) +
     (SELECT count(*) FROM annotation_result WHERE labeler_4_user_id = $1) +
     (SELECT count(*) FROM annotation_result WHERE labeler_5_user_id = $1) AS actual_count;
   ```
   与 `salary_counter.annotated_count` 对照即可发现漏计/重复计。
6. **基准复测**：给基准脚本补 `labeler_1_user_id` 后重跑（PostgreSQL 16.10 本机，200 窗，临时数据已清理）：逐窗单条 200 事务总耗时 **121.36 ms**（P50 0.58 / P95 0.86 / Max 1.05 / 平均 0.61 ms/窗）；批量 5 条 40 事务总耗时 **29.53 ms**（P50 0.73 / P95 0.96 / Max 1.07 / 平均 0.15 ms/窗）。结论不变：保持逐窗即时写入，不做批量/集群。

## 备选与拒绝原因

- **只靠列号/用户名约定追责**：用户名可改、账号可迁移，无法证明当时标注人；工资与追责需要的不可变标识必须落库。
- **只加一个总 `user_id` 列**：一窗一行宽表有 5 个槽位，单个列无法表达 5 位标注员各自归属；必须每槽位一个 `user_id`。
- **提前规范化成多行结果表**：当前按用户要求先用宽表快速验证；后续做 5 人正式平均/聚合时可再规范化迁移，届时 `labeler_N_user_id` 可直接迁移为结果行 `user_id`。

## 后果

- `annotation_result` 每个槽位具备“标签 + 时间 + 标注人 UUID”三要素；现有 1 条 `labeler_1='站'` 已回填对应 `labeler_1_user_id`，`salary_counter(labeler_1)=1` 不变。
- 读写、活动统计、注销清理均以 `user_id` 为准；`labeler_1..5` 账号仍按固定列写入，其他账号只读。
- 迁移 `20270101180000_annotation_result_labeler_user_ids`（含 `down.sql`）；API 全量测试 **98 passed**（17 files，其中 `annotations.test.ts` 12 项含用户归属与串人冲突校验），根 `pnpm typecheck`/`pnpm build` 通过。
