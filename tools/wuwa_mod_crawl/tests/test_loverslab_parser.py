"""LoversLab 解析与下载队列（`loverslab_watcher`）。

页面是 Invision Community 4.7 的服务端 HTML；这里用**最小化的真实结构**当
fixture，不依赖网络，也不会因为站点改版之外的原因失败。

跑法（工作目录 = tools/wuwa_mod_crawl）：

    python -m unittest discover -s tests -v
"""

from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from loverslab_watcher import downloader as d  # noqa: E402
from loverslab_watcher import parser as p  # noqa: E402
from loverslab_watcher.poller import _with_page  # noqa: E402

STREAM_FIXTURE = """
<ol class="ipsStream ipsList_reset" data-role="resultsContents">
  <li class="ipsStreamItem" data-role="activityItem" data-timestamp="1776820595">
    <span class="ipsStreamItem_contentType" title="File"></span>
    <h2 class="ipsType_reset ipsStreamItem_title">
      <span><a href="https://www.loverslab.com/files/file/48289-kitsune-wives-ui-mod-pack-wuthering-waves/">Kitsune Wives UI Mod Pack-Wuthering Waves</a></span>
    </h2>
    <p class="ipsStreamItem_status">
      <a href="https://www.loverslab.com/profile/11099449-nom-nom/">Nom-Nom</a> posted a file in
      <a href="https://www.loverslab.com/files/category/14-other/">Other</a>
    </p>
    <p class="ipsType_light ipsType_normal">Version 3.6</p>
    <p class="ipsType_normal"><i class="fa fa-download"></i> 2,832 downloads</p>
    <div class="ipsType_richText" data-findterm="">A NSFW UI pack for Wuthering Waves.</div>
    <time datetime="2026-04-22T01:16:35Z">April 22</time>
  </li>
  <li class="ipsStreamItem" data-role="activityItem" data-timestamp="1776900000">
    <h2 class="ipsType_reset ipsStreamItem_title">
      <span><a href="https://www.loverslab.com/topic/268221-req-wuthering-waves-mod/">REQ - Wuthering Waves mod</a></span>
    </h2>
    <div class="ipsType_richText" data-findterm="">see https://www.loverslab.com/files/file/99999-foo/</div>
  </li>
</ol>
"""

FILE_FIXTURE = """
<html><head><title>Kitsune Wives - Other - LoversLab</title></head><body>
<script type="application/ld+json">
{"@context":"http://schema.org","@type":"WebApplication","url":"https://www.loverslab.com/files/file/48289-x/",
 "name":"Kitsune Wives UI Mod Pack-Wuthering Waves","description":"UI pack for Wuthering Waves",
 "applicationCategory":"Other","downloadUrl":"https://www.loverslab.com/files/file/48289-x/?do=download",
 "dateCreated":"2026-04-22T01:16:35+0000","softwareVersion":"3.6",
 "author":{"@type":"Person","name":"Nom-Nom","url":"https://www.loverslab.com/profile/1-x/"},
 "interactionStatistic":[
   {"@type":"InteractionCounter","interactionType":"http://schema.org/ViewAction","userInteractionCount":28200},
   {"@type":"InteractionCounter","interactionType":"http://schema.org/DownloadAction","userInteractionCount":2832}]}
</script>
<script type="application/ld+json">
{"@context":"http://schema.org","@type":"BreadcrumbList","itemListElement":[
 {"@type":"ListItem","position":1,"item":{"name":"Downloads"}},
 {"@type":"ListItem","position":2,"item":{"name":"Other"}},
 {"@type":"ListItem","position":3,"item":{"name":"Kitsune"}}]}
</script>
<span data-role="versionTitle">3.6</span>
<ul>
 <li class="ipsDataItem"><span class="ipsDataItem_generic ipsDataItem_size3"><strong>Views</strong></span>
   <span class="ipsDataItem_generic cFileInfoData">28200</span></li>
 <li class="ipsDataItem"><span class="ipsDataItem_generic ipsDataItem_size3"><strong>Updated</strong></span>
   <span class="ipsDataItem_generic cFileInfoData"><time datetime="2026-08-28T04:09:46Z">August 28</time></span></li>
</ul>
<span class="ipsThumb" data-fullurl="https://static.loverslab.com/screenshots/a.png.111.png"></span>
<span class="ipsThumb" data-fullurl="https://static.loverslab.com/screenshots/b.png.222.png"></span>
<a href="https://www.loverslab.com/tags/wuthering%20waves/">wuthering waves</a>
<a href="https://www.loverslab.com/tags/gacha/">gacha</a>
</body></html>
"""


