#!/usr/bin/env python3
"""LoversLab 预览图 + 附件下载（由 Windows 任务计划调用）。"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from loverslab_watcher.poller import run_download_once

if __name__ == "__main__":
    sys.exit(run_download_once())
