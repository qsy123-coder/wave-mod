"""LoversLab 原图 + Mod 附件本地化（本机运行）。

与 GameBanana 的下载器同构，但附件必须走**浏览器会话**：
``?do=download`` 对游客返回「没有权限」，只有登录后的 Chrome 才能拿到文件。
预览图是 ``static.loverslab.com`` 上的公开图片，用普通 requests 下载即可。

目录约定（与 GameBanana 一致）：
    <dest_dir>/W-YYYY.MM.DD/LoversLab/<Mod 名称>[v3.6].zip
    <dest_dir>/W-YYYY.MM.DD/LoversLab/<Mod 名称>[v3.6].jpg
    <dest_dir>/W-YYYY.MM.DD/LoversLab/<Mod 名称>[v3.6]-1.jpg
    <dest_dir>/W-YYYY.MM.DD/LoversLab/更新/<Mod 名称>[v3.7].zip

日期取**下载执行日**，不是发布时间：关机期间发布的 Mod 在开机下载那天归档。
"""

from __future__ import annotations

import html as html_mod
import json
import logging
import os
import re
import shutil
import time
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any, Iterable

import requests

from .client import ExternalDownload, LoversLabClient, LoginRequired

log = logging.getLogger("loverslab.download")

STATE_VERSION = 1
_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36"
)
_ARCHIVE_EXTS = {".zip", ".7z", ".rar", ".exe", ".tar", ".gz", ".xz", ".pak"}
_RESERVED = {
    "CON", "PRN", "AUX", "NUL",
    *(f"COM{i}" for i in range(1, 10)),
    *(f"LPT{i}" for i in range(1, 10)),
}


@dataclass
class DownloadSettings:
    enabled: bool = True
    dest_dir: str = ""
    source_name: str = "LoversLab"
    folder_prefix: str = "W-"
    images: bool = True
    files: bool = True
    update_subdir: str = "更新"
    min_free_gb: float = 3.0
    request_timeout: int = 120
    retry: int = 3
    delay_seconds: float = 1.0
    max_run_minutes: int = 120
    state_file: str = "state.ll_downloads.json"
    proxy: str | None = None


def load_settings(cfg: Any) -> DownloadSettings:
    if not cfg.has_section("download"):
        return DownloadSettings()
    sec = cfg["download"]
    return DownloadSettings(
        enabled=sec.getboolean("enabled", True),
        dest_dir=sec.get("dest_dir", "").strip(),
        source_name=cfg["site"].get("source_name", "LoversLab").strip() or "LoversLab",
        folder_prefix=sec.get("folder_prefix", "W-").strip(),
        images=sec.getboolean("images", True),
        files=sec.getboolean("files", True),
        update_subdir=sec.get("update_subdir", "更新").strip(),
        min_free_gb=sec.getfloat("min_free_gb", 3.0),
        request_timeout=sec.getint("request_timeout", 120),
        retry=max(1, sec.getint("retry", 3)),
        delay_seconds=sec.getfloat("delay_seconds", 1.0),
        max_run_minutes=sec.getint("max_run_minutes", 120),
        state_file=sec.get("state_file", "state.ll_downloads.json").strip(),
    )


# ---------------------------------------------------------------- 命名


def day_folder(date_str: str, prefix: str = "") -> str:
    try:
        y, m, d = (int(x) for x in str(date_str).split("-"))
        return f"{prefix}{y}.{m:02d}.{d:02d}"
    except ValueError:
        return prefix + str(date_str).replace("-", ".")


def sanitize_name(name: str, budget: int = 100) -> str:
    text = html_mod.unescape(str(name or ""))
    text = "".join("_" if ch in '<>:"/\\|?*' or ord(ch) < 32 else ch for ch in text)
    text = re.sub(r"\s+", " ", text).strip(" .")
    if not text:
        text = "未命名"
    if text.split(".")[0].upper() in _RESERVED:
        text = "_" + text
    if len(text) > budget:
        text = text[:budget].rstrip(" .")
    return text or "未命名"


def _version_tag(raw: str) -> str:
    raw = str(raw or "").strip()
    if not raw:
        return ""
    text = sanitize_name(raw, 24).strip(" .")
    if not text:
        return ""
    if re.match(r"^[vV]?\d", text):
        return text if text[:1].lower() == "v" else f"v{text}"
    return text