class StreamItems(unittest.TestCase):
    def test_reads_file_and_skips_topic(self):
        items = p.parse_stream_items(STREAM_FIXTURE)
        self.assertEqual(len(items), 1, "论坛帖不应被当成文件")
        it = items[0]
        self.assertEqual(it["file_id"], "48289")
        self.assertEqual(it["名称"], "Kitsune Wives UI Mod Pack-Wuthering Waves")
        self.assertEqual(it["作者"], "Nom-Nom")
        self.assertEqual(it["分类"], "Other")
        self.assertEqual(it["版本"], "3.6")
        self.assertEqual(it["下载量"], "2832")
        self.assertEqual(it["更新时间"], "2026-04-22T01:16:35Z")

    def test_file_id_of(self):
        self.assertEqual(p.file_id_of("https://www.loverslab.com/files/file/48289-x/"), "48289")
        self.assertEqual(p.file_id_of("https://www.loverslab.com/topic/1-x/"), "")


class FilePage(unittest.TestCase):
    def test_metadata_images_tags(self):
        meta = p.parse_file_page(FILE_FIXTURE, "https://www.loverslab.com/files/file/48289-x/")
        self.assertEqual(meta["名称"], "Kitsune Wives UI Mod Pack-Wuthering Waves")
        self.assertEqual(meta["作者"], "Nom-Nom")
        self.assertEqual(meta["分类"], "Other")
        self.assertEqual(meta["版本"], "3.6")
        self.assertEqual(meta["浏览量"], 28200)
        self.assertEqual(meta["下载量"], 2832)
        self.assertEqual(meta["发布时间"], "2026-04-22T01:16:35Z")
        self.assertEqual(meta["更新时间"], "2026-08-28T04:09:46Z")
        self.assertEqual(len(meta["截图"]), 2)
        self.assertIn("wuthering waves", meta["标签"])
        self.assertTrue(meta["下载地址"].endswith("?do=download"))

    def test_row_keeps_download_and_image_urls(self):
        meta = p.parse_file_page(FILE_FIXTURE, "https://www.loverslab.com/files/file/48289-x/")
        row = p.row_from_file(meta, source="LoversLab")
        self.assertEqual(row["日期"], "2026-04-22")
        self.assertEqual(row["file_id"], "48289")
        self.assertEqual(row["_img_url"], "https://static.loverslab.com/screenshots/a.png.111.png")
        self.assertEqual(len(row["_img_urls"].splitlines()), 2)
        self.assertTrue(row["_download_url"].endswith("?do=download"))


class Keywords(unittest.TestCase):
    def test_wuthering_matching(self):
        self.assertTrue(p.looks_like_wuthering("Wuthering Waves UI pack"))
        self.assertTrue(p.looks_like_wuthering("鸣潮 今汐 皮肤"))
        self.assertTrue(p.looks_like_wuthering("WuWa mod"))
        self.assertFalse(p.looks_like_wuthering("Skyrim armor"))

    def test_custom_keywords(self):
        self.assertTrue(p.looks_like_wuthering("今汐 skin", ["今汐"]))
        self.assertFalse(p.looks_like_wuthering("Wuthering Waves", ["今汐"]))


