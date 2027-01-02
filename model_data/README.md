# model_data

## 当前内容

CSV 切分计划与姿态切片预览的测试样例数据，随仓库提交以便拷贝后直接复现：

- `csv/模拟原始数据_60Hz_30秒_1800行.csv`：样例 CSV 数据。
- `output/labels_txt/win_000000.txt` ~ `win_000013.txt`：确认切分后生成的 14 个窗口标签文件。
- `video/20261228123023.mp4`、`video/20261228123024.mp4`：样例视频，随仓库提交。
- `video/20261228123025.mp4`：约 102 MiB，超过 GitHub 100 MiB 单文件限制，**仅保留本地**，已在 `.gitignore` 中忽略，不随仓库提交。
- `audio_model/`（2027-01-02，音频 Phase 0）：狗声推理所需的最小受管资产（共享 BEATs、活跃狗头 `dog-v2-beats6-20261209`、动物/物种门控与配置，共 10 个运行时文件 + SHA 清单）；权重文件走 Git LFS，**不是**完整模型包，不包含猫头/旧 dog-v1/语音回应语料；许可与来源见其 `THIRD_PARTY_NOTICES.md`，上游模型包无 LICENSE 文件。
- `audio_samples/`（2027-01-02，音频 Phase 0）：17 段 BigSoundBank CC0 1.0 小样例（10 段狗声 + 7 段非狗声，附 `samples.json`、来源/许可证据与 SHA）；**仅证据与管线验证，不是正式评测集，不含正式 10 条参考音频**。
- `audio_references/`（2027-01-02，音频候选切分）：`temporary-cc0-3-v1.json` 临时参考集 manifest（D02/D04/D10 三条 CC0 样例，`status=temporary`、非正式 10 条），供 `audio_dog segment` 与 API 默认调用；正式参考到位后须新建版本、重新校准阈值，不能覆盖此清单冒充正式。
- `virce/`：用户提供的真实环境视频/音频，**仅本地验证，不入库**（`.gitignore` 已忽略；未复制其音视频或转写内容到仓库/文档）。

## 边界

`audio_model` 由 `audio_dog`/音频 API 加载并校验 SHA，`audio_references` 是当前临时参考集，音频工作台会扫描本目录下的受管文件夹；其余样例仅作测试与人工验证。**不要在此目录存放密钥；真实业务视频/音频放在本地受管目录且不入库**（`virce/` 是用户本地真实视频，已忽略）。

## 使用方式

在 CSV 切分计划页面选择本目录的 CSV 与 `video` 文件夹，输出目录可指向 `output`（会生成 `labels_txt/win_*.txt`）。
