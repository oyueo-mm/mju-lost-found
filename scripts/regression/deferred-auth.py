"""Chromium desktop + mobile. Only synthetic Preview fixtures.
OAuth return is simulated with a locally signed fixture session; real Google
consent is deliberately not automated or reported as verified.
"""
import json
import os
import re
import sys
from playwright.sync_api import sync_playwright, expect

base = os.environ["DEFERRED_BASE"]
sessions = json.loads(os.environ["DEFERRED_SESSIONS"])
marker = os.environ["DEFERRED_MARKER"]
funnel_fixture = json.loads(os.environ.get("DEFERRED_FUNNEL", "null"))
checks = []


def login(context, index=0):
    context.add_cookies([{"name": "authjs.session-token", "value": sessions[index], "url": base, "httpOnly": True, "sameSite": "Lax"}])


def ready(page):
    expect(page.locator('input[name="title"]')).to_be_enabled(timeout=30000)
    if os.environ.get("DEFERRED_CHECK_NO_POLICY_BANNER") == "1":
        expect(page.locator('[data-privacy-notice-bar]')).to_have_count(0)
        gap = page.evaluate("""() => {
            window.scrollTo({ top: 0, behavior: 'instant' });
            return document.querySelector('main').getBoundingClientRect().top - document.querySelector('header').getBoundingClientRect().bottom;
        }""")
        assert abs(gap) < 1, f"extra space between header and main: {gap}px"


