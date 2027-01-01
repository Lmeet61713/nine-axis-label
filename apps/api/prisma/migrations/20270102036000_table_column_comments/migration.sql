-- 模块：全表与全部字段中文备注（数据字典落库 · 2027-01-02）
-- 职责：为 8 张业务表、全部列与 user_status 枚举设置 PostgreSQL COMMENT，供 Navicat/psql 直接查看字段含义；并同步 Prisma schema 文档注释。
-- 边界：只改元数据注释，不改列、约束或业务数据；排除 Prisma 内部 _prisma_migrations 表；后续新增表/列须同时补 COMMENT 与 Prisma 注释。
-- 关联：apps/api/prisma/schema.prisma、docs/数据模型对齐.md、apps/api/prisma/README.md。

COMMENT ON TYPE "user_status" IS '账号状态枚举：active=可登录，disabled=停用';

COMMENT ON TABLE "role" IS '系统角色与权限位表（固定三角色种子；不单建权限表）';
COMMENT ON COLUMN "role"."role_id" IS '角色 ID；种子固定 1=标注员、2=管理员、3=超级管理员';
COMMENT ON COLUMN "role"."role_code" IS '角色编码；仅允许 annotator / admin / super_admin';
COMMENT ON COLUMN "role"."role_name" IS '角色中文名';
COMMENT ON COLUMN "role"."can_label" IS '一级权限：能否进入姿态标注页并提交自己的标签；三角色默认均为 true';
COMMENT ON COLUMN "role"."can_view_progress" IS '二级固定权限：查看标注员进度统计；仅 super_admin 为 true';
COMMENT ON COLUMN "role"."can_view_others_results" IS '一级可开关权限：在姿态页查看其他槽位的标签与标注人显示名；admin 默认开、annotator 默认关、super_admin 固定开（ADR-0025）';
COMMENT ON COLUMN "role"."can_import_split" IS '二级固定权限：上传 CSV 并执行切分计划；仅 super_admin 为 true';
COMMENT ON COLUMN "role"."vision_data" IS '一级可开关权限：是否默认展开标注页“当前片段”元数据（前端展示门控，不用于数据脱敏）';
COMMENT ON COLUMN "role"."can_handle_confuse" IS '一级可开关权限：查看并处理五票无多数抄送案件；admin/super_admin 默认开、annotator 默认关（ADR-0022）';
COMMENT ON COLUMN "role"."can_export_data" IS '二级固定权限（预留）：数据导出；当前仅 super_admin 为 true，导出功能尚未实现';
COMMENT ON COLUMN "role"."can_manage_users" IS '二级固定权限（预留）：账号创建管理；当前仅 super_admin 为 true；账号接口按此权限校验，完整管理界面尚未实现';

COMMENT ON TABLE "user" IS '账号表（登录名、密码哈希、显示名、角色、状态；不存明文密码）';
COMMENT ON COLUMN "user"."user_id" IS '账号 UUID 主键；账号注销后不复用';
COMMENT ON COLUMN "user"."username" IS '登录名；大小写不敏感唯一，不跨人复用';
COMMENT ON COLUMN "user"."password_hash" IS '密码哈希（scrypt，不可逆；不存明文，不写入审计或接口响应）';
COMMENT ON COLUMN "user"."display_name" IS '显示姓名/昵称';
COMMENT ON COLUMN "user"."role_id" IS '所属角色 FK → role.role_id（ON DELETE RESTRICT）';
COMMENT ON COLUMN "user"."status" IS '账号状态：active=可登录，disabled=停用';
COMMENT ON COLUMN "user"."created_at" IS '账号创建时间';
COMMENT ON COLUMN "user"."updated_at" IS '账号最近更新时间';

COMMENT ON TABLE "data_pose" IS '姿态标注窗口的 CSV 文本窗口行（与 data_video 一窗一行）';
COMMENT ON COLUMN "data_pose"."txt_id" IS '窗口文本 ID 主键（由切分计划与窗口序号形成）';
COMMENT ON COLUMN "data_pose"."source_table" IS '来源 CSV 文件名';
COMMENT ON COLUMN "data_pose"."start_ms" IS '窗口起始时间（CSV 时间轴毫秒，UTC 绝对毫秒）';
COMMENT ON COLUMN "data_pose"."end_ms" IS '窗口结束时间（开区间右端，毫秒）';
COMMENT ON COLUMN "data_pose"."video_url" IS '窗口片段兼容地址/展示用 URL；播放由 data_video 提供';
COMMENT ON COLUMN "data_pose"."created_at" IS '窗口行创建时间';
COMMENT ON COLUMN "data_pose"."video_id" IS '对应 data_video.video_id，唯一外键；一窗一行';

