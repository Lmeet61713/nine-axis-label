"""``python -m audio_dog`` 入口（音频 Phase 0）。

模块名：audio_dog.__main__
职责：把包入口转发到 audio_dog.cli.main（含 verify-assets/analyze/pairwise/score-refs/segment），并以其返回码退出。
边界：只做入口转发，不含业务逻辑。
关联：services/inference/audio_dog/README.md
"""

from __future__ import annotations

import sys

from .cli import main


if __name__ == "__main__":
    sys.exit(main())
