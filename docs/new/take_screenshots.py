"""工智策 全页面自动截图脚本
连接 Electron CDP -> 逐页截图"""
import sys, os, time
from playwright.sync_api import sync_playwright

SCREENSHOT_DIR = r"E:\GitHub\program\Claudeprogram\new\页面布局审计\screenshots"
CDP_URL = "http://127.0.0.1:9222"

def main():
    os.makedirs(SCREENSHOT_DIR, exist_ok=True)

    with sync_playwright() as p:
        browser = p.chromium.connect_over_cdp(CDP_URL)
        if not browser.contexts:
            print("ERROR: No browser contexts found")
            return
        context = browser.contexts[0]
        pages = context.pages
        if not pages:
            print("ERROR: No pages found")
            return

        page = pages[0]
        print(f"Connected to: {page.url}")
        page.set_viewport_size({"width": 1280, "height": 800})
        page.wait_for_timeout(1000)

        # ── Step 1: 尝试跳过认证 ──
        try:
            # 尝试直接调用 submitAuth 逻辑
            page.evaluate("""() => {
                var so = document.getElementById('startupOverlay');
                var ao = document.getElementById('authOverlay');
                if (ao) ao.style.display = 'none';
                if (so) {
                    so.style.transition = 'none';
                    so.style.display = 'flex';
                    so.style.opacity = '1';
                    so.classList.add('startup-visible');
                }
            }""")
            page.wait_for_timeout(1500)
            # 尝试运行启动动画
            page.evaluate("""() => {
                if (typeof runStartupAnimation === 'function') {
                    runStartupAnimation().catch(function(){});
                }
            }""")
            page.wait_for_timeout(3000)
            # 强行关闭所有遮罩
            page.evaluate("""() => {
                var so = document.getElementById('startupOverlay');
                var ao = document.getElementById('authOverlay');
                if (ao) ao.style.display = 'none';
                if (so) { so.style.display = 'none'; so.classList.remove('startup-visible', 'startup-fadeout'); }
                if (typeof loadOperatorName === 'function') { try { loadOperatorName(); } catch(e){} }
            }""")
            page.wait_for_timeout(1000)
        except Exception as e:
            print(f"Auth bypass attempt: {e}")

        page.screenshot(path=os.path.join(SCREENSHOT_DIR, "00-启动完成.png"), full_page=False)
        print("OK: 00-启动完成")

        # ── 页面列表（nav-item → page ID 映射）──
        nav_to_page = {
            "分析任务中心": "page-task-center",
            "决策分析中心": "page-decision-center",
            "反馈结果中心": "page-feedback-center",
            "工艺建模中心": "page-process-modeling",
            "工艺图谱":     "page-process-graph",
            "规则与约束中心": "page-rules-center",
            "专家经验中心": "page-experience-center",
            "案例复盘中心": "page-case-review",
            "提示词中心":   "page-prompt-center",
            "保密与审计中心": "page-audit-center",
            "模型接口配置": "page-model-config",
            "ML服务监控":   "page-ml-monitor",
            "数据备份中心": "page-backup",
            "系统设置":     "page-settings",
            "许可证管理":   "page-license-center",
        }

        count = 0
        for label, page_id in nav_to_page.items():
            try:
                # 点击导航
                item = page.locator(f".nav-item").filter(has_text=label).first
                if not item.is_visible():
                    item = page.locator(f".nav-item:has-text('{label}')").first
                item.click()
                page.wait_for_timeout(800)
                page.screenshot(path=os.path.join(SCREENSHOT_DIR, f"{count+1:02d}-{label.replace(' ','')}.png"), full_page=False)
                count += 1
                print(f"OK: {count:02d}-{label}")
            except Exception as e:
                print(f"SKIP: {label} - {str(e)[:80]}")

        print(f"\nDone! {count} pages captured.")

        # ── 弹窗截图 ──
        # 先回到分析任务中心
        try:
            page.locator(".nav-item:has-text('分析任务中心')").first.click()
            page.wait_for_timeout(1000)
        except:
            pass

        modals_to_capture = [
            ("创建任务", "showCreateTaskModal"),
        ]

        for label, func in modals_to_capture:
            try:
                page.evaluate(f"() => {{ if (typeof {func} === 'function') {func}(); }}")
                page.wait_for_timeout(800)
                page.screenshot(path=os.path.join(SCREENSHOT_DIR, f"modal-{label}.png"), full_page=False)
                print(f"OK: modal-{label}")
                # 关闭弹窗
                page.evaluate("""() => {
                    var mo = document.querySelector('.modal-overlay');
                    if (mo) mo.remove();
                }""")
                page.wait_for_timeout(500)
            except Exception as e:
                print(f"SKIP modal: {label} - {str(e)[:80]}")

        browser.close()
        print("All done!")


if __name__ == "__main__":
    main()