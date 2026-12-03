"""LoversLab 访问层：无头 Chrome + Cloudflare + 可选登录。

站点在 Cloudflare 后面，纯 HTTP 会一直停在 ``Just a moment...``（实测 curl /
requests 都是 403）。只有真实浏览器指纹才放行；**无头模式实测可以通过**
（前提是代理节点可用）。所以这里用 Playwright 驱动本机 Chrome，持久化浏览器
配置目录 —— Cloudflare 的 clearance cookie 和登录 cookie 都能跨轮复用。

下载附件（``?do=download``）要求登录：游客访问会得到
``Sorry, you do not have permission for that!``。账号密码放在 ``[auth]``，
也可以预先用 ``tools`` 里的浏览器登录一次，脚本复用 ``profile_dir``。
"""

from __future__ import annotations

import logging
import os
import time
from pathlib import Path
from typing import Any

log = logging.getLogger("loverslab")

BASE = "https://www.loverslab.com"
UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36"
)

CF_MARKERS = (
    "just a moment",
    "attention required",
    "checking your browser",
    "please wait",
    "verify you are human",
)

_STEALTH = """
Object.defineProperty(navigator,'webdriver',{get:()=>undefined});
Object.defineProperty(navigator,'plugins',{get:()=>[1,2,3,4,5]});
Object.defineProperty(navigator,'languages',{get:()=>['en-US','en']});
window.chrome = window.chrome || {runtime:{}};
const _gp = WebGLRenderingContext.prototype.getParameter;
WebGLRenderingContext.prototype.getParameter = function(p){
  if (p === 37445) return 'Intel Inc.';
  if (p === 37446) return 'Intel Iris OpenGL Engine';
  return _gp.call(this, p);
};
"""


class LoversLabError(RuntimeError):
    """访问层错误。"""


class ChallengeTimeout(LoversLabError):
    """Cloudflare 挑战没有在限定时间内通过（通常是代理节点挂了）。"""


class LoginRequired(LoversLabError):
    """需要登录才能下载。"""


class LoginError(LoversLabError):
    """自动登录失败（密码错 / 二次验证 / 风控）。"""


def _is_challenge(title: str) -> bool:
    low = (title or "").lower()
    return any(m in low for m in CF_MARKERS)