try:
    with sync_playwright() as playwright:
        for mobile in ([False] if funnel_fixture else [False, True]):
            engine = playwright.chromium
            profile = "chromium-mobile" if mobile else "chromium-desktop"
            browser = engine.launch()
            context = browser.new_context(viewport={"width": 390 if mobile else 1280, "height": 844 if mobile else 900}, locale="ko-KR", is_mobile=mobile, has_touch=mobile)
            # Do not contaminate visitor statistics with synthetic E2E traffic.
            if funnel_fixture:
                # Seed a known synthetic attempt so the runner can inspect and remove only its counters.
                context.add_init_script(f"""if (location.origin === {json.dumps(base)} && !sessionStorage.getItem('fixture-seeded')) {{
                    sessionStorage.setItem('fixture-seeded', '1');
                    sessionStorage.setItem('mju-find:post-funnel:v1:lost', {json.dumps(json.dumps(funnel_fixture))});
                }}""")
            else:
                context.add_init_script("localStorage.setItem('mju-find:stats-opt-out','1')")
            page = context.new_page()
            def record_fixture(response):
                if response.request.method != "POST" or response.status not in (200, 201):
                    return
                if response.url == base + "/api/posts":
                    data = response.json().get("data", {})
                    print(json.dumps({"fixturePostId": data.get("id"), "marker": marker}), flush=True)
                elif response.url == base + "/api/upload":
                    # Log only our fixture path, never the signed upload token.
                    print(json.dumps({"fixtureUploadPath": response.json().get("data", {}).get("path")}), flush=True)
            page.on("response", record_fixture)
            for board in ["lost", "found"]:
                context.clear_cookies()
                page.goto(f"{base}/{board}/new")
                ready(page)
                title = f"{marker}-{profile}-{board}"
                page.locator('[name="title"]').fill(title)
                page.locator('textarea[name="description"]').fill("Synthetic private draft description")
                page.get_by_role("button", name="알고 있어요", exact=True).nth(0).click()
                page.locator('[name="location"]').fill("Synthetic test location")
                page.get_by_role("button", name="알고 있어요", exact=True).nth(1).click()
                page.locator('[name="date"]').fill("2026-11-20")
                page.locator('input[type="file"][multiple]').set_input_files("docs/ai-eval-seed/query-images/R12.jpg")
                expect(page.locator('img[src^="blob:"]')).to_have_count(1)
                page.wait_for_timeout(500)
                page.reload()
                ready(page)
                expect(page.locator('[name="title"]')).to_have_value(title)
                expect(page.locator('[name="date"]')).to_have_value("2026-11-20")
                expect(page.locator('img[src^="blob:"]')).to_have_count(1)
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), "mobile overflow"
                assert page.evaluate("!JSON.stringify(sessionStorage).includes('Synthetic private draft description')"), "draft fields stored in plaintext"
                if mobile:
                    page.screenshot(path=".vercel/deferred-mobile.png", full_page=True)
                else:
                    page.screenshot(path=".vercel/deferred-desktop.png", full_page=True)
                # No auth: both post mutation and upload intent must stay denied.
                denied = page.evaluate("""async () => {
                  const options={method:'POST',headers:{'Content-Type':'application/json'},body:'{}'};
                  return [ (await fetch('/api/posts',options)).status, (await fetch('/api/upload',options)).status ];
                }""")
                assert denied == [401, 401], denied
                page.get_by_role("button", name="등록하기", exact=True).click()
                page.wait_for_url("**/login?**", timeout=30000)
                # Check the real signIn server action produces Google's URL;
                # intercept before contacting or authenticating a Google account.
                page.route("https://accounts.google.com/**", lambda route: route.fulfill(status=200, content_type="text/html", body="Synthetic OAuth cancellation"))
                page.get_by_role("button", name="Google 계정으로 로그인", exact=True).click()
                page.wait_for_url("https://accounts.google.com/**", timeout=30000)
                page.unroute("https://accounts.google.com/**")
                # Cancellation/failure recovery, including a lost callback query.
                page.goto(f"{base}/login?error=AccessDenied")
                page.get_by_role("link", name="작성 중인 게시글로 돌아가기").click()
                ready(page)
                expect(page.locator('[name="title"]')).to_have_value(title)
                expect(page.locator('img[src^="blob:"]')).to_have_count(1)
                page.get_by_role("button", name="등록하기", exact=True).click()
                page.wait_for_url("**/login?**", timeout=30000)
                # Authenticate after the explicit login attempt; no automatic POST.
                creates = []
                def on_request(req):
                    if req.method == "POST" and req.url.endswith("/api/posts"):
                        creates.append(req.url)
                page.on("request", on_request)
                login(context)
                page.goto(f"{base}/{board}/new")
                ready(page)
                expect(page.locator('[name="title"]')).to_have_value(title)
                expect(page.locator('textarea[name="description"]')).to_have_value("Synthetic private draft description")
                expect(page.locator('[name="location"]')).to_have_value("Synthetic test location")
                expect(page.locator('img[src^="blob:"]')).to_have_count(1)
                assert not creates, "auto-published on login"
                # Two synchronous submit events bypass the disabled-button timing.
                page.locator('form').filter(has=page.locator('[name="title"]')).evaluate("form => { form.requestSubmit(); form.requestSubmit(); }")
                page.wait_for_url(re.compile(r".*/post/\d+\?type=" + board), timeout=90000)
                assert len(creates) == 1, creates
                assert page.evaluate(f"sessionStorage.getItem('mju-find:deferred:v1:{board}')") is None
                checks.append(f"{profile}/{board}: anonymous refresh/photo/cancel/restore/manual-submit/double-submit/upload")
                page.remove_listener("request", on_request)
                if funnel_fixture:
                    break
                # Signed-in creation keeps the ordinary submit experience.
                page.goto(f"{base}/{board}/new")
                ready(page)
                page.locator('[name="title"]').fill(title + "-member")
                page.locator('textarea[name="description"]').fill("Synthetic member description")
                page.get_by_role("button", name="등록하기", exact=True).click()
                page.wait_for_url(re.compile(r".*/post/\d+\?type=" + board), timeout=90000)
                checks.append(f"{profile}/{board}: existing member submission")
            if funnel_fixture:
                context.close()
                browser.close()
                continue
            # A committed post whose image upload fails must survive refresh
            # as a photo-only retry, with no second create request.
            page.goto(f"{base}/lost/new")
            ready(page)
            page.locator('[name="title"]').fill(f"{marker}-{profile}-retry")
            page.locator('textarea[name="description"]').fill("Synthetic upload retry")
            page.locator('input[type="file"][multiple]').set_input_files("docs/ai-eval-seed/query-images/R12.jpg")
            page.route("**/api/upload", lambda route: route.fulfill(status=500, content_type="application/json", body='{"error":"Synthetic upload failure"}'))
            page.get_by_role("button", name="등록하기", exact=True).click()
            expect(page.get_by_role("button", name="사진 다시 시도", exact=True).first).to_be_visible(timeout=60000)
            page.reload()
            expect(page.get_by_role("button", name="사진 다시 시도", exact=True).first).to_be_enabled(timeout=30000)
            expect(page.locator('img[src^="blob:"]')).to_have_count(1)
            page.unroute("**/api/upload")
            page.get_by_role("button", name="사진 다시 시도", exact=True).first.click()
            page.wait_for_url(re.compile(r".*/post/\d+\?type=lost"), timeout=90000)
            checks.append(f"{profile}: upload failure refresh resumes photo-only retry")
            # Account-bound content must not restore into another account.
            page.goto(f"{base}/lost/new")
            ready(page)
            page.locator('[name="title"]').fill(marker + "-account-private")
            page.wait_for_timeout(500)
            login(context, 1)
            page.reload()
            ready(page)
            expect(page.locator('[name="title"]')).to_have_value("")
            checks.append(f"{profile}: cross-account draft isolation")
            context.close()
            blocked = browser.new_context(locale="ko-KR")
            blocked.add_init_script("localStorage.setItem('mju-find:stats-opt-out','1'); indexedDB.open=()=>{throw new Error('fixture storage denied')}")
            denied_page = blocked.new_page()
            denied_page.goto(f"{base}/lost/new")
            ready(denied_page)
            denied_page.locator('[name="title"]').fill(marker + "-storage-denied")
            denied_page.locator('textarea[name="description"]').fill("Unsaved memory remains intact")
            denied_page.get_by_role("button", name="등록하기", exact=True).click()
            expect(denied_page.get_by_text("이 브라우저에 작성 내용을 보관할 수 없어요.", exact=False).first).to_be_visible()
            assert denied_page.url.endswith("/lost/new"), "navigated despite failed draft save"
            expect(denied_page.locator('[name="title"]')).to_have_value(marker + "-storage-denied")
            checks.append(f"{profile}: storage failure preserves form and prevents destructive navigation")
            blocked.close()
            browser.close()
    print(json.dumps({"passed": True, "checks": checks, "realGoogleOAuth": "not exercised"}, ensure_ascii=False))
except Exception as error:
    print(json.dumps({"passed": False, "checks": checks, "error": str(error)[:1400]}, ensure_ascii=False))
    sys.exit(1)