def build_base(item: dict[str, Any]) -> str:
    """标题 + 版本；与 GameBanana 的 `名称[v版本]` 习惯一致。"""
    title = sanitize_name(item.get("title") or item.get("名称") or f"LoversLab {item.get('file_id')}")
    ver = _version_tag(str(item.get("version") or item.get("版本") or ""))
    return f"{title}[{ver}]" if ver else title


def _ext_from_url(url: str, content_type: str = "") -> str:
    path = (url or "").split("?")[0]
    tail = path.rsplit("/", 1)[-1]
    if "." in tail:
        ext = tail.rsplit(".", 1)[-1].lower()
        if 2 <= len(ext) <= 5 and ext.isalnum():
            return "." + ext
    mapping = {
        "image/webp": ".webp",
        "image/jpeg": ".jpg",
        "image/png": ".png",
        "image/gif": ".gif",
    }
    return mapping.get((content_type or "").split(";")[0].strip(), ".jpg")


# ---------------------------------------------------------------- 状态


def _empty_state() -> dict[str, Any]:
    return {"version": STATE_VERSION, "items": {}, "paused": None}


def load_state(path: Path) -> dict[str, Any]:
    if not path.exists():
        return _empty_state()
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError) as exc:
        log.warning("下载队列状态损坏，重建：%s", exc)
        return _empty_state()
    data.setdefault("items", {})
    data.setdefault("paused", None)
    return data


def save_state(path: Path, state: dict[str, Any]) -> None:
    path.write_text(json.dumps(state, ensure_ascii=False, indent=1), encoding="utf-8")


def enqueue_rows(
    rows: Iterable[dict[str, str]], state_path: Path, *, update: bool = False
) -> int:
    """把采集结果加入下载队列；已在队列里的只在版本变化时重新排队。"""
    state = load_state(state_path)
    items = state.setdefault("items", {})
    queued = 0
    for row in rows:
        fid = str(row.get("file_id") or "").strip()
        url = str(row.get("_download_url") or "").strip()
        if not fid or not url:
            continue
        images = [u for u in str(row.get("_img_urls") or "").splitlines() if u.strip()]
        entry = items.get(fid)
        if entry and entry.get("status") in ("done", "skipped", "need_login"):
            # 已下载完成的老条目：只有「版本更新」才重新排队，普通轮询不重下
            new_v = str(row.get("版本") or "").strip()
            old_v = str(entry.get("version") or "").strip()
            if not (update and new_v and old_v and new_v != old_v):
                continue
            entry.update(
                {
                    "title": row.get("名称") or entry.get("title") or "",
                    "download_url": url,
                    "images": images or entry.get("images") or [],
                    "version": new_v,
                    "update": True,
                    "status": "pending",
                    "attempts": 0,
                    "last_error": "",
                    "file_done": False,
                }
            )
            queued += 1
            continue
        if entry and entry.get("status") in ("pending", "downloading", "partial", "failed"):
            # 已在队列里：更新版本信息即可
            entry["version"] = row.get("版本") or entry.get("version")
            continue
        items[fid] = {
            "file_id": fid,
            "title": row.get("名称") or "",
            "page_url": row.get("页面链接") or "",
            "download_url": url,
            "images": images,
            "version": row.get("版本") or "",
            "update": bool(update),
            "status": "pending",
            "attempts": 0,
            "last_error": "",
            "added_at": datetime.now().isoformat(timespec="seconds"),
            "images_done": 0,
            "file_done": False,
        }
        queued += 1
    if queued:
        save_state(state_path, state)
    return queued


# ---------------------------------------------------------------- 下载


def _new_session(proxy: str | None) -> requests.Session:
    sess = requests.Session()
    sess.trust_env = False
    sess.proxies = {"http": proxy, "https": proxy} if proxy else {}
    sess.headers.update({"User-Agent": _UA, "Referer": "https://www.loverslab.com/"})
    return sess


def _free_gb(path: Path) -> float:
    try:
        return shutil.disk_usage(path).free / (1024 ** 3)
    except OSError:
        return 999.0


def _save_image(
    sess: requests.Session, url: str, dest: Path, *, timeout: int
) -> bool:
    if dest.exists() and dest.stat().st_size > 0:
        return False
    tmp = dest.with_name(dest.name + ".part")
    try:
        resp = sess.get(url, timeout=(10, timeout), stream=True)
        resp.raise_for_status()
        ctype = (resp.headers.get("Content-Type") or "").split(";")[0].strip()
        if not ctype.startswith("image/"):
            raise RuntimeError(f"返回的不是图片（{ctype or '空'}）")
        with tmp.open("wb") as fh:
            for chunk in resp.iter_content(1 << 20):
                if chunk:
                    fh.write(chunk)
        os.replace(tmp, dest)
        return True
    finally:
        tmp.unlink(missing_ok=True)


