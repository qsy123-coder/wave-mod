"""LoversLab 鸣潮 Mod 更新监测（**本机运行**）。

为什么在本机跑：站点在 Cloudflare 后面，纯 HTTP 一律 403；而且附件下载要求登录。
本机用无头 Chrome（Playwright + 系统 Chrome）过 Cloudflare，登录态存在持久化
profile 里，下载队列由独立计划任务慢慢跑。
"""

__version__ = "1.0.0"