COMMENT ON TABLE "data_video" IS '视频窗口/切片元数据表（物化窗口有实体 clip 文件，逻辑窗口/历史数据可为未物化）';
COMMENT ON COLUMN "data_video"."video_id" IS '视频窗口自增主键';
COMMENT ON COLUMN "data_video"."raw_video" IS '来源视频/视频片段名称';
COMMENT ON COLUMN "data_video"."start_seconds" IS '窗口在源视频内的起始秒';
COMMENT ON COLUMN "data_video"."end_seconds" IS '窗口在源视频内的结束秒';
COMMENT ON COLUMN "data_video"."file_path" IS '切片或源文件路径（开发期可能为绝对路径，后续受管媒体根）';
COMMENT ON COLUMN "data_video"."url" IS '播放/引用兼容 URL（当前媒体接口以 data_video 为准）';
COMMENT ON COLUMN "data_video"."pet_size" IS '宠物体型：small=小型、large=大型；窗口分组因素';
COMMENT ON COLUMN "data_video"."segment_seconds" IS '切分窗长（秒，1–10 秒）';
COMMENT ON COLUMN "data_video"."materialized" IS 'true=存在实体切片 clips 文件；false=逻辑窗口或未物化数据';

COMMENT ON TABLE "annotation_result" IS '姿态窗口标注结果宽表（一窗一行；五票宽列、抄送标记与最终标签；管理员终判证据在独立表）';
COMMENT ON COLUMN "annotation_result"."result_id" IS '标注结果行 UUID 主键';
COMMENT ON COLUMN "annotation_result"."data_id" IS '窗口 ID，唯一外键 → data_pose.txt_id；一窗一行';
COMMENT ON COLUMN "annotation_result"."annotator_id" IS '旧单值标注人列（兼容/注销清理用；宽表新行不写）';
COMMENT ON COLUMN "annotation_result"."label" IS '当前最终标签（下游导出基字段）：满五票多数≥3写多数标签，管理员终判后写最终标签；未定稿/待终判为 NULL；不是第六票，不替代五票原始列';
COMMENT ON COLUMN "annotation_result"."annotated_at" IS '结果行创建/旧标注时间（兼容列，不用于首次完成统计）';
COMMENT ON COLUMN "annotation_result"."labeler_1" IS '五票原始标签之一（槽位1）；不同账号各占一列，满五票后冻结';
COMMENT ON COLUMN "annotation_result"."labeler_2" IS '五票原始标签之一（槽位2）；不同账号各占一列，满五票后冻结';
COMMENT ON COLUMN "annotation_result"."labeler_3" IS '五票原始标签之一（槽位3）；不同账号各占一列，满五票后冻结';
COMMENT ON COLUMN "annotation_result"."labeler_4" IS '五票原始标签之一（槽位4）；不同账号各占一列，满五票后冻结';
COMMENT ON COLUMN "annotation_result"."labeler_5" IS '五票原始标签之一（槽位5）；不同账号各占一列，满五票后冻结';
COMMENT ON COLUMN "annotation_result"."labeler_1_at" IS '槽位1首次完成时间（不可变；月度活动统计口径）';
COMMENT ON COLUMN "annotation_result"."labeler_2_at" IS '槽位2首次完成时间（不可变；月度活动统计口径）';
COMMENT ON COLUMN "annotation_result"."labeler_3_at" IS '槽位3首次完成时间（不可变；月度活动统计口径）';
COMMENT ON COLUMN "annotation_result"."labeler_4_at" IS '槽位4首次完成时间（不可变；月度活动统计口径）';
COMMENT ON COLUMN "annotation_result"."labeler_5_at" IS '槽位5首次完成时间（不可变；月度活动统计口径）';
COMMENT ON COLUMN "annotation_result"."labeler_1_user_id" IS '槽位1不可变标注人 user_id（FK→user；追责/计件归属）';
COMMENT ON COLUMN "annotation_result"."labeler_2_user_id" IS '槽位2不可变标注人 user_id（FK→user；追责/计件归属）';
COMMENT ON COLUMN "annotation_result"."labeler_3_user_id" IS '槽位3不可变标注人 user_id（FK→user；追责/计件归属）';
COMMENT ON COLUMN "annotation_result"."labeler_4_user_id" IS '槽位4不可变标注人 user_id（FK→user；追责/计件归属）';
COMMENT ON COLUMN "annotation_result"."labeler_5_user_id" IS '槽位5不可变标注人 user_id（FK→user；追责/计件归属）';
COMMENT ON COLUMN "annotation_result"."is_confuse" IS '满五票且最高众数≤2 的抄送标记；管理员处理后仍为 true，已处理由终判行是否存在推导';
COMMENT ON COLUMN "annotation_result"."confuse_at" IS '触发抄送的时间；与 is_confuse 同空同有';
COMMENT ON COLUMN "annotation_result"."labeler_1_updated_at" IS '槽位1最近改标签时间（乐观 token expectedUpdatedAt，不用于月度统计）';
COMMENT ON COLUMN "annotation_result"."labeler_2_updated_at" IS '槽位2最近改标签时间（乐观 token expectedUpdatedAt，不用于月度统计）';
COMMENT ON COLUMN "annotation_result"."labeler_3_updated_at" IS '槽位3最近改标签时间（乐观 token expectedUpdatedAt，不用于月度统计）';
COMMENT ON COLUMN "annotation_result"."labeler_4_updated_at" IS '槽位4最近改标签时间（乐观 token expectedUpdatedAt，不用于月度统计）';
COMMENT ON COLUMN "annotation_result"."labeler_5_updated_at" IS '槽位5最近改标签时间（乐观 token expectedUpdatedAt，不用于月度统计）';

