"""audio_dog 单元测试包（音频 Phase 0）。

模块名：audio_dog.tests
职责：聚合契约/音频 IO/评分数值/资产校验/模型集成与 CLI 测试。
边界：测试不访问数据库、不起 HTTP 服务、不修改仓库外数据；模型集成测试在权重缺失时自动跳过。
关联：services/inference/audio_dog/README.md
"""
