#!/usr/bin/env python3
"""手工把指定 GameBanana mod 重新排进下载队列（可选立刻下载一轮）。

用途：更新条目已经跑完（status=done），但落盘内容需要重做一次 —— 例如
2026-12-02 之前 `更新/` 目录按 URL 复用旧图，结果只有附件没有预览图；
改完 `update_images` 后要把那一条重排一遍才补得回图。

    py -3.12 requeue_gb_mod.py --id 732419 --dry-run
    py -3.12 requeue_gb_mod.py --id 732419            # 重排 + 立即下载一轮
    py -3.12 requeue_gb_mod.py --id 732419 --id 123 --no-run   # 只重排

重排会把该条目标成 is_update（原日期记进 update_of），并清空旧规划；
`--run` 时用 `max_items=<条数>` 只跑这几条，不动队列里其它条目。
"""

from __future__ import annotations

import argparse
import logging
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from gamebanana_watcher.downloader import process_queue, requeue_updates
from gamebanana_watcher.poller import build, load_config


def main() -> int:
    ap = argparse.ArgumentParser(description="重排 GameBanana 下载队列里的指定 mod")
    ap.add_argument("--id", action="append", required=True, dest="ids",
                    help="mod_id，可重复传")
    ap.add_argument("--dry-run", action="store_true", help="只打印，不改状态")
    ap.add_argument("--no-run", action="store_true", help="只重排，不执行下载")
    args = ap.parse_args()

    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
    )
    log = logging.getLogger("gb.requeue")

    cfg = load_config()
    client, store, notifier, meta = build(cfg)
    dl = meta["download"]
    state_path = meta["dl_state_path"]

    ids = [str(x).strip() for x in args.ids if str(x).strip()]
    if args.dry_run:
        log.info("[dry-run] 将重排：%s（状态文件 %s）", ", ".join(ids), state_path)
        return 0

    changed = requeue_updates(ids, state_path)
    log.info("已重排 %d 条：%s", len(changed), ", ".join(changed) or "-")
    missing = sorted(set(ids) - set(changed))
    if missing:
        log.warning("以下 mod 不在队列里（先跑一次采集）：%s", ", ".join(missing))
    if args.no_run or not changed:
        return 0

    stats = process_queue(
        client, dl, state_path, Path(store.out_dir), notifier,
        max_items=len(changed),
    )
    log.info("下载任务结束：%s", stats)
    return 0


if __name__ == "__main__":
    sys.exit(main())
