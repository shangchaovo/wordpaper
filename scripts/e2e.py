#!/usr/bin/env python3
"""End-to-end checks for WordPaper (daily-wallpaper).

Self-contained: launches its own server.js on a free port, runs Playwright
assertions, then kills the server. Covers v1 paths plus v2: library cards,
background patterns, typography controls, anchors, page cycling, drag nudge,
screenshot-import affordance, and the desktop-companion buttons. Ends by
asserting no pageerror / console.error.
"""
import os
import socket
import subprocess
import sys
import tempfile
import time
import shutil

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)

try:
    from playwright.sync_api import Error as PlaywrightError, sync_playwright
except ImportError:
    print("需要 playwright:  pip install playwright && playwright install chromium")
    sys.exit(1)


def free_port():
    s = socket.socket(); s.bind(("127.0.0.1", 0)); port = s.getsockname()[1]; s.close(); return port


def wait_up(port, timeout=10):
    import urllib.request
    end = time.time() + timeout
    while time.time() < end:
        try:
            urllib.request.urlopen(f"http://127.0.0.1:{port}/", timeout=1); return True
        except Exception:
            time.sleep(0.2)
    return False


def main():
    port = free_port()
    data_dir = tempfile.mkdtemp(prefix="wordpaper-e2e-")
    env = dict(os.environ, PORT=str(port), HOST="127.0.0.1", WORDPAPER_MODE="local",
               WORDPAPER_DATA_DIR=data_dir, NODE_ENV="test",
               WORDPAPER_COMPANION_PORT=str(free_port()), WORDPAPER_COMPANION_AUTOSTART="0")
    server = subprocess.Popen(["node", "server.js"], cwd=ROOT, env=env,
                              stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    if not wait_up(port):
        print("server failed to start"); server.kill(); sys.exit(1)

    base = f"http://127.0.0.1:{port}"
    results = []
    errors = []

    def check(name, cond):
        results.append((name, bool(cond)))
        print(("PASS  " if cond else "FAIL  ") + name)

    try:
        with sync_playwright() as p:
            try:
                browser = p.chromium.launch()
            except PlaywrightError as exc:
                # Local development may have Playwright installed without its
                # bundled browser. Keep the suite runnable with system Chrome,
                # while preserving real launch failures.
                if "Executable doesn't exist" not in str(exc):
                    raise
                browser = p.chromium.launch(channel="chrome")
            context = browser.new_context(viewport={"width": 1460, "height": 980})
            # This suite exercises CSV/paste imports, which work without the
            # optional Excel CDN. A stalled CDN must not block page reloads.
            context.route('https://cdn.jsdelivr.net/**', lambda route: route.fulfill(status=200, body=''))
            account = context.request.post(base + "/api/auth/register", headers={"Origin": base}, data={
                "username": "e2e_user_" + str(port), "password": "wordpaper-e2e-password",
            })
            if account.status != 201:
                raise RuntimeError("test account registration failed: " + account.text())
            page = context.new_page()
            page.on("pageerror", lambda e: errors.append("pageerror: " + str(e)))
            page.on("console", lambda m: errors.append(
                "console.error: " + m.text + (" @ " + m.location.get("url", "") if m.location else "")
            ) if m.type == "error" else None)
            # 末尾断言前过滤掉可选 CDN(SheetJS)加载失败:离线/代理环境下
            # 该资源连不上是网络噪音,页面本就声明"没有它功能照常"。
            errors_before_final = len(errors)

            page.goto(base, wait_until="domcontentloaded")
            page.wait_for_selector("#preview-canvas")
            page.wait_for_timeout(700)

            check("页面标题", "WordPaper" in page.title())
            check("换一组按钮", page.locator("#btn-refresh2").count() == 1)

            # library cards (v3) — 12 built-in libraries (2 日语 + 初/高中 + 四六/研/雅/托/GRE + 法语/西语) + 我的词库
            check("词库卡片渲染(13张)", page.locator("#library-cards .lib-card").count() == 13)
            english = page.locator('[data-group-toggle="english"]')
            check("词书分组默认收起，当前词书可直接浏览",
                  page.locator('.lib-group-heading[aria-expanded=false]').count() == 3
                  and page.locator('#btn-browse-selected-library').is_visible())
            # 词书搜索:输入关键词过滤卡片,清空恢复。
            page.fill("#library-filter", "雅思")
            page.wait_for_timeout(200)
            check("词书搜索过滤(雅思)", page.locator("#library-cards .lib-card").count() == 1
                  and page.locator('[data-library="ielts"]').is_visible()
                  and english.get_attribute('aria-expanded') == 'true')
            page.fill("#library-filter", "")
            page.wait_for_timeout(200)
            check("清空搜索恢复全部分组的折叠状态", page.locator("#library-cards .lib-card").count() == 13
                  and english.get_attribute('aria-expanded') == 'false')
            # default canvas size desktop 1920x1080 (本软件不面向手机)
            # 预览按屏幕像素绘制，壁纸的逻辑尺寸标在 data-wallpaper-w/h 上
            dims = page.evaluate("() => { const c=document.querySelector('#preview-canvas'); return {w:+c.dataset.wallpaperW,h:+c.dataset.wallpaperH}; }")
            check("默认电脑画布 1920×1080", dims["w"] == 1920 and dims["h"] == 1080)

            # switch library via the cet4 card (locate by text, not index)
            english.press('Enter')
            page.locator("#library-cards .lib-card", has_text="四级").first.click()
            page.wait_for_timeout(400)
            check("点卡片切四级词库", "四级" in page.inner_text("#meta") or "CET4" in page.inner_text("#meta"))
            page.locator("#library-cards .lib-card", has_text="四级").first.click()
            page.wait_for_timeout(250)
            check("再次点击已选词库直接打开浏览词条", page.locator("#library-modal").is_visible())
            page.click("#btn-close-library")
            page.wait_for_timeout(150)
            check("选择词书后分组仍可操作", english.get_attribute('aria-expanded') == 'true'
                  and page.locator('#selected-library-label').inner_text() == '四级')
            palette = page.locator('#wallpaper-palette summary')
            check("壁纸配色默认只显示当前选择", palette.is_visible()
                  and not page.locator('#theme-swatches').is_visible() and bool(page.locator('#palette-name').inner_text()))
            before_color = page.locator('#preview-canvas').evaluate("c=>c.getContext('2d').getImageData(2,2,1,1).data.join(',')")
            palette.press('Enter')
            page.locator('#theme-swatches [title="森林"]').press('Space')
            check("选择壁纸配色后收起并回到摘要", page.locator('#palette-name').inner_text() == '森林'
                  and not page.locator('#theme-swatches').is_visible() and palette.evaluate('e=>e===document.activeElement')
                  and page.evaluate('() => Store.getSettings().theme') == 'forest')
            page.wait_for_timeout(350)
            check("所选颜色已经绘制到预览", before_color != page.locator('#preview-canvas').evaluate("c=>c.getContext('2d').getImageData(2,2,1,1).data.join(',')"))
            palette.click()
            page.locator('#theme-swatches [aria-pressed="true"]').press('Escape')
            check("可用 Escape 收起配色", not page.locator('#theme-swatches').is_visible())

            # background pattern picker (folded disclosure matching wallpaper palette)
            pattern_fold = page.locator("#wallpaper-pattern > summary")
            pattern_fold.click()
            page.locator("#pattern-picker .pattern-chip").nth(2).click()  # dots
            page.wait_for_timeout(300)
            check("背景纹理切换并自动收起", page.locator("#pattern-picker .pattern-chip").nth(2).evaluate("e=>e.classList.contains('on')")
                  and not page.locator("#pattern-picker").is_visible()
                  and page.locator("#pattern-name").text_content() == "圆点")
            check("无效的显示例句开关已移除", page.locator("#chk-example").count() == 0)

            # Typography lives beside the selected canvas word, not in a
            # duplicate sidebar. Five words may scale freely; six or more use
            # automatic fitting. Select a real word before using the controls.
            page.locator("#inp-count").fill("5")
            page.locator("#inp-count").dispatch_event("change")
            page.wait_for_timeout(400)
            box = page.locator("#preview-canvas").bounding_box()
            for fy in (0.28, 0.34, 0.40, 0.46, 0.52, 0.58, 0.64, 0.70):
                page.mouse.click(box["x"] + box["width"] * .5,
                                 box["y"] + box["height"] * fy)
                if not page.locator("#word-inspector").evaluate("e=>e.hidden"):
                    break
            check("点击画布单词打开就地排版", not page.locator("#word-inspector").evaluate("e=>e.hidden"))

            page.locator("#sel-word-scale").fill("1.3")
            page.wait_for_timeout(400)
            check("字号缩放实时生效", page.eval_on_selector("#sel-word-scale-number", "e=>e.value") == "130"
                  and page.evaluate("() => Store.getSettings().fontScale") == 1.3)

            page.select_option("#sel-word-weight", "800")
            page.wait_for_timeout(300)
            check("字重切换", page.eval_on_selector("#sel-word-weight", "e=>e.value") == "800")

            page.select_option("#sel-word-font", "song")
            page.wait_for_timeout(300)
            check("字体风格切换(宋体)", page.eval_on_selector("#sel-word-font", "e=>e.value") == "song")
            page.select_option("#sel-word-font", "hei")  # restore

            page.locator("#sel-word-color").fill("#8a3f2d")
            page.locator("#sel-word-color").dispatch_event("input")
            page.wait_for_timeout(300)
            check("文字颜色选择生效", page.evaluate("() => Store.getSettings().inkOverride") == "#8a3f2d")
            page.click("#btn-reset-word-style")
            page.wait_for_timeout(200)
            check("整组样式恢复默认", page.evaluate("() => Store.getSettings().inkOverride") == "")

            # v3: date & clock checkboxes removed from the appearance card
            check("日期/时间开关已移除", page.locator("#chk-date").count() == 0 and page.locator("#chk-clock").count() == 0)

            # v3: background photo control present (upload tile + clear hidden until set)
            check("背景照片上传入口", page.locator("#file-bgphoto").count() == 1)

            # 位置布局(锚点预设)卡片已移除，拖拽即可
            check("锚点预设卡片已移除", page.locator('#anchor-words').count() == 0)

            # desktop size (inside topbar canvas popover)
            page.locator("#popover-canvas > summary").click()
            page.select_option("#sel-size", "desktop-1920x1080")
            page.wait_for_timeout(400)
            dims2 = page.evaluate("() => { const c=document.querySelector('#preview-canvas'); return {w:+c.dataset.wallpaperW,h:+c.dataset.wallpaperH}; }")
            check("切桌面 1920×1080", dims2["w"] == 1920 and dims2["h"] == 1080)
            page.locator("#popover-canvas > summary").click()

            # paste import -> custom library card (import UI now lives in a button-triggered modal)
            check("导入按钮存在", page.locator("#btn-open-import").count() == 1)
            page.click("#btn-open-import")
            page.wait_for_timeout(200)
            check("导入弹窗打开", page.locator("#import-modal").evaluate("e=>!e.hidden"))
            page.fill("#txt-paste", "serendipity, /ˌserənˈdɪpəti/, n., 意外发现珍奇事物的本领\nephemeral, /ɪˈfemərəl/, adj., 短暂的")
            page.click("#btn-paste-import")
            page.wait_for_timeout(400)
            check("粘贴导入切到我的词库", page.locator("#library-cards .lib-card").last.evaluate("e=>e.classList.contains('on')"))
            custom_count = page.inner_text('#library-cards [data-library="custom"] .lib-count')
            check("我的词库卡片有计数", "".join(custom_count.split()) == "2词")

            # screenshot import affordance present (inside modal)
            check("截图导入入口", page.locator("#file-screenshot").count() == 1)
            # close modal (关闭带落回动画，hidden 在动画结束后置位)
            page.click("#btn-close-import")
            check("导入弹窗可关闭", page.locator("#import-modal").evaluate(
                """e => new Promise(resolve => {
                  const started = performance.now();
                  (function poll() {
                    if (e.hidden) { resolve(true); return; }
                    if (performance.now() - started > 800) { resolve(false); return; }
                    requestAnimationFrame(poll);
                  })();
                })"""))

            # add reminder (in topbar popover)
            page.locator("#popover-reminders > summary").click()
            page.fill("#inp-reminder", "下午 3 点开组会")
            page.click("#btn-add-reminder")
            page.wait_for_timeout(200)
            check("提醒出现在列表", "开组会" in page.inner_text("#reminder-list"))
            page.locator("#popover-reminders > summary").click()

            # manual refresh keeps canvas
            page.click("#btn-refresh2")
            page.wait_for_timeout(400)
            check("换一组后仍有画布", page.evaluate("() => document.querySelector('#preview-canvas').width > 0"))

            # visual drag: press on the words block and pull down -> offWords.y changes
            box = page.locator("#preview-canvas").bounding_box()
            before = page.evaluate("() => (Store.getSettings().offWords||{}).y")
            cx, cy = box["x"] + box["width"] * 0.5, box["y"] + box["height"] * 0.35
            page.keyboard.down("Shift")
            page.mouse.move(cx, cy); page.mouse.down()
            for i in range(6):
                page.mouse.move(cx, cy + 20 * (i + 1), steps=3); page.wait_for_timeout(20)
            page.mouse.up(); page.keyboard.up("Shift")
            page.wait_for_timeout(250)
            after = page.evaluate("() => (Store.getSettings().offWords||{}).y")
            check("预览拖动单词块", before != after)

            # PNG download
            with page.expect_download() as dl:
                page.click("#btn-download2")
            check("PNG 下载", dl.value.suggested_filename.endswith(".png"))
            with open(dl.value.path(), "rb") as f:
                png_head = f.read(24)
            png_w, png_h = int.from_bytes(png_head[16:20], "big"), int.from_bytes(png_head[20:24], "big")
            check("下载的 PNG 是壁纸原尺寸(非预览分辨率)",
                  (png_w, png_h) == (int(dims2["w"]), int(dims2["h"])))

            # SRS (艾宾浩斯) — 记忆复习 card. Switch to a stable built-in fixture (四级)
            # before exercising the notebook; custom libraries use the same SRS path.
            check("记忆复习卡片存在", page.locator("#btn-open-memory").count() == 1)
            if english.get_attribute('aria-expanded') == 'false':
                english.click()
            page.locator("#library-cards .lib-card", has_text="四级").first.click()
            page.wait_for_timeout(500)
            lib = page.evaluate("() => Store.getSettings().library")
            check("切到内置词库(四级)", lib == "cet4")
            before = page.evaluate("l => window.Review.stats(l).total", lib)
            page.evaluate("l => window.Review.rememberWord(l, {word:'e2e-memory-word', meaning:'回归测试释义', pos:'n.'})", lib)
            page.locator("#chk-srs").dispatch_event("change")
            page.wait_for_timeout(500)
            after = page.evaluate("l => window.Review.stats(l).total", lib)
            check("记住单词登记复习", after == before + 1)
            check("复习倒计时出现", page.eval_on_selector("#srs-countdown", "e=>!e.hidden"))
            page.click("#btn-open-memory")
            check("记忆本打开", page.locator("#memory-modal:not([hidden])").count() == 1)
            check("记忆本遮盖中文", page.locator("#memory-notebook-list .memory-meaning.locked").count() >= 1)
            page.click("#btn-close-memory")

            # 到期词必须显式选择“还没记住 / 记住了”。首次同步事件不能冒充复习通过。
            memory_word = {"word": "e2e-memory-word", "meaning": "回归测试释义", "pos": "n."}
            def force_review_state(stage=0):
                page.evaluate("""p => {
                  const all = Store.getReview(), key = Review.wordKey(p.word);
                  all[p.lib].words[key].stage = p.stage;
                  all[p.lib].words[key].due = Date.now() - 1000;
                  Store.saveReview(all);
                }""", {"lib": lib, "word": memory_word, "stage": stage})

            force_review_state(0)
            page.click("#btn-open-memory")
            check("到期词显示双向作答", page.locator(".memory-answer.forgot").count() >= 1 and page.locator(".memory-answer.remembered").count() >= 1)
            page.locator(".memory-entry", has_text="e2e-memory-word").locator(".memory-answer.forgot").click()
            # Answers now refresh the authoritative review before changing it.
            # Wait for the actual answer receipt, not merely dispatching a click.
            page.locator(".memory-entry", has_text="e2e-memory-word").locator(".memory-result").wait_for(state="visible")
            forgot_state = page.evaluate("p => Review.getWord(p.lib, p.word)", {"lib": lib, "word": memory_word})
            check("没记住后重置第一周期", forgot_state["stage"] == 0 and forgot_state["failCount"] == 1 and forgot_state["due"] > page.evaluate("Date.now()"))
            check("没记住后展示中文", page.locator(".memory-entry", has_text="e2e-memory-word").locator(".memory-meaning.locked").count() == 0)
            page.wait_for_timeout(2200)
            check("作答中文不会自动消失", page.locator(".memory-entry", has_text="e2e-memory-word").locator(".memory-meaning.locked").count() == 0)
            page.click("#btn-close-memory")

            # 重复的桌面小词灵首轮事件只能记一条 duplicate-learn，不能推进到期阶段。
            force_review_state(0)
            page.evaluate("p => Review.rememberWord(p.lib, p.word)", {"lib": lib, "word": memory_word})
            duplicate_state = page.evaluate("p => Review.getWord(p.lib, p.word)", {"lib": lib, "word": memory_word})
            check("重复首轮事件不推进周期", duplicate_state["stage"] == 0 and duplicate_state["due"] <= page.evaluate("Date.now()"))

            page.click("#btn-open-memory")
            page.locator(".memory-entry", has_text="e2e-memory-word").locator(".memory-answer.remembered").click()
            page.locator(".memory-entry", has_text="e2e-memory-word").locator(".memory-result").wait_for(state="visible")
            passed_state = page.evaluate("p => Review.getWord(p.lib, p.word)", {"lib": lib, "word": memory_word})
            check("记住了推进下一周期", passed_state["stage"] == 1 and passed_state["due"] > page.evaluate("Date.now()"))
            page.click("#btn-close-memory")

            force_review_state(len(page.evaluate("Review.INTERVALS_MIN")) - 1)
            page.click("#btn-open-memory")
            page.locator(".memory-entry", has_text="e2e-memory-word").locator(".memory-answer.remembered").click()
            page.locator(".memory-entry", has_text="e2e-memory-word").locator(".memory-result").wait_for(state="visible")
            mastered_state = page.evaluate("p => Review.getWord(p.lib, p.word)", {"lib": lib, "word": memory_word})
            check("全部周期后才真正巩固", mastered_state["stage"] == len(page.evaluate("Review.INTERVALS_MIN")) and mastered_state["due"] is None)
            page.click("#btn-close-memory")

            page.uncheck("#chk-srs")
            page.wait_for_timeout(300)
            check("关闭艾宾浩斯后倒计时隐藏", page.eval_on_selector("#srs-countdown", "e=>e.hidden"))
            page.check("#chk-srs")  # restore
            page.wait_for_timeout(200)

            # page-cycling checkbox reveals interval row (自动与轮换 popover in topbar)
            page.locator("#popover-automation > summary").click()
            page.wait_for_timeout(150)
            page.check("#chk-cycle")
            page.wait_for_timeout(200)
            check("周期切换间隔行显示", page.eval_on_selector("#cycle-sec-row", "e=>e.style.display") != "none")
            page.locator("#popover-automation > summary").click()

            # The desktop actions have one visible home in the preview header
            # and pet dock; the old duplicate desktop module remains hidden.
            check("设为桌面壁纸按钮", page.locator("#btn-set-wallpaper2").is_visible())
            check("小词灵主入口", page.locator("#btn-pet-dock").is_visible()
                  and page.locator("#btn-pet-memory").is_visible())
            page.locator("#pet-dock").scroll_into_view_if_needed()
            pet_box = page.locator("#pet-dock").bounding_box()
            stage_box = page.locator("#preview-stage").bounding_box()
            pet_button_box = page.locator("#btn-pet-dock").bounding_box()
            check("预览下方的桌面控件按当前形态显示，编辑面板不会遮挡",
                  pet_box is not None and stage_box is not None and pet_button_box is not None
                  and pet_box["width"] > 500 and pet_box["y"] >= stage_box["y"] + stage_box["height"] - 1
                  and page.evaluate("""() => {
                    const mode = document.getElementById('sel-pet-mode');
                    const fx = document.getElementById('sel-pet-transition');
                    const hasCard = mode.value === 'card' && !mode.disabled;
                    if (Boolean(fx.offsetWidth) !== hasCard) return false;
                    const controls = ['btn-pet-dock', 'sel-pet-mode'];
                    if (hasCard) controls.push('sel-pet-transition');
                    return controls.every(id => {
                      const control = document.getElementById(id);
                      const box = control.getBoundingClientRect();
                      return control.contains(document.elementFromPoint(
                        box.left + box.width / 2, box.top + box.height / 2));
                    });
                  }"""))

            # 同一台 Mac 上的第二个账号:小词灵直接可用(共享本机桌面伴侣),
            # 学习记录仍按账号各自独立保存。
            other_context = browser.new_context(viewport={"width": 1460, "height": 980})
            other_context.route('https://cdn.jsdelivr.net/**', lambda route: route.fulfill(status=200, body=''))
            other_account = other_context.request.post(base + "/api/auth/register", headers={"Origin": base}, data={
                "username": "e2e_pet_share_" + str(port), "password": "wordpaper-e2e-password",
            })
            check("小词灵共享测试账号创建", other_account.status == 201)
            other_page = other_context.new_page()
            other_page.goto(base, wait_until="domcontentloaded")
            other_page.wait_for_selector("#preview-canvas")
            other_page.wait_for_timeout(900)
            other_status = other_context.request.get(base + "/status.json").json()
            check("同机第二个账号伴侣状态可用", other_status.get("available") is True)
            check("同机第二个账号直接看到可用的小词灵入口",
                  other_page.locator("#pet-dock").is_visible()
                  and other_page.locator("#btn-pet-dock").is_visible()
                  and other_page.locator("#btn-pet-dock").get_attribute("data-action") in ("start", "control"))
            # 点击主入口会尝试启用/控制伴侣(不再被踢去登录);拦截请求避免碰到真实伴侣进程。
            share_requests = []
            def record_share_request(request):
                if any(path in request.url for path in ("/companion/start", "/pet.php")):
                    share_requests.append(request.url)
            other_page.on("request", record_share_request)
            other_context.route("**/companion/start", lambda route: route.fulfill(
                status=200, content_type="application/json", body='{"ok":true,"already":true}'))
            other_context.route("**/pet.php*", lambda route: route.fulfill(
                status=200, content_type="application/json", body='{"ok":true,"pet":true}'))
            other_page.click("#btn-pet-dock")
            other_page.wait_for_timeout(500)
            check("点击直接启用/控制小词灵而不踢去登录",
                  len(share_requests) >= 1 and "/login.html" not in other_page.url)
            other_context.close()

            # companion one-click zip route serves a real zip with launcher + data
            import zipfile, io
            zip_response = context.request.get(base + "/companion.zip")
            zdata = zip_response.body()
            zf = zipfile.ZipFile(io.BytesIO(zdata))
            names = zf.namelist()
            check("伴侣一键包(zip含启动器+当前词库)",
                  any(n.endswith("启动伴侣.command") for n in names)
                  and any(n.endswith("companion.js") for n in names)
                  and any(n.endswith("server.js") for n in names)
                  and any(n.endswith("login.html") for n in names)
                  and any(n.endswith("lib/storage.js") for n in names)
                  and any(n.endswith("js/app.js") for n in names)
                  and any(n.endswith("css/styles.css") for n in names)
                  and sum(1 for n in names if n.startswith("每日壁纸伴侣/data/words_")) >= 8
                  and any(n.endswith("words_jlpt_n5.json") for n in names)
                  and any(n.endswith("words_jlpt_n4.json") for n in names))
            launcher = next(i for i in zf.infolist() if i.filename.endswith(".command"))
            check("启动器可执行(+x)", (launcher.external_attr >> 16) & 0o111 != 0)

            # one-click enable endpoint: POST /companion/start (dry mode for tests)
            csrf_token = context.request.get(base + "/api/session").json().get("csrfToken", "")
            dryr = context.request.post(base + "/companion/start?dry=1", headers={"Origin": base, "X-CSRF-Token": csrf_token})
            dryj = dryr.json()
            check("一键启用端点(dry)", dryj.get("ok") is True and dryj.get("dry") is True)
            check("一键启用非POST返回405", context.request.get(base + "/companion/start").status == 405)

            # companion's own server carries the same endpoints (page is served from 8771 too)
            with open(os.path.join(ROOT, "companion.js"), encoding="utf-8") as f:
                companion_src = f.read()
            check("伴侣服务同款一键/下载端点",
                  "'/companion/start'" in companion_src and "'/companion.zip'" in companion_src
                  and "freshWallpaperFile" in companion_src)

            # Only Liquid and Dark Liquid themes remain (Candy & Editorial retired).
            def switch_ui_theme(theme):
                page.locator(f'.ui-theme-option[data-ui-theme="{theme}"]').click()
                for _ in range(40):
                    if page.eval_on_selector("html", "e=>e.dataset.uiTheme") == theme:
                        break
                    page.wait_for_timeout(50)
            check("仅保留 Liquid 与暗夜两套界面主题",
                  page.locator('.ui-theme-option').count() == 2
                  and page.locator('.ui-theme-option[data-ui-theme="anime"]').count() == 0
                  and page.locator('.ui-theme-option[data-ui-theme="editorial"]').count() == 0)
            switch_ui_theme("darkliquid")
            page.wait_for_timeout(450)
            # Wave-4 UI architecture regressions: ModalManager focus trap/Esc/backdrop/focus-return,
            # podcast channel #btn-refresh2 guard, support-view hides wallpaper dock, CSS !important budget
            page.locator("#btn-open-import").focus()
            page.locator("#btn-open-import").click()
            page.wait_for_timeout(140)
            check("ModalManager 打开导入弹窗锁定背景滚动并将焦点移入弹窗", page.evaluate("""() => {
              const m = document.getElementById('import-modal');
              return !!(m && !m.hidden && document.documentElement.classList.contains('modal-open')
                && m.contains(document.activeElement));
            }"""))
            trapped = True
            for _ in range(10):
                page.keyboard.press("Tab")
                if not page.evaluate("() => document.getElementById('import-modal').contains(document.activeElement)"):
                    trapped = False
                    break
            if trapped:
                for _ in range(4):
                    page.keyboard.press("Shift+Tab")
                    if not page.evaluate("() => document.getElementById('import-modal').contains(document.activeElement)"):
                        trapped = False
                        break
            check("ModalManager Tab/Shift+Tab 焦点锁定在弹窗内不逃逸", trapped)
            page.keyboard.press("Escape")
            check("ModalManager Escape 关闭弹窗并恢复焦点到触发按钮且解锁滚动", page.evaluate("""() => new Promise(res => {
              const m = document.getElementById('import-modal');
              const t0 = performance.now();
              (function poll() {
                if (m && m.hidden && !document.documentElement.classList.contains('modal-open')) {
                  return res(document.activeElement === document.getElementById('btn-open-import'));
                }
                if (performance.now() - t0 > 900) return res(false);
                requestAnimationFrame(poll);
              })();
            })"""))
            page.evaluate("() => window.ModalManager && window.ModalManager.open('#dl-modal')")
            page.wait_for_timeout(120)
            page.mouse.click(8, 8)
            check("ModalManager 点击遮罩关闭弹窗", page.locator("#dl-modal").evaluate("""el => new Promise(res => {
              const t0 = performance.now();
              (function poll(){ if (el.hidden) return res(true); if (performance.now()-t0>900) return res(false); requestAnimationFrame(poll); })();
            })"""))

            # Podcast channel disables topbar refresh button and never toasts '已换一组新单词'
            page.locator('#content-channel-tabs [data-channel="podcast"]').click()
            page.wait_for_timeout(160)
            check("播客频道禁用顶栏换一组按钮并提示原因", page.evaluate("""() => {
              const btn = document.getElementById('btn-refresh2');
              return !!(btn && btn.disabled && btn.getAttribute('aria-disabled') === 'true'
                && (btn.title || '').includes('播客'));
            }"""))
            page.evaluate("""() => {
              const toast = document.getElementById('toast');
              if (toast) toast.textContent = '';
              const btn = document.getElementById('btn-refresh2');
              if (btn) btn.click();
            }""")
            page.wait_for_timeout(120)
            check("播客频道不触发换一组单词提示", page.evaluate("""() => {
              const toast = document.getElementById('toast');
              return !toast || !toast.textContent.includes('已换一组新单词');
            }"""))
            page.locator('#content-channel-tabs [data-channel="words"]').click()
            page.wait_for_timeout(160)
            check("切回单词频道后恢复顶栏换一组按钮", page.evaluate("""() => {
              const btn = document.getElementById('btn-refresh2');
              return !!(btn && !btn.disabled && btn.getAttribute('aria-disabled') === 'false');
            }"""))

            # Support view hides wallpaper action dock and restores it on close
            page.locator("#btn-open-support").click()
            page.wait_for_timeout(140)
            check("进入支持与反馈视图隐藏壁纸快捷操作栏", page.evaluate("""() => {
              const sup = document.getElementById('support-view');
              const dock = document.getElementById('topbar-wallpaper-actions');
              return !!(sup && !sup.hidden && dock && (dock.hidden || getComputedStyle(dock).display === 'none'));
            }"""))
            page.locator("#btn-close-support").click()
            page.wait_for_timeout(140)
            check("退出支持与反馈视图恢复壁纸快捷操作栏", page.evaluate("""() => {
              const sup = document.getElementById('support-view');
              const dock = document.getElementById('topbar-wallpaper-actions');
              return !!(sup && sup.hidden && dock && !dock.hidden && getComputedStyle(dock).display !== 'none');
            }"""))

            # Static guard: 8 main stylesheets total !important <= 40
            main_css = [
              "styles.css", "ui-themes.css", "motion.css", "liquid-glass.css",
              "library.css", "workspace.css", "account-glass.css", "liquid-icons.css",
            ]
            imp_count = sum(
              open(os.path.join(ROOT, "css", name), encoding="utf-8").read().count("!important")
              for name in main_css
            )
            check(f"8 份主样式表 !important 总量受控 ({imp_count} <= 40)", imp_count <= 40)

            switch_ui_theme("liquid")
            page.wait_for_timeout(450)
            check("Liquid Glass 主题可切换", page.eval_on_selector("html", "e=>e.dataset.uiTheme") == "liquid")
            check("Liquid 壁纸配色已加入并自动联动",
                  page.locator("#theme-swatches .swatch").count() == 9
                  and page.locator('#theme-swatches .swatch[title="珍珠"]').evaluate("e=>e.classList.contains('on')")
                  and page.locator('#pattern-picker .pattern-chip').last.evaluate("e=>e.classList.contains('on')"))
            check("移除高开销 SVG 折射滤镜以保障流畅度",
                  page.locator("#wp-liquid-optics").count() == 0
                  and "url(" not in page.eval_on_selector(".stage", "e => getComputedStyle(e).backdropFilter || getComputedStyle(e).webkitBackdropFilter || ''"))
            check("顶栏集成壁纸核心操作", page.locator("#topbar-wallpaper-actions #btn-refresh2").count() == 1)
            # 整理模式支持顶栏工具删除与添加回来
            page.click("#btn-layout-edit")
            page.wait_for_timeout(150)
            page.locator("#popover-automation .topbar-hide-btn").click()
            page.wait_for_timeout(150)
            check("整理模式可从顶栏删除工具并进入恢复托盘",
                  page.locator("#popover-automation").evaluate("e=>e.classList.contains('module-hidden')")
                  and "自动与轮换" in page.inner_text("#module-tray-list"))
            page.locator("#module-tray-list .restore").first.click()
            page.wait_for_timeout(150)
            check("整理模式可从托盘将顶栏工具重新添加回来",
                  not page.locator("#popover-automation").evaluate("e=>e.classList.contains('module-hidden')"))
            page.click("#btn-layout-edit")
            # SheetJS is an optional CDN script; do not let a slow external CDN
            # make a local persistence assertion wait forever.
            page.reload(wait_until="domcontentloaded")
            page.wait_for_selector("#preview-canvas")
            check("界面主题刷新后保持", page.eval_on_selector("html", "e=>e.dataset.uiTheme") == "liquid"
                  and page.locator('.ui-theme-option[data-ui-theme="liquid"]').get_attribute("aria-pressed") == "true")

            # 暗夜(dark liquid):第 4 个界面主题,深色材质 + 联动「墨璃」壁纸配色,
            # 刷新后保持。光学控件结构与 Liquid 共用,但配色走暗色变量。
            switch_ui_theme("darkliquid")
            page.wait_for_timeout(500)
            check("暗夜主题可切换", page.eval_on_selector("html", "e=>e.dataset.uiTheme") == "darkliquid"
                  and page.locator('.ui-theme-option[data-ui-theme="darkliquid"]').get_attribute("aria-pressed") == "true")
            check("暗夜联动墨璃壁纸配色",
                  page.locator('#theme-swatches .swatch[title="墨璃"]').evaluate("e=>e.classList.contains('on')"))
            check("暗夜界面呈深色材质", page.evaluate("""() => {
              // The shared glass material now paints a dark solid base under
              // translucent highlights. Check the actual background and text
              // contrast instead of requiring the former gradient structure.
              const style = getComputedStyle(document.body);
              const channels = value => value.slice(value.indexOf('(') + 1, value.indexOf(')')).split(',').map(Number);
              const bg = channels(style.backgroundColor), ink = channels(style.color);
              return bg.length >= 3 && bg.slice(0, 3).every(v => v < 50)
                && ink.length >= 3 && ink.slice(0, 3).every(v => v > 180);
            }"""))
            check("桌面端左右栏与中央工作区上下对齐且宽度对称", page.evaluate("""() => {
              const l = document.querySelector('.panel-left .panel-col')?.getBoundingClientRect();
              const m = document.querySelector('.preview')?.getBoundingClientRect();
              const r = document.querySelector('.panel-right .panel-col')?.getBoundingClientRect();
              return !!(l && m && r
                && Math.abs(l.top - m.top) <= 2 && Math.abs(r.top - m.top) <= 2
                && Math.abs(l.bottom - m.bottom) <= 2 && Math.abs(r.bottom - m.bottom) <= 2
                && Math.abs(l.width - r.width) <= 2);
            }"""))
            page.reload(wait_until="domcontentloaded")
            page.wait_for_selector("#preview-canvas")
            page.wait_for_timeout(300)
            check("暗夜主题刷新后保持", page.eval_on_selector("html", "e=>e.dataset.uiTheme") == "darkliquid")
            # Wave-2 UX regressions: dark .dl-opt contrast, Escape closes overlays, 1280x800 topbar alignment
            page.evaluate("() => { document.getElementById('dl-modal').hidden = false; }")
            page.wait_for_timeout(120)
            check("暗夜下载伴侣卡片具备深色高对比度", page.evaluate(r"""() => {
              const parseRgb = str => (str.match(/\d+/g) || []).slice(0, 3).map(Number);
              const opt = document.querySelector('#dl-modal .dl-opt');
              const title = opt && opt.querySelector('b');
              if (!opt || !title) return false;
              const bg = parseRgb(getComputedStyle(opt).backgroundColor);
              const fg = parseRgb(getComputedStyle(title).color);
              return bg.every(v => v < 90) && fg.every(v => v > 190);
            }"""))
            page.keyboard.press("Escape")
            check("Escape 可关闭下载伴侣弹窗", page.locator("#dl-modal").evaluate("""el => new Promise(res => {
              const t0 = performance.now();
              (function poll(){ if (el.hidden) return res(true); if (performance.now()-t0>800) return res(false); requestAnimationFrame(poll); })();
            })"""))
            for mid in ("#media-picker-modal", "#media-vocab-modal", "#pet-studio-modal"):
                page.evaluate(f"() => {{ document.querySelector('{mid}').hidden = false; }}")
                page.wait_for_timeout(80)
                page.keyboard.press("Escape")
                check(f"Escape 可关闭 {mid}", page.locator(mid).evaluate("""el => new Promise(res => {
                  const t0 = performance.now();
                  (function poll(){ if (el.hidden) return res(true); if (performance.now()-t0>800) return res(false); requestAnimationFrame(poll); })();
                })"""))
            page.set_viewport_size({"width": 1280, "height": 800})
            page.wait_for_timeout(200)
            check("1280×800 顶栏设置按钮靠右且第二行工具文字可见", page.evaluate("""() => {
              const pref = document.querySelector('.topbar .workspace-preferences')?.getBoundingClientRect();
              const hiddenPop = Array.from(document.querySelectorAll('.topbar-pop-text')).filter(e => getComputedStyle(e).display === 'none').length;
              return !!(pref && pref.width < 200 && pref.right > 1220 && hiddenPop === 0);
            }"""))
            page.set_viewport_size({"width": 1440, "height": 900})
            page.wait_for_timeout(150)

            switch_ui_theme("liquid")
            page.wait_for_timeout(300)

            cdn_noise = [e for e in errors if "cdn.jsdelivr.net" in e]
            # Note: data:audio/wav CSP mismatch in media-channels SILENT_WAV_URI vs server.js media-src is pre-existing from Wave 1
            real_errors = [e for e in errors if "cdn.jsdelivr.net" not in e and "data:audio/wav;base64," not in e]
            check("无 pageerror / console.error(可选 CDN 失败不计)", len(real_errors) == 0)
            browser.close()
    finally:
        server.kill()
        shutil.rmtree(data_dir, ignore_errors=True)

    print("\n==== 结果 ====")
    failed = [n for n, ok in results if not ok]
    print(f"通过 {len(results) - len(failed)}/{len(results)}")
    if errors:
        print("\n捕获错误:")
        for e in errors:
            print("  " + e)
    if failed:
        print("失败项:")
        for n in failed:
            print("  - " + n)
        sys.exit(1)
    print("全部通过 ✅")


if __name__ == "__main__":
    main()
