"""LoversLab 鸣潮 Mod 采集主逻辑（本机运行）。

只收「鸣潮」相关的内容：
  1. 站点标签流 ``tags=wuthering waves``（准确，但依赖作者打标签）
  2. 标题搜索 ``wuthering / wuwa / 鸣潮``（覆盖没打标签的帖子）
  3. 分类列表扫一遍（默认 Other / 14），标题或简介里出现鸣潮关键词才收

站点在 Cloudflare 后面，访问层统一交给 ``LoversLabClient``（无头 Chrome）。
下载附件需要登录，见 ``[auth]``；没有账号时仍然照常采集元数据与预览图。
"""

from __future__ import annotations

import configparser
import csv
import logging
import os
import re
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import quote

from gamebanana_watcher.proxy import make_session
from kekehxl_watcher.gallery import download_images, rebuild_gallery
from kekehxl_watcher.notify import Notifier
from kekehxl_watcher.storage import Store

from .client import BASE, LoversLabClient, LoversLabError
from .columns import LOVERSLAB_COLUMNS, LOVERSLAB_UPDATE_COLUMNS
from .downloader import (
    DownloadSettings,
    enqueue_rows,
    load_settings,
    run_download,
)
from .parser import (
    looks_like_wuthering,
    parse_category_items,
    parse_file_page,
    parse_stream_items,
    row_from_file,
)

log = logging.getLogger("loverslab.poller")

BASE_DIR = Path(__file__).resolve().parent.parent
CONFIG_PATH = BASE_DIR / "config.ll.ini"

GALLERY_SPEC = {
    "link_col": "页面链接",
    "title_col": "名称",
    "tag_cols": ["日期", "作者", "分类", "版本", "下载量"],
    # LoversLab 是站内附件，没有网盘直链
    "netdisk_pairs": [],
    "thumb_size": (160, 160),
}

DOWNLOAD_TASK = "LoversLabModDownload"


def _select_cached_node(store: Store) -> None:
    """启动浏览器前，切回上次真正通过 Cloudflare 的节点。

    自动选择/延迟排序经常落到被站点重点挑战的机房 IP（实测日本节点
    一直停在 Just a moment）。把成功过的节点记下来，下次优先用它。
    """
    good = str(store.state.get("good_node") or "").strip()
    if not good:
        return
    try:
        from gamebanana_watcher.clash import current_selection, select_node

        current = current_selection()
        if current.get("node") != good:
            select_node(str(current.get("group") or "GLOBAL"), good)
            log.info("已切到上次验证可用的节点：%s", good)
    except Exception as exc:  # noqa: BLE001 - 节点名失效时继续用当前节点
        log.warning("恢复上次可用节点失败（不影响采集）：%s", exc)


def _remember_good_node(store: Store) -> None:
    try:
        from gamebanana_watcher.clash import current_selection

        node = str(current_selection().get("node") or "").strip()
        if node:
            store.state["good_node"] = node
    except Exception:  # noqa: BLE001
        pass


def _acquire_run_lock(name: str = "state.ll.run.lock"):
    """同一时间只允许一个 LoversLab 浏览器进程。

    两个进程共用 ``.ll-profile`` 时，Chrome 的 profile 锁会让后启动的实例
    直接失败，表象常常是「Cloudflare 过不去」。计划任务与手动排查同时跑是
    很容易发生的，所以用文件锁挡住。
    """
    path = BASE_DIR / name
    fh = open(path, "a+b")
    try:
        if os.name == "nt":
            import msvcrt

            fh.seek(0)
            msvcrt.locking(fh.fileno(), msvcrt.LK_NBLCK, 1)
        else:  # pragma: no cover - 本机是 Windows
            import fcntl

            fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        fh.close()
        return None
    fh.seek(0)
    fh.truncate()
    fh.write(str(os.getpid()).encode("ascii", "ignore"))
    fh.flush()
    return fh


