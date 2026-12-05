"""从商品 JSON 抽取汇总所需的元数据。

站点商品的网盘信息全部写在 excerpt.rendered（HTML）里，形如：
    MEGA盘： <a ...>点击获取</a>
    百度盘： <a ...>点击获取</a>
    夸克盘： <a href="https://pan.quark.cn/s/b78091c13d26">点击获取</a>
    解压码 ：kekehxl   提取码 ：keke

⚠️ 2026-12-05 起站点改版：当天批次只挂 MEGA 链接（excerpt 里没有夸克盘一行）。
旧逻辑「没有夸克链接就整条丢弃」会把整批更新静默跳过（当天 14 条全部漏采），
所以现在按「任一网盘链接」判定是否入库，夸克/MEGA 各存一列。
"""

from __future__ import annotations

import html as html_mod
import re
from typing import Any

# 夸克分享链接（本站固定形如 https://pan.quark.cn/s/xxxxxxxxxxxx）
RE_QUARK = re.compile(r"https?://pan\.quark\.cn/s/[A-Za-z0-9]+")
# MEGA 分享链接：https://mega.nz/file/<id>#<key>（文件夹是 /folder/<id>#<key>）。
# ⚠️ 必须把 #<key> 一起截下来 —— 没有 key 的 MEGA 链接打不开。
RE_MEGA = re.compile(r"https?://mega\.nz/(?:file|folder)/[A-Za-z0-9_-]+(?:#[A-Za-z0-9_-]+)?")
# 提取码 / 解压码（中英文冒号都兼容，允许中间有空格）
RE_EXTRACT_CODE = re.compile(r"提取码\s*[:：]\s*([A-Za-z0-9]+)")
RE_UNZIP_CODE = re.compile(r"解压码\s*[:：]\s*([A-Za-z0-9]+)")


def clean_html(raw: str) -> str:
    """HTML → 纯文本（保留链接文本，便于阅读与正则匹配）。"""
    text = re.sub(r"(?is)<(script|style)[^>]*>.*?</\1>", " ", raw)
    text = re.sub(r"(?i)<br\s*/?>|</p>|</div>", "\n", text)
    text = re.sub(r"(?s)<[^>]+>", " ", text)
    text = html_mod.unescape(text)
    text = text.replace("\xa0", " ")
    return re.sub(r"[ \t]+", " ", text).strip()


def extract_quark_url(raw_excerpt: str) -> str:
    m = RE_QUARK.search(raw_excerpt)
    return m.group(0) if m else ""


def extract_mega_url(raw_excerpt: str) -> str:
    m = RE_MEGA.search(raw_excerpt)
    return m.group(0) if m else ""


def featured_image_url(item: dict[str, Any]) -> str:
    """从 _embed=wp:featuredmedia 的内联媒体里取缩略图地址。

    优先取中等尺寸（够用作缩略图且省流量），没有则退回原图。
    """
    embedded = (item.get("_embedded") or {}).get("wp:featuredmedia") or []
    if not embedded:
        return ""
    media = embedded[0]
    sizes = (media.get("media_details") or {}).get("sizes") or {}
    for key in ("medium", "medium_large", "thumbnail"):
        url = (sizes.get(key) or {}).get("source_url")
        if url:
            return str(url)
    return str(media.get("source_url", "") or "")


def parse_product(
    item: dict[str, Any],
    tag_map: dict[int, str],
    category_name: str,
    source_name: str = "",
) -> dict[str, str] | None:
    """把单个商品 JSON 转成一行 CSV 记录；无任何网盘链接时返回 None。

    夸克与 MEGA 都认：2026-12-05 站点改版后当天批次只有 MEGA 链接，
    只认夸克会把整批更新丢掉。
    """
    raw_excerpt = (item.get("excerpt") or {}).get("rendered", "") or ""

    quark_url = extract_quark_url(raw_excerpt)
    mega_url = extract_mega_url(raw_excerpt)
    if not quark_url and not mega_url:
        return None

    plain = clean_html(raw_excerpt)
    m_code = RE_EXTRACT_CODE.search(plain)
    m_unzip = RE_UNZIP_CODE.search(plain)
    extract_code = m_code.group(1) if m_code else ""
    unzip_code = m_unzip.group(1) if m_unzip else ""

    tags = item.get("product_tag") or []
    tag_names = [tag_map.get(int(t), "") for t in tags]
    tag_names = [t for t in tag_names if t]

    title = (item.get("title") or {}).get("rendered", "") or ""
    date_raw = item.get("date", "") or ""

    return {
        "日期": date_raw[:10],
        "来源": source_name,
        "mod名称": html_mod.unescape(title).strip(),
        "夸克链接": quark_url,
        "MEGA链接": mega_url,
        "提取码": extract_code,
        "解压码": unzip_code,
        "分类": category_name,
        "角色标签": "/".join(tag_names),
        "网站页面链接": item.get("link", ""),
        "预览图": "",                 # 由 gallery.download_images 回填成本地相对路径
        "_img_url": featured_image_url(item),   # 下划线开头，不写入 CSV
        "product_id": str(item.get("id", "")),
        "发布时间": date_raw,
    }


def parse_all(
    items: list[dict[str, Any]],
    tag_map: dict[int, str],
    category_name: str,
    source_name: str = "",
) -> list[dict[str, str]]:
    rows = []
    for item in items:
        row = parse_product(item, tag_map, category_name, source_name)
        if row:
            rows.append(row)
    return rows
