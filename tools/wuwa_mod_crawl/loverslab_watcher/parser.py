"""LoversLab（Invision Community 4.7）HTML 解析。

站点没有公开 API：列表/搜索是服务端渲染的 HTML，文件页里带一份
``application/ld+json``（WebApplication + BreadcrumbList）。这里只做纯解析，
不发请求，方便单测直接用保存下来的 HTML 当 fixture。

页面结构（2026-12 实测）：
  - 搜索结果 / 标签页：``<li data-role="activityItem">`` 一条
  - 分类列表：``<li class="ipsDataItem">`` 一条
  - 文件页：``WebApplication`` JSON-LD 里有名称/作者/版本/下载地址，
    截图是 ``data-fullurl``，文件信息在 ``cFileInfoData`` 列表里
"""

from __future__ import annotations

import html as html_mod
import json
import re
import urllib.parse
from datetime import datetime, timezone
from typing import Any

BASE = "https://www.loverslab.com"

_FILE_URL_RE = re.compile(r"https://www\.loverslab\.com/files/file/(\d+)-([^/\"'#?]+)/?")
_PROFILE_RE = re.compile(r"https://www\.loverslab\.com/profile/(\d+)-([^/\"'#?]+)/?")
_CATEGORY_RE = re.compile(r"https://www\.loverslab\.com/files/category/(\d+)-([^/\"'#?]+)/?")

# 判断一个条目是不是「下载文件」而不是论坛帖
_TYPE_FILE = re.compile(r'ipsStreamItem_contentType[^"]*"[^>]*title="File"', re.I)


def file_id_of(url: str) -> str:
    m = _FILE_URL_RE.search(url or "")
    return m.group(1) if m else ""


def slug_of(url: str) -> str:
    m = _FILE_URL_RE.search(url or "")
    return m.group(2) if m else ""


def _strip_tags(fragment: str) -> str:
    text = re.sub(r"<br\s*/?>", " ", fragment, flags=re.I)
    text = re.sub(r"<[^>]+>", " ", text)
    return re.sub(r"\s+", " ", html_mod.unescape(text)).strip()


def _first(pattern: str, text: str, group: int = 1, flags: int = re.S) -> str:
    m = re.search(pattern, text, flags)
    return m.group(group).strip() if m else ""


def _iso_from_dt(raw: str) -> str:
    """``2026-04-22T01:16:35Z`` → 原样；无法解析返回空串。"""
    raw = (raw or "").strip()
    if not raw:
        return ""
    try:
        dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    except ValueError:
        return ""


def _date_part(iso_utc: str) -> str:
    """ISO(UTC) → ``YYYY-MM-DD``，与 GameBanana 的「日期」口径保持一致。"""
    return (iso_utc or "")[:10]


def _results_region(page: str) -> str:
    """只取结果列表区域，避免把右侧栏/推荐里的文件链接误当结果。"""
    m = re.search(
        r'<ol[^>]*data-role="resultsContents"[^>]*>(.*?)</ol>', page, re.S | re.I
    )
    return m.group(1) if m else ""


def _split_items(region: str, marker: str) -> list[str]:
    """按条目起始标记切块；块之间互不重叠。"""
    if not region:
        return []
    parts = re.split(marker, region, flags=re.I)
    return parts[1:] if len(parts) > 1 else []