COMMENT ON TABLE "admin_annotation_result" IS '普通管理员终判独立表（label_type=0 姿态、1 音频预留；不改五票、不计件、不是第六票）';
COMMENT ON COLUMN "admin_annotation_result"."admin_result_id" IS '管理员终判行 UUID 主键';
COMMENT ON COLUMN "admin_annotation_result"."label_type" IS '来源类型：0=姿态窗口，1=音频区间（预留，当前接口不接受）';
COMMENT ON COLUMN "admin_annotation_result"."source_id" IS '来源实体 ID：label_type=0 时为 annotation_result.data_id；1 预留音频 ID';
COMMENT ON COLUMN "admin_annotation_result"."final_label" IS '管理员终判最终标签；不改写五票，管理员不是第六票';
COMMENT ON COLUMN "admin_annotation_result"."handled_by_user_id" IS '处理管理员 user_id（FK→user；保留追责）';
COMMENT ON COLUMN "admin_annotation_result"."handled_at" IS '终判提交时间';

COMMENT ON TABLE "audit_log" IS '共享只增审计表（标注结果/管理员终判/角色权限触发器 + 登录/账号/切分等应用事件；不按模块分表）';
COMMENT ON COLUMN "audit_log"."audit_id" IS '审计记录 BIGSERIAL 主键';
COMMENT ON COLUMN "audit_log"."entity_type" IS '实体类型（annotation_result/admin_annotation_result/role/auth/user/split_plan 等）';
COMMENT ON COLUMN "audit_log"."entity_id" IS '实体业务键（标注 data_id、终判 source_id、role_code、用户名、user_id、planId 等）';
COMMENT ON COLUMN "audit_log"."action" IS '动作码（触发器 INSERT/UPDATE/DELETE；应用 LOGIN_OK/LOGIN_FAILED/PASSWORD_CHANGE/CREATE/CONFIRM/CANCEL 等，≤16 字符）';
COMMENT ON COLUMN "audit_log"."old_row" IS '变更前快照 JSON；应用事件只存白名单字段；无变更前快照时不写';
COMMENT ON COLUMN "audit_log"."new_row" IS '变更后快照 JSON；应用事件只存白名单字段（不含密码、哈希、Cookie、密钥）';
COMMENT ON COLUMN "audit_log"."actor_user_id" IS '应用操作者 user_id；直接 SQL 改库时为空；不建 FK 以保留已删账号历史';
COMMENT ON COLUMN "audit_log"."db_user" IS '执行该变更的数据库用户（current_user）';
COMMENT ON COLUMN "audit_log"."changed_at" IS '审计记录时间（clock_timestamp）';

COMMENT ON TABLE "salary_counter" IS '用户计件计数器（纯累计条数，不含金额、周期或良率）';
COMMENT ON COLUMN "salary_counter"."user_id" IS '用户 ID 主键（FK→user）';
COMMENT ON COLUMN "salary_counter"."annotated_count" IS '累计计件条数：首次占空槽 +1；改标签、管理员终判不重复计数';
COMMENT ON COLUMN "salary_counter"."updated_at" IS '最近更新时间';
