/**
 * 模块：内部首页栏目配置（T05 内部首页与三栏目）
 * 职责：集中维护 了解项目 / 姿态标注 / 音频标注 的标题、说明、路由、宠物插画变体与开放状态，供顶栏与首页卡片共用。
 * 边界：只描述前端栏目与展示状态；姿态标注已接入五人标注（无多数时由管理员在抄送处理页终判），音频标注已接入超管音频候选工作台（非超管页面拒绝）；AI 问答浮窗与抄送处理入口由 AppShell 另行挂载。
 * 关联：components/AppShell.vue、views/AppHomeView.vue、views/AppAudioView.vue、router/index.ts。
 */

export type AppSectionId = 'about' | 'pose' | 'audio'
export type PetVariant = 'paw' | 'dog' | 'cat'

export interface AppSection {
  id: AppSectionId
  title: string
  description: string
  to: string
  mascot: PetVariant
  upcoming: boolean
}

export const APP_SECTIONS: readonly AppSection[] = [
  {
    id: 'about',
    title: '了解项目',
    description: '认识宠派智能科技与 Nine Axis Label 标注平台。',
    to: '/app/about',
    mascot: 'paw',
    upcoming: false,
  },
  {
    id: 'pose',
    title: '姿态标注',
    description: '逐段查看姿态窗口，五人独立标注；无多数时由管理员在抄送处理页终判。',
    to: '/app/pose',
    mascot: 'dog',
    upcoming: false,
  },
  {
    id: 'audio',
    title: '音频标注',
    description: '超管音频候选工作台：扫描受管文件夹、用 base/tuned embedding 找候选区间并预览源文件；五票标注后续开放。',
    to: '/app/audio',
    mascot: 'cat',
    upcoming: false,
  },
]