def parse_stream_items(page: str) -> list[dict[str, Any]]:
    """解析搜索/标签结果页，只返回「文件」条目（论坛帖跳过）。"""
    region = _results_region(page)
    items: list[dict[str, Any]] = []
    for frag in _split_items(region, r'<li[^>]*data-role="activityItem"'):
        # 只认标题锚点指向 /files/file/ 的条目：论坛帖的正文里也可能引用文件链接，
        # 抓整段里的第一个链接会把「讨论帖」误当成新文件。
        h2 = _first(r'<h2[^>]*ipsStreamItem_title[^>]*>(.*?)</h2>', frag)
        hm = re.search(r'<a[^>]*href="([^"]*?/files/file/[^"]+)"', h2)
        if not hm:
            continue
        m = _FILE_URL_RE.search(html_mod.unescape(hm.group(1)))
        if not m:
            continue
        url = f"{BASE}/files/file/{m.group(1)}-{m.group(2)}/"
        title = _strip_tags(
            _first(
                r'<h2[^>]*ipsStreamItem_title[^>]*>.*?'
                r'<a[^>]*href="[^"]*/files/file/[^"]*"[^>]*>(.*?)</a>',
                frag,
            )
        )
        # 文件条目的标题在 h2 里；h2 解析失败时退回 slug
        title = title or urllib.parse.unquote(m.group(2)).replace("-", " ")
        status = _first(
            r'<p[^>]*ipsStreamItem_status[^>]*>(.*?)</p>', frag
        )
        author = ""
        pm = _PROFILE_RE.search(status)
        if pm:
            author = _strip_tags(_first(r'<a[^>]*profile/[^>]*>(.*?)</a>', status)) or urllib.parse.unquote(pm.group(2))
        cat = _CATEGORY_RE.search(status)
        cat_name = _strip_tags(
            _first(r'<a[^>]*href="[^"]*/files/category/[^"]*"[^>]*>(.*?)</a>', status)
        ) or (urllib.parse.unquote(cat.group(2)) if cat else "")
        version = _first(r"Version\s*([^<\n]+)", frag)
        downloads = _first(r"([\d,]+)\s*downloads", frag)
        snippet = _strip_tags(
            _first(
                r'<div[^>]*data-findterm[^>]*>(.*?)</div>',
                frag,
            )
        )
        dt = _first(r'<time[^>]*datetime="([^"]+)"', frag)
        ts = _first(r'data-timestamp="(\d+)"', frag)
        items.append(
            {
                "file_id": m.group(1),
                "slug": m.group(2),
                "页面链接": url,
                "名称": title,
                "作者": author,
                "分类": cat_name,
                "分类id": cat.group(1) if cat else "",
                "版本": version.strip(),
                "下载量": downloads.replace(",", ""),
                "简介": snippet,
                "更新时间": _iso_from_dt(dt),
                "时间戳": int(ts) if ts.isdigit() else 0,
            }
        )
    return items


def parse_category_items(page: str, *, category_name: str = "") -> list[dict[str, Any]]:
    """解析 ``/files/category/<id>-<slug>/?sortby=file_submitted`` 的分类列表。"""
    region = _first(
        r'<ol[^>]*data-role="tableRows"[^>]*>(.*?)</ol>', page, flags=re.S | re.I
    )
    items: list[dict[str, Any]] = []
    for frag in _split_items(region, r'<li class="ipsDataItem\b'):
        m = _FILE_URL_RE.search(frag)
        if not m:
            continue
        url = f"{BASE}/files/file/{m.group(1)}-{m.group(2)}/"
        # h4 里可能先出现「标签前缀」锚点（paralives / minecraft 这类），
        # 必须挑指向 /files/file/ 的那个锚点，否则标题会变成标签名。
        title = _strip_tags(
            _first(
                r'<h4[^>]*ipsDataItem_title[^>]*>.*?'
                r'<a[^>]*href="[^"]*/files/file/[^"]*"[^>]*>(.*?)</a>',
                frag,
            )
        )
        title = title or urllib.parse.unquote(m.group(2)).replace("-", " ")
        author = _strip_tags(
            _first(r'<p[^>]*ipsType_light[^>]*>\s*By\s*<a[^>]*>(.*?)</a>', frag)
        )
        snippet = _strip_tags(
            _first(r'<div[^>]*data-ipstruncate[^>]*>(.*?)</div>', frag)
        )
        downloads = _first(r"([\d,]+)\s*downloads", frag)
        dt = _first(r'<time[^>]*datetime="([^"]+)"', frag)
        tags: list[str] = []
        for raw in re.findall(
            r'href="https://www\.loverslab\.com/tags/([^"]+)/"', frag
        ):
            tag = urllib.parse.unquote(html_mod.unescape(raw)).strip()
            if tag and tag not in tags:
                tags.append(tag)
        items.append(
            {
                "file_id": m.group(1),
                "slug": m.group(2),
                "页面链接": url,
                "名称": title,
                "作者": author,
                "分类": category_name,
                "版本": "",
                "下载量": downloads.replace(",", ""),
                "简介": snippet,
                "标签": tags,
                "发布时间": _iso_from_dt(dt),
                "更新时间": _iso_from_dt(dt),
            }
        )
    return items


def _jsonld_blocks(page: str) -> list[dict[str, Any]]:
    blocks: list[dict[str, Any]] = []
    for raw in re.findall(
        r'<script type="application/ld\+json">\s*(.*?)\s*</script>', page, re.S
    ):
        try:
            data = json.loads(raw)
        except (json.JSONDecodeError, ValueError):
            continue
        if isinstance(data, dict):
            blocks.append(data)
    return blocks