def _files_starting_with(folder: Path, prefix: str) -> list[Path]:
    """按前缀找文件。

    不要用 ``glob(f"{prefix}*")``：标题里常见的 ``[v3.6]`` 会被 glob 当成
    字符集（匹配 v/3/./6 中的一个字符），既找不准已有文件，也会让重名检测失效。
    """
    try:
        return [p for p in folder.iterdir() if p.is_file() and p.name.startswith(prefix)]
    except OSError:
        return []


def _unique_base(base: str, file_id: str, folder: Path) -> str:
    """同一天里两个 Mod 撞名时加 file id 后缀。"""
    def taken(candidate: str) -> bool:
        # 只认 `<base>.<ext>` / `<base>-1.<ext>`，避免把「标题是别人前缀」误判成撞名
        pat = re.compile(
            r"^" + re.escape(candidate) + r"(?:\.[^.]+|-\d+\.[^.]+)$", re.I
        )
        try:
            return any(pat.match(p.name) for p in folder.iterdir() if p.is_file())
        except OSError:
            return False

    if not taken(base):
        return base
    candidate = f"{base} (ll{file_id})"
    return candidate if not taken(candidate) else f"{base} (ll{file_id}-{int(time.time()) % 10000})"


def _process_item(
    item: dict[str, Any],
    *,
    client: LoversLabClient | None,
    settings: DownloadSettings,
    today_dir: Path,
) -> None:
    fid = str(item.get("file_id"))
    base = build_base(item)
    target_dir = today_dir / settings.update_subdir if item.get("update") else today_dir
    target_dir.mkdir(parents=True, exist_ok=True)
    # 上次中断的任务已经落过一批图/附件：沿用当时记下的基名，否则会被当成
    # 撞名重新加 `(ll48289)` 后缀，把同一份预览图再下一遍（实测浪费 15 分钟）。
    saved_base = str(item.get("file_base") or "").strip()
    if saved_base and _files_starting_with(target_dir, saved_base):
        base = saved_base
    else:
        base = _unique_base(base, fid, target_dir)
    # 给命名工坊留一条「本地文件 → 原帖」的映射（state.ll_downloads.json）
    item["file_base"] = base

    # 1) 预览图（公开，不需要登录）
    if settings.images:
        sess = _new_session(settings.proxy)
        try:
            for idx, url in enumerate(item.get("images") or []):
                ext = _ext_from_url(url)
                name = f"{base}{ext}" if idx == 0 else f"{base}-{idx}{ext}"
                dest = target_dir / name
                try:
                    if _save_image(sess, url, dest, timeout=settings.request_timeout):
                        item["images_done"] = int(item.get("images_done") or 0) + 1
                        log.info("预览图 %s", name)
                    if settings.delay_seconds:
                        time.sleep(settings.delay_seconds)
                except Exception as exc:  # noqa: BLE001 - 单张失败不影响附件
                    log.warning("预览图失败 %s：%s", url[:100], exc)
        finally:
            sess.close()

    # 2) 附件（需要登录）
    if not settings.files:
        return
    if client is None:
        item["status"] = "need_login"
        item["last_error"] = "未登录：config.ll.ini 的 [auth] 未配置"
        return

    existing = [
        p
        for p in _files_starting_with(target_dir, f"{base}.")
        if p.suffix.lower() in _ARCHIVE_EXTS
    ]
    if existing:
        item["file_done"] = True
        log.info("附件已存在，跳过：%s", existing[0].name)
        return

    tmp_dest = target_dir / f"{base}.download"
    suggested = client.download(item["download_url"], tmp_dest, timeout=max(settings.request_timeout, 120))
    ext = Path(suggested or "").suffix.lower()
    if ext not in _ARCHIVE_EXTS:
        # 可能是外链/网页而不是附件；不要把它当 mod 文件留在日期目录
        tmp_dest.unlink(missing_ok=True)
        raise RuntimeError(f"下载到的不是压缩包（{suggested or '未知文件名'}），可能需要手动处理：{item['page_url']}")
    dest = target_dir / f"{base}{ext}"
    if dest.exists():
        dest.unlink()
    os.replace(tmp_dest, dest)
    item["file_done"] = True
    item["saved_name"] = dest.name
    log.info("附件 %s（%.1f MB）", dest.name, dest.stat().st_size / (1024 ** 2))


