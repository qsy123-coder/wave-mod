#!/usr/bin/env python3
"""LoversLab 补档：把站内已有鸣潮条目重新归档并入下载队列。

默认首轮只归档「当天发布」的条目（避免把历史内容当新 mod 刷出来）；
新来源刚上线、汇总目录还是空的时候，手动跑一次本脚本即可补齐。
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from loverslab_watcher.poller import run_backfill

if __name__ == "__main__":
    sys.exit(run_backfill())
