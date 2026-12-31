/**
 * 模块：姿态窗口首帧海报路径（姿态标注预览 · 2026-12-31）
 * 职责：约定实体切片（.../<组名>/clips/win_XXXXXX.mp4）对应的首帧 JPG 路径（同组 posters/win_XXXXXX.jpg），供 poster 路由与回填脚本共用。
 * 边界：只做路径约定；不生成图片、不读数据库、不改 schema；同组目录结构与 split/groups.ts 的受管结构一致。
 * 关联：routes/pose-clips.ts、scripts/backfill-pose-posters.ts、web AppPoseView.vue；docs/视频切片参数取舍指南.md §7。
 */
import { basename, dirname, resolve } from 'node:path'

/** 由切片绝对路径推导同组 posters 目录下的首帧 JPG 路径。 */
export function posterPathForClip(clipPath: string): string {
  const fileName = basename(clipPath).replace(/\.mp4$/i, '.jpg')
  return resolve(dirname(clipPath), '..', 'posters', fileName)
}
