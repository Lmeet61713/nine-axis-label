/**
 * 模块：姿态窗口小集群分组与汇总（姿态小集群 · 2027-01-02）
 * 职责：定义固定 N=5 的纯分组/编号规则（新窗口按 startMs 升序、同值保持计划顺序、cluster_seq 1..5、允许短尾）、追加集群起始号计算，以及选中方案内集群范围汇总（min startSeconds / max endSeconds / clipCount）。
 * 边界：只做内存中的数据变换，不访问数据库/文件/HTTP；不创建表、不重排既有集群、不补旧短尾；真正的建集群与写 data_pose 在 split/executor.ts 的最终 DB 事务内完成。
 * 关联：split/executor.ts、routes/pose-clips.ts、web/src/views/AppPoseView.vue；ADR-0032、docs/数据模型对齐.md。
 */

/** 每个姿态小集群固定包含的连续窗口数（N=5）；追加只开新集群，旧短尾不补齐。 */
export const POSE_CLUSTER_SIZE = 5

export interface PoseClusterWindowKey {
  /** 窗口在 CSV 时间轴上的起点毫秒；同值按计划顺序稳定排列。 */
  startMs: number
}

export interface PoseClusterSlot {
  /** 本次新建集群中的 0-based 偏移；实际 cluster_no = 起始号 + clusterOffset。 */
  clusterOffset: number
  /** 集群内窗口序号 1..5。 */
  clusterSeq: number
}

export interface PoseClusterRangeRow {
  clusterId: string
  clusterNo: number
  /** 窗口播放时间轴起点（data_video.start_seconds，秒）；不是 epoch 的 data_pose.start_ms。 */
  startSeconds: number
  /** 窗口播放时间轴终点（data_video.end_seconds，秒）。 */
  endSeconds: number
}

export interface PoseClusterSummary {
  clusterId: string
  clusterNo: number
  startSeconds: number
  endSeconds: number
  clipCount: number
}

/** 本次新增窗口需要新建的集群数量：每 5 个一组，短尾单独成组；0 个窗口不建集群。 */
export function countPoseClusters(windowCount: number): number {
  if (!Number.isFinite(windowCount) || windowCount <= 0) return 0
  return Math.ceil(Math.trunc(windowCount) / POSE_CLUSTER_SIZE)
}

/** 同方案追加集群的起始号：当前 max(cluster_no) + 1；方案暂无集群时为 1。 */
export function nextPoseClusterNo(currentMax: number | null | undefined): number {
  const base = typeof currentMax === 'number' && Number.isInteger(currentMax) && currentMax > 0 ? currentMax : 0
  return base + 1
}

/**
 * 为一批新窗口分配集群偏移与集群内序号，返回数组下标与输入窗口一一对应。
 * 排序键为 startMs 升序；startMs 相同保持输入（计划）顺序，保证重复执行/审阅后编号稳定。
 * 排序后的第 r 个窗口（0-based）落在新建集群 offset=floor(r/5)、cluster_seq=(r%5)+1；短尾保留 1..k。
 */
export function planPoseClusterSlots(windows: readonly PoseClusterWindowKey[]): PoseClusterSlot[] {
  const order = windows
    .map((window, index) => ({ index, startMs: window.startMs }))
    .sort((left, right) => left.startMs - right.startMs || left.index - right.index)
  const slots: PoseClusterSlot[] = new Array(windows.length)
  order.forEach((entry, rank) => {
    slots[entry.index] = {
      clusterOffset: Math.floor(rank / POSE_CLUSTER_SIZE),
      clusterSeq: (rank % POSE_CLUSTER_SIZE) + 1,
    }
  })
  return slots
}

/**
 * 把选中方案内已分组窗口汇总为 clusters：同一 clusterId 取 min startSeconds / max endSeconds 与窗口数，按 clusterNo 升序。
 * 调用方只传已分组窗口；未分组旧/测试窗口不参与，集群列表自然为空数组。
 */
export function summarizePoseClusters(rows: readonly PoseClusterRangeRow[]): PoseClusterSummary[] {
  const byId = new Map<string, PoseClusterSummary>()
  for (const row of rows) {
    const existing = byId.get(row.clusterId)
    if (!existing) {
      byId.set(row.clusterId, {
        clusterId: row.clusterId,
        clusterNo: row.clusterNo,
        startSeconds: row.startSeconds,
        endSeconds: row.endSeconds,
        clipCount: 1,
      })
      continue
    }
    existing.startSeconds = Math.min(existing.startSeconds, row.startSeconds)
    existing.endSeconds = Math.max(existing.endSeconds, row.endSeconds)
    existing.clipCount += 1
  }
  return [...byId.values()].sort(
    (left, right) => left.clusterNo - right.clusterNo || left.clusterId.localeCompare(right.clusterId),
  )
}
