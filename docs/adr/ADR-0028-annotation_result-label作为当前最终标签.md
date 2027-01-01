# ADR-0028-annotation_result-label作为当前最终标签

- 日期：2027-01-02
- 状态：Accepted（修订 ADR-0017/0018/0022 中把 `annotation_result.label` 仅视为旧兼容列的说明；不改变五票、管理员终判独立表与计件规则）
- 关联：[ADR-0017](ADR-0017-多标注员结果列与逐窗写入.md)、[ADR-0022](ADR-0022-五人众数抄送与管理员终判.md)、[数据模型对齐](../数据模型对齐.md)、[pose-annotations.ts](../../apps/api/src/routes/pose-annotations.ts)、[admin-annotations.ts](../../apps/api/src/routes/admin-annotations.ts)

## 背景

当前 `annotation_result` 用 `labeler_1..5` 保存五票原始标签，满五票最高众数≥3 时由读取逻辑推导“多数定稿”，最高众数≤2 时进入抄送、由普通管理员在 `admin_annotation_result` 写下终判。旧的单值列 `label` 在 2027-01-01 多标注员改造后被定义为兼容列，新行不再写入，因此数据库中 `label` 全部为 NULL。

用户指出后续导出数据会基于这个 `label` 字段，并明确要求：① 普通管理员完成终判后，把最新结果写入 `label`；② 五人写完后最高众数≥3，也直接写入 `label`。

## 决策

1. **语义**：`annotation_result.label` 改为“当前最终标签快照”，是下游导出的基础字段。它不是第六票，不替代 `labeler_1..5` 原始票；未定稿（未满五票）与抄送待终判时保持 NULL。
2. **第五票同事务写入**：五票齐全时在同一事务计算最高众数；多数≥3 写 `label=多数标签`；多数≤2 写 `is_confuse=true`、`confuse_at=now()`、`label=NULL`。满五票后五票冻结，不存在后续投票推翻多数的情况。
3. **管理员终判同事务同步**：处理抄送时在同一事务插入 `admin_annotation_result` 并更新 `annotation_result.label=finalLabel`。仍不改五票、不计件、不写第六列；重复或并发终判由现有行锁/唯一约束保证只成功一次，被拒绝的终判不能改写已生效的 `label`。管理员终判可以不同于五票多数（当存在多数时本不会抄送，因此当前通常发生在无多数案件）。
4. **历史回填与兼容检查**：迁移 `20270102035000_annotation_final_label` 先把满五票且最高众数≥3 的行按多数写入 `label`，再把已有 `admin_annotation_result(label_type=0)` 的最终标签覆盖写入；若发现旧的非空 `label` 既不能对应满五票多数、也没有管理员终判，则迁移主动报错，避免静默覆盖。当前业务库 `label` 全 NULL，迁移回填后仅 1 行非空（已终判案件的 `跑`），另一条抄送待终判保持 NULL。
5. **索引与回滚**：新增 `annotation_result_label_idx` 以便后续按标签筛选/导出。`down.sql` 只删除该索引，保留已写入的 `label` 最终值，避免回滚丢失终判/多数结果；如需恢复旧语义须人工决定。
6. **不新增管理员改判已定稿结果的能力**：本轮仍是一次终判、不可撤销；用户所述“重新审批”按现有“管理员处理待终判抄送案件”理解。若后续允许对已终判结果再次改判，需要新 ADR/迁移，用版本化终判记录与同步 `label` 设计，不能直接覆盖唯一终判行。
7. **读取与导出**：列表仍返回当前 `finalLabel` 等状态；后续导出以 `label` 为基字段、以 `admin_annotation_result` 与五票为证据。消费者不得再用 `labeler_N` 自行拼“最终标签”而忽略管理员终判。

## 备选

- **不存冗余，导出时实时计算**：避免冗余，但导出 SQL/下游服务要重复众数与终判逻辑，字段语义也不符合用户明确指定的“导出基于 label”；否决。
- **用触发器维护 label**：插入/更新五票列或管理员表均可触发计算，但会重复业务逻辑、事务内 actor 审计里出现额外 UPDATE，且管理员终判与五票计件规则需了解上下文；本轮由应用事务显式写入更直接。
- **把管理员终判写成第六票列**：破坏五人独立投票与计件口径，明确不做。
- **允许管理员改判并覆盖 label**：超出本轮范围；如需要另立版本化终判模型与权限审计。

## 后果

- `annotation_result.label` 从“旧兼容列”变为“当前最终标签”；旧读取逻辑不再把它当旧单值标注。旧数据若存在非空 `label`，迁移会检查其是否可由多数或终判解释，否则阻塞上报。当前库无此问题。
- 导出/下游可直接使用 `label`；未决抄送行仍为 NULL，导出时应排除或用终判状态过滤。管理员终判写入 `label` 后，若与五票不同，以 `label` 为最终标签、五票列保留原票供复核。
- 数据库迁移备份：`runtime-data/backups/nine_axis_label-before-audit-label-comments-20270102-034040.dump`；克隆库预演通过后应用业务库。迁移后 `label_nonnull=1`、五票与终判行数不变；回填更新由既有审计触发器记录（actor 为空）。
- 测试：`annotations.test.ts` 断言满五票无多数时 `label=NULL`、多数≥3 时 `label=多数标签`；`admin-review.test.ts` 断言终判前 `label=NULL`、终判后 `label=finalLabel`、重复终判失败且不改写 `label`；core-schema 旧兼容夹具更新为 `label` 可为空。全量 API **24 文件 / 145 项通过**。