class CloudflareDetection(unittest.TestCase):
    def test_challenge_titles(self):
        from loverslab_watcher.client import is_challenge_title

        self.assertTrue(is_challenge_title("Just a moment..."))
        self.assertTrue(is_challenge_title("Attention Required! | Cloudflare"))
        self.assertTrue(is_challenge_title("Security Check"))
        self.assertTrue(is_challenge_title("Verifying you are human"))
        self.assertFalse(is_challenge_title("Forums - LoversLab"))
        self.assertFalse(is_challenge_title("Sorry, there is a problem"))

    def test_external_host_detection(self):
        from loverslab_watcher.client import LoversLabClient

        check = LoversLabClient._is_external_url
        self.assertFalse(check("https://www.loverslab.com/files/file/1-x/?do=download"))
        self.assertFalse(check("https://loverslab.com/"))
        self.assertTrue(check("https://mega.nz/folder/CPQCDYrT#key"))
        self.assertTrue(check("https://drive.google.com/file/d/xxx"))
        self.assertFalse(check(""))


class Pagination(unittest.TestCase):
    def test_search_page(self):
        url = "https://www.loverslab.com/search/?q=x&quick=1&sortby=newest"
        self.assertTrue(_with_page(url, 2).endswith("&page=2"))

    def test_category_page(self):
        url = "https://www.loverslab.com/files/category/14-other/?sortby=file_submitted"
        self.assertEqual(
            _with_page(url, 2),
            "https://www.loverslab.com/files/category/14-other/page/2/?sortby=file_submitted",
        )


class DownloadQueue(unittest.TestCase):
    def test_enqueue_is_idempotent(self):
        row = {
            "file_id": "48289",
            "名称": "Kitsune Wives",
            "版本": "3.6",
            "页面链接": "https://www.loverslab.com/files/file/48289-x/",
            "_download_url": "https://www.loverslab.com/files/file/48289-x/?do=download",
            "_img_urls": "https://static/a.png\nhttps://static/b.png",
        }
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp) / "state.ll_downloads.json"
            self.assertEqual(d.enqueue_rows([row], state), 1)
            self.assertEqual(d.enqueue_rows([row], state), 0)
            data = d.load_state(state)
            self.assertIn("48289", data["items"])
            self.assertEqual(data["items"]["48289"]["status"], "pending")

    def test_update_requeues_a_done_item(self):
        row = {
            "file_id": "48289",
            "名称": "Kitsune Wives",
            "版本": "3.6",
            "页面链接": "https://www.loverslab.com/files/file/48289-x/",
            "_download_url": "https://www.loverslab.com/files/file/48289-x/?do=download",
            "_img_urls": "",
        }
        with tempfile.TemporaryDirectory() as tmp:
            state = Path(tmp) / "state.ll_downloads.json"
            d.enqueue_rows([row], state)
            data = d.load_state(state)
            data["items"]["48289"]["status"] = "done"
            d.save_state(state, data)

            # 普通轮询：已完成的不重下
            self.assertEqual(d.enqueue_rows([row], state), 0)
            # 版本变化：重新排队并标记 update
            newer = {**row, "版本": "3.7"}
            self.assertEqual(d.enqueue_rows([newer], state, update=True), 1)
            item = d.load_state(state)["items"]["48289"]
            self.assertEqual(item["status"], "pending")
            self.assertEqual(item["version"], "3.7")
            self.assertTrue(item["update"])

    def test_base_name(self):
        self.assertEqual(
            d.build_base({"title": "Kitsune Wives", "version": "3.6"}),
            "Kitsune Wives[v3.6]",
        )
        self.assertEqual(d.build_base({"title": "X", "version": "Base"}), "X[Base]")
        self.assertEqual(d.build_base({"title": "X", "version": ""}), "X")

    def test_sanitize_windows_chars(self):
        self.assertEqual(d.sanitize_name('a<>:"/\\|?*b'), "a_________b")
        self.assertEqual(d.sanitize_name("  "), "未命名")

    def test_unique_base_handles_square_brackets(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            (folder / "Kitsune[v3.6].zip").write_text("x")
            self.assertEqual(
                d._unique_base("Kitsune[v3.6]", "48289", folder),
                "Kitsune[v3.6] (ll48289)",
            )
            self.assertEqual(d._unique_base("Other[v3.6]", "1", folder), "Other[v3.6]")

    def test_day_folder(self):
        self.assertEqual(d.day_folder("2026-12-03", "W-"), "W-2026.12.03")


if __name__ == "__main__":
    unittest.main()
