# model_data/split-test

## 当前内容

CSV 切分「去重 / 冲突 / 不合规」手动测试用的小样例（2026-12-31 生成，从 `model_data/csv/qiqi_large_20261228123023.csv` 截取 360 行，每组 6 秒 → 3 个 2 秒窗口）：

- `csv/qiqi_large_20261228123024.csv`：基线样本，数据时间 12:30:24.000 – 12:30:29.983 → 窗口 24–26 / 26–28 / 28–30
- `csv/qiqi_large_20261228123028.csv`：追加样本，数据时间 12:30:28.000 – 12:30:33.983 → 窗口 28–30（与基线重叠）+ 30–32 / 32–34（新增）
- `csv/bad_name.csv`：不合规文件名样例（内容同基线）
- `video/qiqi_large_20261228123023.mp4`：大样例视频副本（文件名锚点 12:30:23，可覆盖 24–30 的窗口）
- `video-mixed/`：在 `qiqi_large` 视频旁混入一个 `qiqi_small_20261228123023.mp4`，用于测试组名不一致 / 跳过
- `out-dirty/readme.txt`：脏输出根样例（用于测试 `OUTPUT_NOT_MANAGED`）

## 边界

仅作手动测试样例，不参与构建、不被服务自动读取；测试完成后可删除各 `out-*` 目录（数据库里对应行请另行清理或让 AI 协助）。测试步骤与每一步的预期见 [docs/切分测试用例清单.md](../../docs/切分测试用例清单.md)。

## 使用方式

页面 `/app/data/import`：上传 `csv/` 里的 CSV → 视频文件夹填 `D:\mmmmmmmmmmmmmmmm\nine-imu-label\model_data\split-test\video` → 输出文件夹填 `...\model_data\split-test\out-a` → 扫描 → 审阅 → 确认。
