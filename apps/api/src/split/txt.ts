/**
 * 模块：桌面兼容的未标注窗口 txt 渲染（CSV 切分计划 · 2026-12-28）
 * 职责：按桌面 export_txt.build_text 的字段顺序，把保留窗口渲染成 labels_txt/win_XXXXXX.txt 的 key=value 文本。
 * 边界：只渲染文本，不写文件、不重新计算窗口；p_* 固定为桌面 9 个动作标签，全部 0.0000。
 * 关联：split/executor.ts、split/types.ts、routes/pose-annotations.ts；参照 night_imu/code/tools/滑窗标注/export_txt.py。
 */
import { formatCst, formatCstSeconds } from './time.ts'
import { NOMINAL_SLOTS, type WindowRecord } from './types.ts'

/** 姿态标签白名单：既渲染成 p_* 字段，也作为标注接口的可选标签（服务端权威，前端不硬编码）。 */
export const POSE_LABELS = ['站', '侧躺', '走', '跑', '跳', '嗅/进食', '后退站立', '趴着', '摇头晃脑'] as const

export function txtFileName(winId: number): string {
  return `win_${String(winId).padStart(6, '0')}.txt`
}

/** 生成单个窗口的 txt；boundaryClass 为窗口槽位（60×N），updatedMs 可注入以便测试。 */
export function renderTxt(window: WindowRecord, boundaryClass = NOMINAL_SLOTS, updatedMs = Date.now()): string {
  const lines = [
    `win_id=${window.winId}`,
    `video_name=${window.videoName}`,
    `row_start=${window.rowStart}`,
    `row_end=${window.rowEnd}`,
    `t_start=${formatCst(window.startMs)}`,
    `t_end=${formatCst(window.endMs)}`,
    `quality=${window.quality}`,
    `n_rows=${window.nRows}`,
    'mode=none',
    'split=-1',
    'split_sec=-1.000',
    'left=',
    'right=',
    'whole=',
    'window_label=',
    'has_label=0',
    'partial=0',
    'has_boundary=0',
    `boundary_class=${boundaryClass}`,
    ...POSE_LABELS.map((label) => `p_${label}=0.0000`),
    `updated=${formatCstSeconds(updatedMs)}`,
  ]
  return `${lines.join('\n')}\n`
}