def run_download(
    settings: DownloadSettings,
    state_path: Path,
    *,
    client: LoversLabClient | None = None,
    max_items: int | None = None,
) -> int:
    """跑一轮下载。返回处理条数。"""
    state = load_state(state_path)
    items = state.get("items") or {}
    # 上一轮被强杀（计划任务 /end、关机）会留下 downloading 状态；
    # 文件锁保证此刻没有别的下载进程在跑，所以这些都是陈旧状态，重置回 pending。
    stale = [it for it in items.values() if it.get("status") == "downloading"]
    for it in stale:
        it["status"] = "pending"
    if stale:
        log.warning("重置 %d 条上次中断的下载任务", len(stale))
        save_state(state_path, state)
    can_login = client is not None and bool(getattr(client, "logged_in", False))
    pending = [
        (fid, it)
        for fid, it in items.items()
        if (
            it.get("status") in ("pending", "failed", "partial")
            and int(it.get("attempts") or 0) < settings.retry
        )
        # 之前因未登录跳过的条目：只有在这次确实登录成功后才重试，
        # 否则每轮都会白白把 attempts 耗尽。
        or (it.get("status") == "need_login" and can_login)
    ]
    if not pending:
        log.info("下载队列为空")
        return 0

    dest_root = Path(settings.dest_dir)
    if not settings.dest_dir:
        log.warning("未配置 [download] dest_dir，跳过下载")
        return 0
    dest_root.mkdir(parents=True, exist_ok=True)
    if _free_gb(dest_root) < settings.min_free_gb:
        log.warning("剩余空间不足 %.1fGB，暂停下载", settings.min_free_gb)
        state["paused"] = {"reason": "low_disk", "at": datetime.now().isoformat(timespec="seconds")}
        save_state(state_path, state)
        return 0

    today = day_folder(datetime.now().strftime("%Y-%m-%d"), settings.folder_prefix)
    today_dir = dest_root / today / settings.source_name
    deadline = time.time() + settings.max_run_minutes * 60

    done = 0
    for fid, item in pending:
        if time.time() >= deadline:
            log.warning("本轮达到 %d 分钟上限，剩余 %d 条留到下一轮", settings.max_run_minutes, len(pending) - done)
            break
        if max_items is not None and done >= max_items:
            break
        item["attempts"] = int(item.get("attempts") or 0) + 1
        item["status"] = "downloading"
        save_state(state_path, state)
        try:
            _process_item(item, client=client, settings=settings, today_dir=today_dir)
            # _process_item 可能把状态置成 need_login（没配账号）；不要覆盖它，
            # 否则每轮都会把它当 partial 重试，白白耗尽 attempts。
            if item.get("status") != "need_login":
                item["status"] = "done" if item.get("file_done") or not settings.files else "partial"
                item["last_error"] = ""
                done += 1
        except LoginRequired as exc:
            item["status"] = "need_login"
            item["last_error"] = str(exc)
            log.error("需要登录：%s", exc)
        except ExternalDownload as exc:
            # Mega / Google Drive 等站外链接：浏览器下不了，记下来让人手动处理
            item["status"] = "manual"
            item["external_url"] = exc.url
            item["last_error"] = f"站外链接：{exc.url}"
            log.warning(
                "站外链接（需手动下载）：%s -> %s",
                item.get("title") or fid, exc.url,
            )
            try:
                note = today_dir / "需手动下载.txt"
                with note.open("a", encoding="utf-8") as fh:
                    fh.write(f"{item.get('title') or fid}\t{exc.url}\n")
            except OSError as write_exc:  # noqa: BLE001
                log.warning("写「需手动下载.txt」失败：%s", write_exc)
        except Exception as exc:  # noqa: BLE001 - 单条失败不中断队列
            item["status"] = "failed"
            item["last_error"] = f"{type(exc).__name__}: {exc}"[:300]
            log.warning("下载失败 %s：%s", item.get("title") or fid, exc)
        save_state(state_path, state)
        if settings.delay_seconds:
            time.sleep(settings.delay_seconds)

    state["last_run_at"] = datetime.now().isoformat(timespec="seconds")
    save_state(state_path, state)
    log.info("本轮下载完成 %d 条", done)
    return done