def parse_file_page(page: str, url: str) -> dict[str, Any]:
    """解析单个文件页：标题/作者/版本/时间/统计/截图/标签/下载地址。"""
    app: dict[str, Any] = {}
    breadcrumb: list[dict[str, Any]] = []
    for block in _jsonld_blocks(page):
        if block.get("@type") == "WebApplication":
            app = block
        elif block.get("@type") == "BreadcrumbList":
            breadcrumb = block.get("itemListElement") or []

    title = str(app.get("name") or "").strip()
    if not title:
        title = _strip_tags(_first(r"<title>(.*?)</title>", page))
        title = re.sub(r"\s+-\s+[^-]+-\s+LoversLab\s*$", "", title).strip()

    author = ""
    a = app.get("author") or {}
    if isinstance(a, dict):
        author = str(a.get("name") or "").strip()

    category = ""
    for pos, entry in enumerate(breadcrumb):
        item = entry.get("item") or {}
        if pos == 1 and isinstance(item, dict):
            category = str(item.get("name") or "").strip()

    views = downloads = 0
    for stat in app.get("interactionStatistic") or []:
        if not isinstance(stat, dict):
            continue
        kind = str(stat.get("interactionType") or "")
        try:
            count = int(stat.get("userInteractionCount") or 0)
        except (TypeError, ValueError):
            count = 0
        if kind.endswith("ViewAction"):
            views = count
        elif kind.endswith("DownloadAction"):
            downloads = count

    info = _file_info(page)
    submitted = _iso_from_dt(str(app.get("dateCreated") or "")) or info.get("Submitted", "")
    updated = info.get("Updated", "") or submitted

    images: list[str] = []
    for raw in re.findall(r'data-fullurl="([^"]+)"', page):
        full = html_mod.unescape(raw)
        if full not in images:
            images.append(full)
    if not images:
        og = _first(r'<meta[^>]*property="og:image"[^>]*content="([^"]+)"', page)
        if og:
            images.append(html_mod.unescape(og))

    tags = []
    for raw in re.findall(r'href="https://www\.loverslab\.com/tags/([^"]+)/"', page):
        tag = urllib.parse.unquote(html_mod.unescape(raw)).strip()
        if tag and tag not in tags:
            tags.append(tag)

    download_url = str(app.get("downloadUrl") or "").strip()
    if not download_url:
        m = _FILE_URL_RE.search(url)
        if m:
            download_url = f"{BASE}/files/file/{m.group(1)}-{m.group(2)}/?do=download"

    return {
        "file_id": file_id_of(url),
        "slug": slug_of(url),
        "页面链接": url,
        "名称": title,
        "作者": author,
        "分类": category,
        "版本": _strip_tags(_first(r'data-role="versionTitle"[^>]*>(.*?)</span>', page)),
        "浏览量": views,
        "下载量": downloads,
        "简介": str(app.get("description") or "").strip(),
        "发布时间": submitted,
        "更新时间": updated,
        "截图": images,
        "标签": tags,
        "下载地址": download_url,
    }


def _file_info(page: str) -> dict[str, str]:
    """从「File Information」列表里取 Submitted / Published / Updated 的 ISO 时间。"""
    out: dict[str, str] = {}
    for raw in re.findall(
        r'<li class="ipsDataItem">\s*<span[^>]*><strong>([^<]+)</strong></span>\s*'
        r'<span[^>]*cFileInfoData[^>]*>(.*?)</span>\s*</li>',
        page,
        re.S,
    ):
        key, value = raw
        dt = _first(r'<time[^>]*datetime="([^"]+)"', value)
        if dt:
            out[key.strip()] = _iso_from_dt(dt)
    return out


def row_from_file(meta: dict[str, Any], *, source: str, first_seen: str = "") -> dict[str, str]:
    """文件页解析结果 → CSV 行。"""
    published = meta.get("发布时间") or meta.get("更新时间") or ""
    row = {
        "日期": _date_part(published),
        "来源": source,
        "名称": meta.get("名称", ""),
        "作者": meta.get("作者", ""),
        "分类": meta.get("分类", ""),
        "版本": meta.get("版本", ""),
        "页面链接": meta.get("页面链接", ""),
        "下载量": str(meta.get("下载量", "")),
        "浏览量": str(meta.get("浏览量", "")),
        "标签": ", ".join(meta.get("标签") or []),
        "简介": (meta.get("简介") or "").replace("\n", " ")[:500],
        "预览图": "",
        "file_id": meta.get("file_id", ""),
        "发布时间": published,
        "更新时间": meta.get("更新时间", ""),
        "首次发现时间": first_seen,
        "_img_url": (meta.get("截图") or [""])[0],
        "_img_urls": "\n".join(meta.get("截图") or []),
        "_download_url": meta.get("下载地址", ""),
    }
    return row


_TEXT_HINTS = (
    "wuthering waves",
    "wuwa",
    "鸣潮",
    "mingchao",
)


def looks_like_wuthering(text: str, keywords: list[str] | None = None) -> bool:
    """标题/简介/标签里是否出现鸣潮关键词（大小写不敏感）。"""
    low = (text or "").lower()
    return any(k.lower() in low for k in (keywords or _TEXT_HINTS))
