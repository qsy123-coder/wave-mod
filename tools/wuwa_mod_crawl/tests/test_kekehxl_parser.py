"""可可站（www.mowink.org）商品解析：夸克 / MEGA 两种网盘链接。

背景（2026-12-05）：站点当天批次只挂 MEGA 链接，旧解析器「没有夸克链接
就丢弃整条」把 14 条更新全部静默跳过。这里用站点真实 excerpt 结构当
fixture，锁住「任一网盘链接都要入库」的行为。

跑法（工作目录 = tools/wuwa_mod_crawl）：

    python -m unittest discover -s tests -v
"""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from kekehxl_watcher import parser as p  # noqa: E402

MEGA_ONLY_EXCERPT = """
<p><strong>  MEGA盘：</strong><a href="https://mega.nz/file/SmxigDiI#Qgr3tv6AL6nIv8jB0T2WBceUr9KEgBfjE6tQUcrh6_Q" target="_blank" rel="noopener">点击获取</a></p>
<p>（MEGA盘需要挂这个<a href="https://xc1.luniu8.com/?code=aaTOlAPL" target="_blank" rel="noopener">梯子</a>才能使用）</p>
"""

QUARK_ONLY_EXCERPT = """
<p><strong>  夸克盘：</strong><a href="https://pan.quark.cn/s/b78091c13d26" target="_blank" rel="noopener">点击获取</a></p>
<p><strong>  MEGA盘：</strong><a href="https://mega.nz/file/AbCdEf12#kEy_123-xyz" target="_blank" rel="noopener">点击获取</a></p>
<p>解压码 ：kekehxl   提取码 ：keke</p>
"""

NO_LINK_EXCERPT = "<p>暂无下载地址，稍后补充。</p>"


def make_item(pid: int, excerpt: str, title: str = "千咲-泳池派对") -> dict:
    return {
        "id": pid,
        "date": "2026-12-05T10:20:56",
        "link": f"https://www.mowink.org/product/{pid}/",
        "title": {"rendered": title},
        "excerpt": {"rendered": excerpt},
        "product_tag": [11],
        "_embedded": {"wp:featuredmedia": []},
    }


class ParseProductTest(unittest.TestCase):
    def test_mega_only_item_is_kept(self) -> None:
        row = p.parse_product(make_item(19252, MEGA_ONLY_EXCERPT), {11: "千咲"}, "鸣潮Mod", "可可站")
        self.assertIsNotNone(row)
        self.assertEqual(row["夸克链接"], "")
        self.assertEqual(
            row["MEGA链接"],
            "https://mega.nz/file/SmxigDiI#Qgr3tv6AL6nIv8jB0T2WBceUr9KEgBfjE6tQUcrh6_Q",
        )
        self.assertEqual(row["角色标签"], "千咲")
        self.assertEqual(row["日期"], "2026-12-05")

    def test_quark_item_keeps_codes(self) -> None:
        row = p.parse_product(make_item(19081, QUARK_ONLY_EXCERPT), {}, "鸣潮Mod", "可可站")
        self.assertIsNotNone(row)
        self.assertEqual(row["夸克链接"], "https://pan.quark.cn/s/b78091c13d26")
        self.assertEqual(row["MEGA链接"], "https://mega.nz/file/AbCdEf12#kEy_123-xyz")
        self.assertEqual(row["提取码"], "keke")
        self.assertEqual(row["解压码"], "kekehxl")

    def test_no_link_item_is_dropped(self) -> None:
        self.assertIsNone(
            p.parse_product(make_item(1, NO_LINK_EXCERPT), {}, "鸣潮Mod", "可可站")
        )

    def test_parse_all_keeps_mega_and_quark_items(self) -> None:
        rows = p.parse_all(
            [
                make_item(1, MEGA_ONLY_EXCERPT),
                make_item(2, QUARK_ONLY_EXCERPT),
                make_item(3, NO_LINK_EXCERPT),
            ],
            {},
            "鸣潮Mod",
            "可可站",
        )
        self.assertEqual([r["product_id"] for r in rows], ["1", "2"])

    def test_mega_folder_link_keeps_key(self) -> None:
        excerpt = '<a href="https://mega.nz/folder/CPQCDYrT#folderKey-1">点击获取</a>'
        row = p.parse_product(make_item(3, excerpt), {}, "鸣潮Mod", "可可站")
        self.assertIsNotNone(row)
        self.assertEqual(row["MEGA链接"], "https://mega.nz/folder/CPQCDYrT#folderKey-1")


if __name__ == "__main__":
    unittest.main()