class LoversLabClient:
    """一个轮询周期内复用一个浏览器上下文。"""

    def __init__(
        self,
        *,
        profile_dir: str | Path,
        proxy: str | None = None,
        headless: bool = True,
        timeout: int = 60,
        cf_wait: int = 45,
        email: str = "",
        password: str = "",
        channel: str = "chrome",
    ) -> None:
        self.profile_dir = Path(profile_dir)
        self.profile_dir.mkdir(parents=True, exist_ok=True)
        self.proxy = proxy
        self.headless = headless
        self.timeout = int(timeout)
        self.cf_wait = int(cf_wait)
        self.email = (email or "").strip()
        self.password = (password or "").strip()
        self.channel = (channel or "").strip() or None
        self._pw: Any = None
        self._ctx: Any = None
        self._page: Any = None
        self.logged_in = False

    # ---------------------------------------------------------------- lifecycle

    def __enter__(self) -> "LoversLabClient":
        self.start()
        return self

    def __exit__(self, *exc: Any) -> None:
        self.close()

    def start(self) -> None:
        from playwright.sync_api import sync_playwright

        self._pw = sync_playwright().start()
        launch: dict[str, Any] = {
            "user_data_dir": str(self.profile_dir),
            "headless": self.headless,
            "args": [
                "--disable-blink-features=AutomationControlled",
                "--no-first-run",
                "--no-default-browser-check",
                "--disable-features=IsolateOrigins,site-per-process",
            ],
            "locale": "en-US",
            "viewport": {"width": 1440, "height": 960},
            "user_agent": UA,
            "accept_downloads": True,
        }
        if self.channel:
            launch["channel"] = self.channel
        if self.proxy:
            launch["proxy"] = {"server": self.proxy}
        self._ctx = self._pw.chromium.launch_persistent_context(**launch)
        self._ctx.add_init_script(_STEALTH)
        self._page = self._ctx.pages[0] if self._ctx.pages else self._ctx.new_page()
        self._page.set_default_timeout(self.timeout * 1000)
        log.info("浏览器已启动（headless=%s，profile=%s）", self.headless, self.profile_dir)

    def close(self) -> None:
        for obj, name in ((self._ctx, "context"), (self._pw, "playwright")):
            if obj is None:
                continue
            try:
                obj.close() if name == "context" else obj.stop()
            except Exception:  # noqa: BLE001 - 退出阶段不再抛错
                pass
        self._ctx = self._pw = self._page = None

    # ---------------------------------------------------------------- fetching

    def _pass_challenge(self, page: Any) -> None:
        deadline = time.time() + self.cf_wait
        while _is_challenge(page.title()):
            if time.time() >= deadline:
                raise ChallengeTimeout(f"Cloudflare 挑战未通过：{page.title()!r}")
            page.wait_for_timeout(1000)

    def fetch(self, url: str, *, wait_after: float = 1.2) -> str:
        """打开页面并返回 HTML；Cloudflare 挑战自动等待。"""
        if self._page is None:
            raise LoversLabError("浏览器未启动")
        page = self._page
        page.goto(url, wait_until="domcontentloaded", timeout=self.timeout * 1000)
        self._pass_challenge(page)
        if wait_after:
            page.wait_for_timeout(int(wait_after * 1000))
        return page.content()

    # ---------------------------------------------------------------- auth

    def ensure_login(self) -> bool:
        """有账号就尝试登录；返回当前是否已登录。"""
        if self._page is None:
            raise LoversLabError("浏览器未启动")
        page = self._page
        page.goto(f"{BASE}/login/", wait_until="domcontentloaded", timeout=self.timeout * 1000)
        self._pass_challenge(page)
        page.wait_for_timeout(800)

        # 已登录时 IPS 会把 /login/ 重定向走
        if "/login" not in page.url:
            self.logged_in = True
            return True

        if not (self.email and self.password):
            log.info("未配置 [auth] 账号，跳过登录（只能采元数据/预览图）")
            return False

        self._dismiss_age_gate(page)
        try:
            page.fill('input[name="auth"]', self.email)
            page.fill('input[name="password"]', self.password)
        except Exception as exc:  # noqa: BLE001
            raise LoginError(f"登录表单不可用：{exc}") from exc

        checkbox = page.query_selector('input[name="remember_me"]')
        if checkbox and not checkbox.is_checked():
            try:
                checkbox.check(force=True)
            except Exception:  # noqa: BLE001
                pass

        page.click('button[name="_processLogin"], #elSignIn_submit', timeout=15000)
        # 等登录跳转完成（IPS 登录成功后页面会出现 /logout/ 链接）
        try:
            page.wait_for_selector('a[href*="/logout/"]', timeout=15000)
        except Exception:  # noqa: BLE001 - 失败时下面统一判定
            pass
        page.wait_for_timeout(800)
        self._pass_challenge(page)

        content = page.content()
        low = content.lower()
        if "two-factor" in low or "verification code" in low or "two step" in low:
            raise LoginError("账号启用了二次验证：请在浏览器里手动登录一次，复用 profile_dir")
        if "/logout/" in content:
            self.logged_in = True
            log.info("LoversLab 登录成功")
            return True

        # 常见错误提示
        err = ""
        for pat in ('class="ipsType_negative"', "ipsMessage_error"):
            idx = content.find(pat)
            if idx >= 0:
                err = content[idx : idx + 300]
                break
        raise LoginError(f"登录失败（{page.url}）：{err[:200] or '页面里没有 logout 链接'}")

    @staticmethod
    def _dismiss_age_gate(page: Any) -> None:
        """LoversLab 的 18+ 弹窗。点不到不致命。"""
        for text in ("I am 18+", "Enter", "I am 18 or older"):
            try:
                btn = page.get_by_text(text, exact=False).first
                if btn.is_visible(timeout=800):
                    btn.click(timeout=2000, force=True)
                    page.wait_for_timeout(500)
                    return
            except Exception:  # noqa: BLE001
                continue

    # ---------------------------------------------------------------- download

    def download(self, url: str, dest: str | Path, *, timeout: int | None = None) -> str:
        """用浏览器会话下载附件；返回站点建议的文件名。

        附件下载必须登录；未登录时页面会落到
        ``Sorry, you do not have permission for that!``。
        """
        from playwright.sync_api import Error as PWError
        from playwright.sync_api import TimeoutError as PWTimeout

        if self._page is None:
            raise LoversLabError("浏览器未启动")
        page = self._page
        dest = Path(dest)
        dest.parent.mkdir(parents=True, exist_ok=True)
        part = dest.with_name(dest.name + ".part")
        timeout_ms = int((timeout or max(self.timeout, 120)) * 1000)

        try:
            with page.expect_download(timeout=timeout_ms) as info:
                try:
                    page.goto(url, wait_until="commit", timeout=timeout_ms)
                except PWError as exc:
                    # 导航被下载中断是预期行为；其它错误继续抛
                    if "ERR_ABORTED" not in str(exc):
                        raise
            dl = info.value
            dl.save_as(str(part))
            os.replace(part, dest)
            return dl.suggested_filename
        except PWTimeout as exc:
            title = ""
            body = ""
            try:
                title = page.title()
                body = page.content()[:4000]
            except Exception:  # noqa: BLE001
                pass
            if "permission" in body.lower() or "sign in" in body.lower():
                raise LoginRequired(
                    "下载被登录墙拦截（游客无下载权限）；请在 config.ll.ini 填 [auth]，"
                    "或先在浏览器里登录一次"
                ) from exc
            raise LoversLabError(f"下载超时（{title or page.url}）") from exc
        finally:
            part.unlink(missing_ok=True)
