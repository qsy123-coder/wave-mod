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
import random
import time
import urllib.parse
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
    "security check",
    "you are human",
    "enable javascript and cookies",
    "cf-chl",
)

# 无头 Chrome 的自动化痕迹远不止 navigator.webdriver。Cloudflare 的
# managed challenge / Turnstile 会查 plugin、WebGL、chrome 对象、窗口尺寸等；
# 这里按 puppeteer-extra-plugin-stealth 的常用集合补齐，保持各项互相一致。
_STEALTH = r"""
(() => {
  const def = (obj, prop, getter) => {
    try { Object.defineProperty(obj, prop, {get: getter, configurable: true}); } catch (e) {}
  };
  def(navigator, 'webdriver', () => undefined);
  def(navigator, 'languages', () => ['en-US', 'en']);
  def(navigator, 'platform', () => 'Win32');
  def(navigator, 'vendor', () => 'Google Inc.');
  def(navigator, 'hardwareConcurrency', () => 8);
  def(navigator, 'deviceMemory', () => 8);
  def(navigator, 'maxTouchPoints', () => 0);

  window.chrome = window.chrome || {};
  window.chrome.runtime = window.chrome.runtime || {};
  window.chrome.app = window.chrome.app || {
    isInstalled: false,
    InstallState: {DISABLED: 'disabled'},
    RunningState: {RUNNING: 'running'},
  };
  window.chrome.csi = window.chrome.csi || function () { return {}; };
  window.chrome.loadTimes = window.chrome.loadTimes || function () { return {}; };

  try {
    const mk = (name, filename, desc) => {
      const p = Object.create(Plugin.prototype);
      Object.defineProperties(p, {
        name: {value: name}, filename: {value: filename},
        description: {value: desc}, length: {value: 1},
      });
      return p;
    };
    const plugins = [
      mk('PDF Viewer', 'internal-pdf-viewer', 'Portable Document Format'),
      mk('Chrome PDF Viewer', 'internal-pdf-viewer', 'Portable Document Format'),
      mk('Chromium PDF Viewer', 'internal-pdf-viewer', 'Portable Document Format'),
      mk('Microsoft Edge PDF Viewer', 'internal-pdf-viewer', 'Portable Document Format'),
      mk('WebKit built-in PDF', 'internal-pdf-viewer', 'Portable Document Format'),
    ];
    plugins.item = (i) => plugins[i] || null;
    plugins.namedItem = (n) => plugins.find((p) => p.name === n) || null;
    plugins.refresh = () => {};
    def(navigator, 'plugins', () => plugins);
  } catch (e) {}

  const patchGL = (proto) => {
    if (!proto || !proto.getParameter) return;
    const gp = proto.getParameter;
    proto.getParameter = function (p) {
      if (p === 37445) return 'Google Inc. (Intel)';
      if (p === 37446) {
        return 'ANGLE (Intel, Intel(R) UHD Graphics 630 (0x00003E9B) ' +
               'Direct3D11 vs_5_0 ps_5_0, D3D11)';
      }
      return gp.call(this, p);
    };
  };
  patchGL(window.WebGLRenderingContext && WebGLRenderingContext.prototype);
  patchGL(window.WebGL2RenderingContext && WebGL2RenderingContext.prototype);

  def(window, 'outerWidth', () => window.innerWidth || 1440);
  def(window, 'outerHeight', () => (window.innerHeight || 960) + 85);

  if (navigator.permissions && navigator.permissions.query) {
    const orig = navigator.permissions.query.bind(navigator.permissions);
    navigator.permissions.query = (p) => (
      p && p.name === 'notifications'
        ? Promise.resolve({state: Notification.permission, onchange: null})
        : orig(p)
    );
  }
})();
"""


class LoversLabError(RuntimeError):
    """访问层错误。"""


class ChallengeTimeout(LoversLabError):
    """Cloudflare 挑战没有在限定时间内通过（通常是代理节点挂了）。"""


class LoginRequired(LoversLabError):
    """需要登录才能下载。"""


class LoginError(LoversLabError):
    """自动登录失败（密码错 / 二次验证 / 风控）。"""


class ExternalDownload(LoversLabError):
    """文件托管在站外（Mega / Google Drive 等），浏览器无法直接保存。"""

    def __init__(self, url: str) -> None:
        self.url = url
        super().__init__(f"外部下载链接：{url}")


