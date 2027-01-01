# ADR-0029-数据库连接会话固定UTC

- 日期：2027-01-02
- 状态：Accepted（落实现有 ADR-0002 的“UTC 存储、本地展示”约定；修正 Prisma PG 适配器会话时区导致的时间读/筛选偏差）
- 关联：[ADR-0002](ADR-0002-postgresql-主库.md)、[ADR-0026](ADR-0026-审计扩展与超管审计查询.md)、[prisma.ts](../../apps/api/src/db/prisma.ts)、[audit.test.ts](../../apps/api/test/audit.test.ts)

## 背景

实现审计页的日期过滤时发现：数据库 `audit_log.changed_at` 实际为 `2027-01-02 03:37:55+08`（即 UTC `2027-01-01T19:37:55Z`），但 API 返回的 `changedAt.toISOString()` 却是 `2027-01-02T03:37:55.853Z`，快 8 小时；用 `to=当日 UTC 时间` 过滤会查不到刚写入的记录。

临时诊断脚本对比（均已删除，不进入仓库）显示：

- 相同连接下，`pg` 原生 `Client` 读出的 `changed_at` 为 `2027-01-01T19:38:07.737Z`（正确）；
- Prisma 7.10.1 + `@prisma/adapter-pg` 读出为 `2027-01-02T03:38:07.737Z`，且 `SHOW timezone` 为 `Asia/Shanghai`；
- 在同一 Prisma 客户端创建时给 pg 传 `options: '-c timezone=UTC'` 后，读出恢复为 `2027-01-01T19:38:07.737Z`，`SHOW timezone` 为 `UTC`。

因此这是 Prisma PG 适配器按连接会话时区处理 `timestamptz` 的读写/日期参数问题，而不是数据库里存错时间。

## 决策

1. **API 的 Prisma 连接固定会话时区为 UTC**：在 `apps/api/src/db/prisma.ts` 创建 `PrismaPg` 时传 `options: '-c timezone=UTC'`，与 ADR-0002 的“时间统一以 timestamptz/UTC 存储、前端本地展示”一致。
2. **只影响本应用连接**：不执行 `ALTER DATABASE/SYSTEM SET timezone`，不改服务器/其他工具时区，不改表结构，不改任何已存储的 `timestamptz` 值；数据库里的正确 instant 保持不变。
3. **业务日期分组仍显式指定上海时区**：个人月度活动按 `Asia/Shanghai` 计算月边界/日序列（`auth/activity.ts`），CSV 解析与展示按固定 UTC+8（`split/time.ts`），不依赖数据库会话默认时区；这些代码不改。
4. **API 时间契约不变**：接口继续用 ISO UTC 字符串（如 `toISOString()`），前端用 `toLocaleString('zh-CN')` 等转成本地时间；修复后返回的是真实 instant，不再快 8 小时。
5. **回归测试**：`audit.test.ts` 验证按 `from/to` 过滤能命中刚产生的审计事件，且返回的 `changedAt` 与当前时间相差小于 10 分钟；既有 annotations/admin-review/profile-activity 等测试继续通过。

## 备选

- **把 MySQL/服务器时区改成 UTC**：影响面超出本应用（其他工具/备份/运维可能依赖本地时区），且本轮不应改服务器配置；否决。
- **在每个路由手动减去 8 小时或改写日期字符串**：分散、易漏，且日期比较在 Prisma 查询层仍可能错；否决。
- **改成 `timestamp without time zone`**：违背 ADR-0002 的 timestamptz/UTC 口径，迁移风险大；否决。
- **只改审计查询的路由绕过 Prisma 时间处理**：只能修一个页面的筛选，标注时间/活动/终判等同样受影响；否决。

## 后果

- API 读出的 `changedAt`、`annotatedAt`、`updatedAt`、`handledAt` 等恢复为真实 UTC instant；前端显示与日期筛选回到正确本地时间。此前这些接口存在潜在 8 小时偏移（已存数据本身正确，无需回填）。
- 所有通过 Prisma 的 `Date` 查询条件也以 UTC 会话执行，避免日期范围过滤漏/重；原生 SQL/psql 不受影响。
- 该修改位于公共 Prisma 客户端创建处，影响所有 API 连接；若有外部代码用同一个 `PrismaClient` 假定 Asia/Shanghai 会话，需要自行显式指定时区（本仓库未发现此类代码）。
- 验证：隔离测试库运行 `audit.test.ts`（含日期过滤）通过；全量 API **24 文件 / 145 项通过**；无头 Edge 审计页日期筛选（今日有数据、未来为空）通过；根 typecheck/build 通过。
