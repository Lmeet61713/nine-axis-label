# ADR-0021-CSV切分一致性与计划单实例并发

- 日期：2027-01-02
- 状态：Accepted
- 关联：[ADR-0015](ADR-0015-CSV切分计划与data_pose窗口写入.md)、[ADR-0019](ADR-0019-标注员统一身份与动态空列占用.md)、[数据模型对齐](../数据模型对齐.md)、[executor.ts](../../apps/api/src/split/executor.ts)、[planRunner.ts](../../apps/api/src/split/planRunner.ts)、[executionState.ts](../../apps/api/src/split/executionState.ts)、[instanceLock.ts](../../apps/api/src/db/instanceLock.ts)

## 背景

用户希望修复 CSV 切分中断、事务锁与进程问题。旧实现先在 staging 写 txt/clips/posters，再提交 `data_pose`/`data_video` 数据库事务，随后逐文件发布并写 registry/计划状态：数据库先于文件可见，崩溃会留下幽灵行；组快照只看 labels_txt，txt 已齐但 clips/posters 缺失会被当成“已完成窗口”，重扫报 NOTHING_TO_APPEND；启动直接把 scanning/executing 标 failed；计划创建/确认/取消依赖进程内先查后做，无法覆盖多实例且会误伤其他实例。

## 决策

1. **文件先完成，数据库最后提交**：执行顺序为校验计划/源 → 在输出根外的固定 staging 逐窗生成并校验 txt/clips/posters → 发布最终文件并逐文件校验哈希 → **单个数据库事务**写全部 `data_video`/`data_pose` → 重建 registry/清 staging/标完成。数据库行只在最终文件齐全可读后出现。
2. **逐窗进度与持久 manifest**：计划目录写 `execution-manifest.json`（计划哈希、组目录、窗口名、阶段、哈希），staging 下每窗写带三份 SHA-256 的进度标记。重启用已完成窗口标记跳过重切；标记损坏/哈希不匹配就重做该窗口；全部哈希齐全后写 `staged`，发布阶段逐文件校验，DB 已提交则补完成而不重插。
3. **文件发布使用同卷硬链接而非覆盖/rename**：staging 与输出根为同父目录、同卷；用 `link` 创建最终文件，既有目标不覆盖、`EEXIST` 时比较哈希（相同才认作本计划已发布，不同则 `OUTPUT_CHANGED`）。staging 保留到 DB 提交后，崩溃后仍可核对/补发布。硬链接依赖文件系统支持；不支持时失败而非退化覆盖。
4. **数据库三态对账**：按本计划 txtId 查询：`none` 可续跑/回滚；`all` 视为已提交，校验/补文件后补完成；`partial` 或提交结果不可判定时**不删任何文件/行**，保持 `executing` 阻塞态（error `RECOVERY_PENDING`），由启动/取消对账，不把不确定当成失败。
5. **清理只针对可证实的本计划文件**：只有 manifest 记录且当前哈希匹配的最终文件才可删除；外来/被改写目标/文件夹一律保留。失败清理后移除 manifest、标失败；无法清理则保留阻塞态，不假标 failed。取消 failed 计划先做同样的对账/清理再删计划目录；运行中的扫描/执行仍不可取消。
6. **组快照完整性**：`readGroupSnapshot(..., requireArtifacts: true)` 校验每个已有 txt 对应的 clips/posters 存在，缺失报 `OUTPUT_INCOMPLETE`；registry 重建不因历史不完整组阻断展示（缺片问题由扫描/执行前校验负责）。`diffWindows` 改为对 planned/existing 真实 `endMs` 双指针判交叠，移除 2 秒常量依赖。
7. **计划生命周期互斥**：`planRunner` 用 Promise 队列串行化创建、确认、取消、扫描/执行收尾与启动对账。CSV 上传/解析/临时文件在锁外；最后一次 “是否已有活动计划” 检查、创建计划目录、写 scanning、登记扫描必须在同一临界区（`createSplitPlan`）；确认的 pending→executing 与执行占位同锁；取消检查执行占位，修掉确认占位窗口被删目录。长扫描/执行本体不持锁。
8. **单实例 API**：`server.ts` 启动时用独立 pg 会话连接获取 session advisory lock（`pg_try_advisory_lock(hashtextextended('nine-axis-label:api-instance',0))`），带 8 秒重试兼容开发热重启；拿不到即退出，连接丢失即退出，优雅关闭释放。启动先拿锁再 `reconcileInterruptedPlans()`，最后才监听；本轮明确**只支持一个 API 实例**，不建 DB 计划表/租约/worker，多实例不做。
9. **启动对账保守策略**：scanning 无执行产物标 failed `INTERRUPTED`；executing 有 manifest 则续跑并在 DB 已提交时补完成；旧 executing 无 manifest 保持 `executing` + `LEGACY_RECOVERY_REQUIRED` 阻塞，不猜测清理；manifest 损坏/路径组名异常同样保留阻塞。长中断计划在 listen 前续跑，可能延迟 API 就绪。
10. **registry 失败不是数据失败**：DB 提交后重建 `collections.txt` 失败只记录警告；staging 清理失败同样不影响已提交数据，后续启动仍可清理/补 registry。

## 备选与拒绝原因

- **保持“DB 先提交、文件后发布”再补补偿**：崩溃/断电/进程被杀时补偿不可靠，会留下幽灵窗口；拒绝。
- **客户端缓存/边切边写库**：浏览器/客户端不是权威真值，边切边写增加去重与可见性压力；拒绝。
- **中断直接删全部进度**：几十分钟视频切到一半会全部丢失；采用磁盘进度续切，只有源/计划/输出变化或 staging 损坏才清理重扫。
- **发布用直接 rename**：rename 在目标存在时可能覆盖（Windows/POSIX 语义差异），且把 staging 移走会影响崩溃后补文件；采用同卷硬链接 + 哈希确认，不会覆盖。
- **每个计划在 DB 建表/租约以支持多实例**：涉及状态机、租约续期、fencing、回收和前端状态，超出本轮；单实例 advisory lock 先保证不出现“两个实例同时改计划”。

## 后果

- 用户可见的窗口不会在文件缺失时出现；长时间切分中断可按窗口续切/补发布，数据库已提交但状态未写也能补完成；取消 failed 计划不再先销毁证据。
- 失败/冲突可明确区分：源/计划/输出被改 → 安全失败并清理本计划文件；DB 部分行/不明 → 阻塞待对账；registry 失败不影响完成。
- 限制与残留：硬链接要求同卷且支持链；启动对账在 listen 前可能延迟服务；旧 executing 无 manifest 仍会阻塞新计划需人工处理；执行中不能取消；UI 仍主要以 status 展示，阻塞 executing 的错误提示需看错误字段/日志；绕过 `server.ts` 自建 API 进程不受单实例锁保护；本轮不承诺掉电级 fsync。
- 测试：隔离测试库全量 API **23 文件 / 133 项通过**（含真实 ffmpeg 的切分全流程 11 项、恢复/对账/单实例/共享审计/标注并发等）；新增 `split-recovery-db.test.ts`、`split-reconcile.test.ts`、`instance-lock.test.ts`、`split-recovery.test.ts` 等。所有验证不改业务库账号/密码；主库迁移前已备份。