def is_challenge_title(title: str) -> bool:
    """标题是否 Cloudflare 挑战页（纯函数，方便单测）。"""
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
        cf_wait: int = 90,
        cf_retries: int = 2,
        rotate_on_fail: bool = True,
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
        self.cf_retries = max(0, int(cf_retries))
        self.rotate_on_fail = bool(rotate_on_fail)
        self.email = (email or "").strip()
        self.password = (password or "").strip()
        self.channel = (channel or "").strip() or None
        self._pw: Any = None
        self._ctx: Any = None
        self._page: Any = None
        self.logged_in = False
        self._last_nudge = 0.0
        self._last_ts_click = 0.0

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
                "--lang=en-US",
            ],
            "locale": "en-US",
            "viewport": {"width": 1440, "height": 960},
            "user_agent": UA,
            "accept_downloads": True,
            "color_scheme": "light",
            "extra_http_headers": {"Accept-Language": "en-US,en;q=0.9"},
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

    def _page_is_challenge(self, page: Any) -> bool:
        """标题或挑战 DOM 任一命中即视为还在挑战页。"""
        try:
            if is_challenge_title(page.title()):
                return True
        except Exception:  # noqa: BLE001 - 页面可能正在导航
            pass
        try:
            if page.query_selector('#challenge-form, #cf-challenge-running'):
                return True
            # 正常页面也可能嵌 Turnstile 组件（登录/注册），必须有 IPS 主体
            # 才算「不是挑战页」。
            if page.query_selector('iframe[src*="challenges.cloudflare.com"]'):
                return not page.query_selector('#ipsLayout_mainArea, body.ipsApp')
        except Exception:  # noqa: BLE001
            return False
        return False

    def _nudge(self, page: Any) -> None:
        """挑战等待期间模拟真人：移动鼠标，必要时点一下 Turnstile 复选框。

        Cloudflare 的 managed challenge 有时会要求交互；完全静止的无头浏览器
        更容易被判成机器人。
        """
        now = time.time()
        if now - self._last_nudge >= 1.2:
            self._last_nudge = now
            try:
                page.mouse.move(
                    random.randint(180, 1250),
                    random.randint(120, 820),
                    steps=random.randint(2, 6),
                )
            except Exception:  # noqa: BLE001
                pass
        if now - self._last_ts_click >= 4.0:
            self._last_ts_click = now
            try:
                for frame in page.frames:
                    if "challenges.cloudflare.com" not in (frame.url or ""):
                        continue
                    try:
                        frame.click("body", position={"x": 30, "y": 30}, timeout=1200)
                    except Exception:  # noqa: BLE001
                        pass
            except Exception:  # noqa: BLE001
                pass

    def _pass_challenge(self, page: Any) -> None:
        # 关键：`domcontentloaded` 时 Cloudflare 脚本还没把挑战页渲染出来，
        # 立刻检查会看到正常标题并误判「已通过」，随后 fill/wait 才撞上挑战页。
        # 先等 2 秒让挑战有机会出现，再连续两次确认「确实不是挑战页」。
        page.wait_for_timeout(2000)
        deadline = time.time() + self.cf_wait
        while True:
            if not self._page_is_challenge(page):
                page.wait_for_timeout(500)
                if not self._page_is_challenge(page):
                    return
            if time.time() >= deadline:
                title = ""
                try:
                    title = page.title()
                except Exception:  # noqa: BLE001
                    pass
                raise ChallengeTimeout(f"Cloudflare 挑战未通过：{title!r}")
            self._nudge(page)
            page.wait_for_timeout(1000)

    def reset_site_cookies(self) -> None:
        """只清 Cloudflare 的 cookie，**保留登录态**。

        `cf_clearance` 与出口 IP 绑定：换了节点后旧 clearance 会让页面反复
        停在检查页，清掉后重新挑战反而更容易过。但如果直接 `clear_cookies()`
        会把 LoversLab 的登录 session 一起清掉，下载任务会突然变成游客。
        """
        if self._ctx is None:
            return
        try:
            cookies = self._ctx.cookies()
        except Exception as exc:  # noqa: BLE001
            log.warning("读取 cookie 失败：%s", exc)
            return
        cf = [
            c for c in cookies
            if str(c.get("name", "")).lower().startswith(("cf_", "__cf", "_cfuvid"))
        ]
        if not cf:
            return
        try:
            # 把过期时间设到 1970，浏览器会立即删掉
            self._ctx.add_cookies([{**c, "expires": 1} for c in cf])
            log.info("已清除 Cloudflare cookie %d 个（保留登录态）", len(cf))
        except Exception as exc:  # noqa: BLE001
            log.warning("按名清 cookie 失败，回退全清：%s", exc)
            try:
                self._ctx.clear_cookies()
            except Exception:  # noqa: BLE001
                pass

    def _dump_challenge(self, page: Any, url: str) -> None:
        """挑战最终失败时留一份现场（截图 + HTML），方便判断是 IP 还是指纹。"""
        try:
            out = self.profile_dir.parent / "status"
            out.mkdir(parents=True, exist_ok=True)
            stamp = time.strftime("%Y%m%d-%H%M%S")
            page.screenshot(path=str(out / f"ll_cf_fail_{stamp}.png"))
            (out / f"ll_cf_fail_{stamp}.html").write_text(
                f"<!-- {url} -->\n" + page.content(), encoding="utf-8"
            )
            log.warning("Cloudflare 失败现场已保存：%s/ll_cf_fail_%s.*", out, stamp)
        except Exception as exc:  # noqa: BLE001 - 诊断失败不影响主流程
            log.debug("保存挑战现场失败：%s", exc)

    def _recover(self, page: Any) -> None:
        """挑战失败后的恢复：换出口节点 + 清 clearance，再给一次机会。"""
        if self.rotate_on_fail:
            try:
                from gamebanana_watcher.clash import rotate_node

                result = rotate_node(f"{BASE}/")
                if result.get("ok"):
                    log.warning(
                        "Cloudflare 没过，已换节点：%s → %s",
                        result.get("previous") or "—", result.get("node"),
                    )
                else:
                    log.warning("换节点未成功：%s", result.get("error") or "")
            except Exception as exc:  # noqa: BLE001
                log.warning("换节点不可用：%s", exc)
        self.reset_site_cookies()
        try:
            page.wait_for_timeout(1500)
        except Exception:  # noqa: BLE001
            pass

    def fetch(self, url: str, *, wait_after: float = 1.2) -> str:
        """打开页面并返回 HTML；Cloudflare 挑战自动等待 + 失败重试。"""
        if self._page is None:
            raise LoversLabError("浏览器未启动")
        page = self._page
        attempts = self.cf_retries + 1
        last_exc: ChallengeTimeout | None = None
        for attempt in range(attempts):
            page.goto(url, wait_until="domcontentloaded", timeout=self.timeout * 1000)
            try:
                self._pass_challenge(page)
            except ChallengeTimeout as exc:
                last_exc = exc
                log.warning(
                    "Cloudflare 挑战失败（第 %d/%d 次）：%s",
                    attempt + 1, attempts, exc,
                )
                if attempt + 1 >= attempts:
                    break
                self._recover(page)
                continue
            if wait_after:
                page.wait_for_timeout(int(wait_after * 1000))
            return page.content()
        self._dump_challenge(page, url)
        raise last_exc or ChallengeTimeout("Cloudflare 挑战未通过")

    # ---------------------------------------------------------------- auth

    def ensure_login(self) -> bool:
        """有账号就尝试登录；返回当前是否已登录。"""
        if self._page is None:
            raise LoversLabError("浏览器未启动")
        page = self._page
        # 先过首页再进登录页：直接访问 /login/ 更容易被 Cloudflare 二次挑战；
        # 首页拿到 clearance 后，登录页通常直接给表单（实测）。
        page.goto(f"{BASE}/", wait_until="domcontentloaded", timeout=self.timeout * 1000)
        self._pass_challenge(page)
        page.wait_for_timeout(500)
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

        # 登录页比普通页面更容易被 Cloudflare 拦（实测会二次下发挑战），
        # 等表单时如果又出现挑战页，过掉挑战再等一次。
        from playwright.sync_api import TimeoutError as PWTimeout

        for attempt in range(2):
            try:
                page.wait_for_selector('input[name="auth"]', timeout=20000)
                break
            except PWTimeout:
                if attempt == 0 and self._page_is_challenge(page):
                    log.info("登录页出现 Cloudflare 挑战，等待通过…")
                    self._pass_challenge(page)
                    continue
                self._dump_challenge(page, f"{BASE}/login/")
                raise LoginError(
                    "登录表单没出现（可能是 Cloudflare 安全校验未通过），"
                    f"当前标题：{page.title()!r}"
                )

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

    @staticmethod
    def _is_external_url(url: str) -> bool:
        try:
            host = (urllib.parse.urlsplit(url).hostname or "").lower()
        except Exception:  # noqa: BLE001
            return False
        return bool(host) and not host.endswith("loverslab.com")

    def download(self, url: str, dest: str | Path, *, timeout: int | None = None) -> str:
        """用浏览器会话下载附件；返回站点建议的文件名。

        IPS 的下载是两段式的：
          1. ``?do=download`` 返回“Download your files”确认页；
          2. 点确认按钮后先走 15 秒倒计时（AJAX 返回 download/currentTime），
             再把 ``window.location`` 指向确认链接。
        确认链接可能是附件本身（触发浏览器下载），也可能是 **站外链接**
        （Mega / Google Drive）——后者抛 :class:`ExternalDownload`，由下载器
        记为「需手动下载」，不能当失败反复重试。
        """
        from playwright.sync_api import Error as PWError

        if self._page is None:
            raise LoversLabError("浏览器未启动")
        page = self._page
        dest = Path(dest)
        dest.parent.mkdir(parents=True, exist_ok=True)
        part = dest.with_name(dest.name + ".part")
        timeout_s = int(timeout or max(self.timeout, 180))
        attempts = self.cf_retries + 1
        last_exc: Exception | None = None

        downloads: list[Any] = []

        def _on_download(dl: Any) -> None:
            downloads.append(dl)

        def _hook_new_page(pg: Any) -> None:
            try:
                pg.on("download", _on_download)
            except Exception:  # noqa: BLE001
                pass

        page.on("download", _on_download)
        if self._ctx is not None:
            self._ctx.on("page", _hook_new_page)

        try:
            for attempt in range(attempts):
                downloads.clear()
                part.unlink(missing_ok=True)   # 上一次失败可能留下半截文件
                try:
                    try:
                        page.goto(url, wait_until="domcontentloaded", timeout=timeout_s * 1000)
                    except PWError as exc:
                        # 直接附件会让导航以 ERR_ABORTED 结束，下载事件已入队
                        if "ERR_ABORTED" not in str(exc):
                            raise
                    if self._page_is_challenge(page):
                        self._pass_challenge(page)

                    # 已进入“Download your files”确认页：点下载按钮触发倒计时
                    if not downloads:
                        link = page.query_selector(
                            'a[data-action="download"], a[href*="confirm=1"]'
                        )
                        if link:
                            log.info("进入下载确认页，点击下载（站点有 15 秒倒计时）")
                            try:
                                link.click()
                            except Exception as exc:  # noqa: BLE001
                                log.warning("点击下载按钮失败：%s", exc)

                    deadline = time.time() + timeout_s
                    external = ""
                    while time.time() < deadline:
                        if downloads:
                            break
                        try:
                            current = page.url
                        except Exception:  # noqa: BLE001
                            current = ""
                        if current and self._is_external_url(current):
                            external = current
                            break
                        page.wait_for_timeout(500)

                    if downloads:
                        dl = downloads[0]
                        dl.save_as(str(part))
                        os.replace(part, dest)
                        return dl.suggested_filename
                    if external:
                        raise ExternalDownload(external)

                    body = ""
                    try:
                        body = page.content()[:4000]
                    except Exception:  # noqa: BLE001
                        pass
                    if "permission" in body.lower() or "sign in" in body.lower():
                        raise LoginRequired(
                            "下载被登录墙拦截（游客无下载权限）；请在 config.ll.ini 填 [auth]，"
                            "或先在浏览器里登录一次"
                        )
                    raise LoversLabError(f"下载超时（{page.title() or page.url}）")
                except (ExternalDownload, LoginRequired):
                    raise
                except Exception as exc:  # noqa: BLE001
                    last_exc = exc
                    if attempt + 1 < attempts:
                        log.warning("下载失败，换节点/清 cookie 后重试：%s", exc)
                        self._recover(page)
                        continue
                    raise
        finally:
            try:
                page.remove_listener("download", _on_download)
            except Exception:  # noqa: BLE001
                pass
            if self._ctx is not None:
                try:
                    self._ctx.remove_listener("page", _hook_new_page)
                except Exception:  # noqa: BLE001
                    pass
            part.unlink(missing_ok=True)
        raise LoversLabError(f"下载失败：{last_exc}")

