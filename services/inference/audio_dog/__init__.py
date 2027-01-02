"""音频狗声嵌入与相似度 POC 包（音频 Phase 0）。

模块名：audio_dog（包入口）
职责：提供音频 Phase 0 的模型资产校验、逐窗 base/tuned 嵌入提取、门控/四分类概率、
     pairwise 余弦与临时参考集相似度 CLI，以及 segment 候选切分（embedding-only 相似度 + 固定规则 + 可选分数缓存）与单元测试。
边界：独立 Python 包；不接数据库、不起 HTTP 服务、不修改 services/inference/main.py；
     不替代音频标注业务服务，也不把模型输出当人工真值。
关联：docs/PRD/PRD_音频标注系统_核心功能模块方案_v0.2.md §4.2/§4.3；docs/音频Phase0-模型相似度实验.md
"""

__version__ = "0.2.0"

__all__ = ["__version__"]