# ---------------------------------------------------------------- 配置


def load_config(path: Path | str = CONFIG_PATH) -> configparser.ConfigParser:
    cfg = configparser.ConfigParser()
    if not Path(path).exists():
        raise SystemExit(f"缺少配置文件 {path}（可复制 config.ll.example.ini）")
    cfg.read(path, encoding="utf-8")
    return cfg


def _abs_path(raw: str, default: str = "") -> Path:
    text = (raw or default).strip()
    p = Path(text)
    return p if p.is_absolute() else BASE_DIR / p


def build(
    cfg: configparser.ConfigParser, *, role: str = "watch"
) -> tuple[dict[str, Any], Store, Notifier, dict[str, Any]]:
    site = cfg["site"]
    poll = cfg["poll"] if cfg.has_section("poll") else None
    source_name = site.get("source_name", "LoversLab").strip() or "LoversLab"

    out_root = Path(cfg["storage"].get("out_dir", "out"))
    if not out_root.is_absolute():
        out_root = BASE_DIR / out_root

    net = cfg["net"] if cfg.has_section("net") else None
    from gamebanana_watcher.proxy import prepare_proxy, resolve_proxy

    proxy = resolve_proxy(
        net.get("proxy", "auto") if net else "auto",
        autostart=net.getboolean("autostart", False) if net else False,
        app_path=(net.get("app_path", "").strip() or None) if net else None,
        wait_seconds=net.getint("autostart_wait", 40) if net else 40,
    )
    if proxy:
        # 403 = Cloudflare 挑战，说明代理到上游是通的；不算节点故障
        proxy = prepare_proxy(
            proxy,
            f"{BASE}/",
            max_status=404,
            autoswitch=net.getboolean("auto_switch_node", True) if net else True,
        )
    log.info("代理：%s", proxy or "直连（LoversLab 直连通常不通）")

    auth = cfg["auth"] if cfg.has_section("auth") else None
    # 采集和下载用**两个独立 profile**：下载一份几十 MB 的附件可能要跑很久，
    # 共用一个 profile 时文件锁会让每 20 分钟的采集任务整轮跳过（实测 00:39 那轮
    # 就被下载任务挡掉了）。两个 profile 各自持有自己的登录态与 clearance。
    if role == "download":
        profile_key, profile_default = "profile_dir_download", ".ll-profile-download"
    else:
        profile_key, profile_default = "profile_dir", ".ll-profile"
    profile_dir = _abs_path(
        auth.get(profile_key, profile_default) if auth else profile_default,
        profile_default,
    )
    client_kwargs = {
        "profile_dir": profile_dir,
        "proxy": proxy,
        "headless": True if not auth else auth.getboolean("headless", True),
        "timeout": poll.getint("http_timeout", 60) if poll else 60,
        "cf_wait": poll.getint("cf_wait_seconds", 90) if poll else 90,
        "cf_retries": poll.getint("cf_retries", 2) if poll else 2,
        "rotate_on_fail": net.getboolean("rotate_on_cf_fail", True) if net else True,
        "email": auth.get("email", "").strip() if auth else "",
        "password": auth.get("password", "").strip() if auth else "",
        "channel": (auth.get("browser_channel", "chrome") if auth else "chrome").strip() or "chrome",
    }

    store = Store(
        out_dir=out_root / source_name,
        state_file=_abs_path(cfg["storage"].get("state_file", "state.ll.json"), "state.ll.json"),
        encoding=cfg["storage"].get("csv_encoding", "utf-8-sig"),
        columns=LOVERSLAB_COLUMNS,
        id_field="file_id",
    )
    notifier = Notifier(
        key=cfg["notify"].get("serverchan_key", "") if cfg.has_section("notify") else "",
        token=cfg["notify"].get("pushplus_token", "") if cfg.has_section("notify") else "",
        enabled=cfg["notify"].getboolean("enabled", True) if cfg.has_section("notify") else False,
        proxy=proxy or "",
    )

    download = load_settings(cfg)
    download.proxy = proxy
    dl_state_path = _abs_path(download.state_file, download.state_file)

    tag = site.get("tag", "wuthering waves").strip()
    keywords = [
        s.strip()
        for s in site.get(
            "search_keywords", "wuthering waves, wuwa, 鸣潮"
        ).split(",")
        if s.strip()
    ]
    category_urls = [
        s.strip()
        for s in site.get(
            "category_urls",
            "https://www.loverslab.com/files/category/14-other/?sortby=file_submitted&sortdirection=desc",
        ).split(",")
        if s.strip()
    ]

    meta = {
        "source_name": source_name,
        "proxy": proxy,
        "client_kwargs": client_kwargs,
        "download": download,
        "dl_state_path": dl_state_path,
        "tag": tag,
        "keywords": keywords,
        "category_urls": category_urls,
        "pages": max(1, poll.getint("pages", 1)) if poll else 1,
        # IPS 搜索有 25 秒冷却（实测文案：Please wait 25 seconds …），
        # 标签流和关键词搜索都算搜索，必须间隔开，否则后几次全是 0 条。
        "search_gap": max(0, poll.getint("search_gap_seconds", 30)) if poll else 30,
        "interval_minutes": poll.getint("interval_minutes", 20) if poll else 20,
        "toast": poll.getboolean("desktop_toast", True) if poll else True,
        "notify": cfg["notify"].getboolean("enabled", True) if cfg.has_section("notify") else False,
    }
    return client_kwargs, store, notifier, meta


# ---------------------------------------------------------------- 候选


def _with_page(url: str, page: int) -> str:
    if page <= 1:
        return url
    # 搜索：&page=N；分类：/page/N/ 插在查询串之前
    if "/search/" in url:
        sep = "&" if "?" in url else "?"
        return f"{url}{sep}page={page}"
    if re_match := re.match(r"^(.*?/category/[^/]+/)(\?.*)?$", url):
        base, query = re_match.group(1), re_match.group(2) or ""
        return f"{base}page/{page}/{query}"
    sep = "&" if "?" in url else "?"
    return f"{url}{sep}page={page}"


def _tag_url(tag: str, page: int) -> str:
    url = f"{BASE}/search/?tags={quote(tag)}&updated_after=any&sortby=newest"
    return _with_page(url, page)


def _search_url(keyword: str, page: int) -> str:
    url = (
        f"{BASE}/search/?q={quote(keyword)}&quick=1"
        f"&search_in=titles&sortby=newest"
    )
    return _with_page(url, page)


def collect_candidates(client: LoversLabClient, meta: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """汇总本轮所有候选（file_id → 列表项），自带去重。"""
    found: dict[str, dict[str, Any]] = {}

    def absorb(items: list[dict[str, Any]], *, trusted: bool) -> int:
        added = 0
        for item in items:
            fid = str(item.get("file_id") or "")
            if not fid:
                continue
            item["_trusted"] = trusted
            if fid not in found:
                found[fid] = item
                added += 1
        return added

    pages = int(meta.get("pages") or 1)
    gap = int(meta.get("search_gap") or 0)
    searches = 0

    def search_fetch(url: str) -> str:
        """搜索请求之间必须停够 IPS 的冷却时间（实测 25 秒）。"""
        nonlocal searches
        html = ""
        for attempt in range(2):
            if searches and gap:
                log.info("搜索冷却：等待 %d 秒", gap)
                time.sleep(gap)
            searches += 1
            html = client.fetch(url)
            # 冷却没等够时页面是「Sorry, there is a problem」，里面一条结果都没有。
            # 直接当 0 条会误判成「今天没更新」，所以再等一轮重试。
            if "attempting another search" not in html:
                return html
            log.warning("搜索冷却未过（%s），等待后重试", "第 1 次" if attempt == 0 else "第 2 次")
        return html

    # 1) 标签流：最准，全部信任
    for page in range(1, pages + 1):
        html = search_fetch(_tag_url(meta["tag"], page))
        items = parse_stream_items(html)
        log.info("标签流第 %d 页：%d 条", page, len(items))
        if not items:
            break
        absorb(items, trusted=True)

    # 2) 标题搜索：覆盖没打标签的帖子
    for kw in meta["keywords"]:
        for page in range(1, pages + 1):
            html = search_fetch(_search_url(kw, page))
            items = parse_stream_items(html)
            log.info("标题搜索 %r 第 %d 页：%d 条", kw, page, len(items))
            if not items:
                break
            absorb(items, trusted=True)

    # 3) 分类列表：标题/简介里出现鸣潮关键词才收（不信任整页）
    for url in meta["category_urls"]:
        for page in range(1, pages + 1):
            html = client.fetch(_with_page(url, page))
            items = parse_category_items(html, category_name="")
            hits = [
                it
                for it in items
                if looks_like_wuthering(
                    " ".join(
                        [
                            it.get("名称", ""),
                            it.get("简介", ""),
                            " ".join(it.get("标签") or []),
                        ]
                    ),
                    meta["keywords"],
                )
            ]
            log.info("分类列表 %s 第 %d 页：%d 条，鸣潮命中 %d 条", url, page, len(items), len(hits))
            if not items:
                break
            absorb(hits, trusted=False)

    return found


# ---------------------------------------------------------------- 归档


def _write_update_log(store: Store, rows: list[dict[str, str]]) -> None:
    if not rows:
        return
    path = Path(store.out_dir) / "更新记录.csv"
    existing: dict[tuple[str, str], dict[str, str]] = {}
    if path.exists():
        try:
            with path.open("r", encoding=store.encoding, newline="") as fh:
                for row in csv.DictReader(fh):
                    existing[(row.get("file_id", ""), row.get("更新时间", ""))] = row
        except OSError:
            pass
    for row in rows:
        existing[(row["file_id"], row["更新时间"])] = row
    ordered = sorted(existing.values(), key=lambda r: (r.get("更新时间", ""), r.get("file_id", "")))
    with path.open("w", encoding=store.encoding, newline="") as fh:
        writer = csv.DictWriter(fh, fieldnames=LOVERSLAB_UPDATE_COLUMNS, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(ordered)


def _is_wuthering(meta_page: dict[str, Any], keywords: list[str]) -> bool:
    tags = [t.lower() for t in (meta_page.get("标签") or [])]
    if "wuthering waves" in tags:
        return True
    return looks_like_wuthering(
        " ".join(
            [
                meta_page.get("名称", ""),
                meta_page.get("简介", ""),
                " ".join(meta_page.get("标签") or []),
            ]
        ),
        keywords,
    )


def trigger_download_task() -> None:
    if sys.platform != "win32":
        return
    try:
        r = subprocess.run(
            ["schtasks", "/run", "/tn", DOWNLOAD_TASK],
            capture_output=True,
            text=True,
            timeout=20,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        if r.returncode != 0:
            log.warning("触发下载任务失败：%s", (r.stdout or r.stderr or "").strip()[:150])
        else:
            log.info("已触发下载任务 %s", DOWNLOAD_TASK)
    except Exception as exc:  # noqa: BLE001
        log.warning("触发下载任务异常：%s", exc)


def desktop_toast(title: str, body: str, seconds: int = 12) -> None:
    if sys.platform != "win32":
        return
    safe = lambda s: s.replace('"', "'").replace("\n", " ")[:400]  # noqa: E731
    script = (
        "Add-Type -AssemblyName System.Windows.Forms;"
        "Add-Type -AssemblyName System.Drawing;"
        "$n = New-Object System.Windows.Forms.NotifyIcon;"
        "$n.Icon = [System.Drawing.SystemIcons]::Information;"
        "$n.Visible = $true;"
        f'$n.ShowBalloonTip(10000, "{safe(title)}", "{safe(body)}", 1);'
        f"Start-Sleep -Seconds {seconds}; $n.Dispose()"
    )
    try:
        subprocess.run(
            ["powershell", "-NoProfile", "-Command", script],
            capture_output=True,
            timeout=seconds + 20,
        )
    except Exception as exc:  # noqa: BLE001
        log.warning("桌面通知失败：%s", exc)


# ---------------------------------------------------------------- 主循环


def poll_once(
    client: LoversLabClient,
    store: Store,
    notifier: Notifier,
    meta: dict[str, Any],
    *,
    notify: bool = True,
    force_new: bool = False,
) -> list[dict[str, str]]:
    is_first = not store.state.get("initialized", False)
    seen = store.seen_ids
    versions: dict[str, str] = store.state.setdefault("versions", {})

    candidates = collect_candidates(client, meta)
    # 这一轮页面都拿到了，说明当前出口节点能过 Cloudflare，记下来给下一轮用
    _remember_good_node(store)
    log.info("候选合计 %d 条（库内已见 %d）", len(candidates), len(seen & set(candidates)))

    new_items: list[dict[str, Any]] = []
    update_items: list[dict[str, Any]] = []
    update_ids: set[str] = set()
    for fid, item in candidates.items():
        if force_new or fid not in seen:
            new_items.append(item)
            continue
        new_v = str(item.get("版本") or "").strip()
        old_v = str(versions.get(fid) or "").strip()
        if new_v and old_v and new_v != old_v:
            update_items.append(item)
            update_ids.add(fid)

    rows: list[dict[str, str]] = []
    update_rows: list[dict[str, str]] = []
    accepted_ids: list[str] = []
    skipped_ids: list[str] = []
    now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")

    for item in new_items + update_items:
        url = item.get("页面链接") or ""
        is_update = str(item.get("file_id")) in update_ids
        try:
            page = client.fetch(url)
            meta_page = parse_file_page(page, url)
        except Exception as exc:  # noqa: BLE001 - 单条失败下一轮重试
            log.warning("文件页解析失败 %s：%s", url, exc)
            continue

        if not _is_wuthering(meta_page, meta["keywords"]):
            log.info("跳过非鸣潮条目：%s", meta_page.get("名称") or url)
            skipped_ids.append(str(item.get("file_id")))
            continue

        accepted_ids.append(str(item.get("file_id")))
        if is_update:
            old_v = versions.get(str(item.get("file_id")), "")
            update_rows.append(
                {
                    "更新时间": meta_page.get("更新时间", ""),
                    "名称": meta_page.get("名称", ""),
                    "作者": meta_page.get("作者", ""),
                    "版本": meta_page.get("版本", ""),
                    "旧版本": old_v,
                    "变化": "版本更新",
                    "页面链接": url,
                    "file_id": str(item.get("file_id")),
                    "_img_url": (meta_page.get("截图") or [""])[0],
                    "_img_urls": "\n".join(meta_page.get("截图") or []),
                    "_download_url": meta_page.get("下载地址", ""),
                }
            )
        else:
            row = row_from_file(meta_page, source=meta["source_name"], first_seen=now)
            rows.append(row)

    if is_first:
        today = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        kept = [r for r in rows if r["日期"] == today]
        if len(kept) != len(rows):
            log.info("首次运行：仅归档当天（%s），跳过 %d 条历史", today, len(rows) - len(kept))
        rows = kept

    all_seen = accepted_ids + skipped_ids
    store.mark_seen(all_seen, new=bool(rows))
    store.state["initialized"] = True
    for fid in accepted_ids:
        v = next(
            (str(it.get("版本") or "") for it in new_items + update_items if str(it.get("file_id")) == fid),
            "",
        )
        if v:
            versions[fid] = v

    if update_rows:
        _write_update_log(store, update_rows)

    if not rows and not update_rows:
        log.info("无新增、无更新")
        store.save_state()
        return []

    # 入下载队列：采集进程只负责排队，附件由独立计划任务慢慢下
    dl: DownloadSettings = meta["download"]
    if dl and dl.enabled:
        try:
            queued = enqueue_rows(rows, meta["dl_state_path"]) if rows else 0
            if update_rows:
                queued += enqueue_rows(update_rows, meta["dl_state_path"], update=True)
            if queued:
                log.info("已加入下载队列 %d 条", queued)
                trigger_download_task()
        except Exception as exc:  # noqa: BLE001
            log.warning("下载入队失败（不影响采集）：%s", exc)

    # 汇总页缩略图（每行一张，长期可用）
    try:
        got = download_images(
            rows,
            store.out_dir,
            id_field="file_id",
            url_field="_img_url",
            session=make_session(meta.get("proxy")),
        )
        if got:
            log.info("下载预览图 %d 张", got)
    except Exception as exc:  # noqa: BLE001
        log.warning("预览图下载失败：%s", exc)

    if rows:
        store.archive(rows)
    store.save_state()

    try:
        rebuild_gallery(store.out_dir, meta["source_name"], **GALLERY_SPEC)
    except Exception as exc:  # noqa: BLE001
        log.warning("HTML 表格生成失败：%s", exc)

    if notify and meta.get("notify", True):
        parts: list[str] = []
        if rows:
            top = rows[:15]
            parts.append(
                "\n".join(
                    f"- **{r['名称']}**（{r['作者']} · {r['分类']}）\n  {r['页面链接']}"
                    for r in top
                )
            )
            if len(rows) > 15:
                parts.append(f"… 另有 {len(rows) - 15} 条新增，详见汇总 CSV。")
        if update_rows:
            parts.append(
                "\n".join(
                    f"- **{r['名称']}** v{r['旧版本'] or '?'} → v{r['版本'] or '?'}\n  {r['页面链接']}"
                    for r in update_rows[:10]
                )
            )
        label = "监测已启动 · 基线" if is_first else "更新 · 发现"
        title = f"{meta['source_name']} {label} 新增 {len(rows)} · 更新 {len(update_rows)}"
        notifier.send(title, "\n\n".join(parts))
        if meta.get("toast"):
            head = "、".join([r["名称"] for r in rows[:2]] + [r["名称"] for r in update_rows[:1]])
            desktop_toast(
                f"LoversLab：新增 {len(rows)} · 更新 {len(update_rows)}",
                f"{head}{'…' if len(rows) + len(update_rows) > 3 else ''}",
            )

    log.info("本轮入库 %d 条新增、%d 条更新", len(rows), len(update_rows))
    return rows


def _open_client(client_kwargs: dict[str, Any]) -> LoversLabClient:
    client = LoversLabClient(**client_kwargs)
    client.start()
    try:
        client.ensure_login()
    except LoversLabError as exc:
        # 登录失败不阻止采集（还能拿元数据/预览图），但下载会排队等登录
        log.warning("登录失败（采集继续）：%s", exc)
    return client


def run_once() -> int:
    logging.basicConfig(
        level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s"
    )
    lock = _acquire_run_lock("state.ll.watch.lock")
    if lock is None:
        log.warning("另一个 LoversLab 采集任务正在运行，跳过本轮")
        return 0
    client: LoversLabClient | None = None
    try:
        client_kwargs, store, notifier, meta = build(load_config(), role="watch")
        _select_cached_node(store)
        client = _open_client(client_kwargs)
        poll_once(client, store, notifier, meta)
        return 0
    except Exception as exc:  # noqa: BLE001
        log.exception("未预期错误：%s", exc)
        try:
            _, _, notifier, _ = build(load_config(), role="watch")
            notifier.send_alert("LoversLab 采集失败", f"{type(exc).__name__}: {exc}")
        except Exception:  # noqa: BLE001
            pass
        return 1
    finally:
        if client is not None:
            client.close()
        lock.close()


def run_backfill() -> int:
    """把当前站点上所有鸣潮条目**重新**归档/入队一次（含已见的历史条目）。

    用于新来源第一次上线：默认首轮只归档「当天发布」的条目，站内已有的老 mod
    会被当成基线跳过，汇总目录看起来就是空的。`run_ll_backfill.py` 调用这里。
    """
    logging.basicConfig(
        level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s"
    )
    lock = _acquire_run_lock("state.ll.watch.lock")
    if lock is None:
        log.warning("另一个 LoversLab 采集任务正在运行，跳过本轮")
        return 0
    client: LoversLabClient | None = None
    try:
        client_kwargs, store, notifier, meta = build(load_config(), role="watch")
        _select_cached_node(store)
        client = _open_client(client_kwargs)
        rows = poll_once(
            client, store, notifier, meta, notify=False, force_new=True
        )
        log.info("补档完成：归档 %d 条（已加入下载队列）", len(rows))
        return 0
    except Exception as exc:  # noqa: BLE001
        log.exception("补档失败：%s", exc)
        return 1
    finally:
        if client is not None:
            client.close()
        lock.close()


def run_download_once() -> int:
    logging.basicConfig(
        level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s"
    )
    lock = _acquire_run_lock("state.ll.download.lock")
    if lock is None:
        log.warning("另一个 LoversLab 下载任务正在运行，跳过本轮")
        return 0
    client: LoversLabClient | None = None
    try:
        client_kwargs, store, _, meta = build(load_config(), role="download")
        _select_cached_node(store)
        settings: DownloadSettings = meta["download"]
        if not settings.enabled:
            log.info("下载未启用")
            return 0
        if not (client_kwargs.get("email") and client_kwargs.get("password")):
            log.warning("未配置 [auth]：只下载预览图，附件标记为 need_login")
        else:
            client = _open_client(client_kwargs)
            if not client.logged_in:
                # 登录失败时不要带着「未登录的浏览器」去下附件：
                # 每个文件都会在 expect_download 上白等两分钟才判定失败。
                log.warning("登录态不可用：附件标记 need_login，本轮只下预览图")
                client.close()
                client = None
        run_download(settings, meta["dl_state_path"], client=client)
        return 0
    except Exception as exc:  # noqa: BLE001
        log.exception("下载任务失败：%s", exc)
        return 1
    finally:
        if client is not None:
            client.close()
        lock.close()


def run_forever() -> int:
    logging.basicConfig(
        level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s"
    )
    lock = _acquire_run_lock("state.ll.watch.lock")
    if lock is None:
        log.error("另一个 LoversLab 采集任务正在运行，常驻进程退出")
        return 1
    client_kwargs, store, notifier, meta = build(load_config(), role="watch")
    _select_cached_node(store)
    interval = meta["interval_minutes"]
    log.info("LoversLab 常驻轮询启动，间隔 %d 分钟", interval)
    client = _open_client(client_kwargs)
    failures = 0
    while True:
        try:
            poll_once(client, store, notifier, meta)
            failures = 0
        except Exception as exc:  # noqa: BLE001
            failures += 1
            log.exception("采集失败（连续 %d 次）：%s", failures, exc)
            try:
                client.close()
            except Exception:  # noqa: BLE001
                pass
            try:
                client = _open_client(client_kwargs)
            except Exception as reopen_exc:  # noqa: BLE001
                log.error("浏览器重启失败：%s", reopen_exc)
        try:
            time.sleep(interval * 60)
        except KeyboardInterrupt:
            client.close()
            lock.close()
            return 0


if __name__ == "__main__":
    sys.exit(run_once())
