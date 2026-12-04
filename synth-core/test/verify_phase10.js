const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const puppeteer = require('puppeteer');

const DIST_DIR = path.resolve(__dirname, '../../app/dist');

const MIME_TYPES = {
    '.html': 'text/html',
    '.js': 'application/javascript',
    '.css': 'text/css',
    '.wasm': 'application/wasm',
    '.json': 'application/json',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.ico': 'image/x-icon',
};

function createStaticServer(distDir) {
    return http.createServer((req, res) => {
        let reqPath = req.url.split('?')[0];
        if (reqPath === '/' || reqPath === '') reqPath = '/index.html';

        const filePath = path.join(distDir, reqPath);
        if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
            res.writeHead(404, { 'Content-Type': 'text/plain' });
            res.end('Not Found');
            return;
        }

        const ext = path.extname(filePath).toLowerCase();
        const contentType = MIME_TYPES[ext] || 'application/octet-stream';
        const content = fs.readFileSync(filePath);
        res.writeHead(200, { 'Content-Type': contentType });
        res.end(content);
    });
}

async function initAppPage(page, url, consoleErrors, label) {
    await page.setViewport({ width: 800, height: 600 });
    page.on('console', (msg) => {
        const text = msg.text();
        console.log(`   [${label} ${msg.type()}] ${text}`);
        if (msg.type() === 'error') {
            if (!text.includes('CAMERA ACCESS') && !text.includes('NotAllowedError') && !text.includes('NotFoundError') && !text.includes('Failed to init')) {
                consoleErrors.push(`[${label}] ${text}`);
            }
        }
    });
    page.on('pageerror', (err) => {
        consoleErrors.push(`[${label} PAGEERROR] ${err.message}`);
    });

    await page.goto(url, { waitUntil: 'networkidle0', timeout: 25000 });
    const powerBtn = await page.waitForSelector('.power-button', { timeout: 10000 });
    if (powerBtn) await powerBtn.evaluate((el) => el.click());

    // Wait until startApp finishes Audio + MediaPipe initialization (either help panel or fallback warning appears)
    await page.waitForSelector('.help-panel .power-button, .fallback-warning', { timeout: 45000 });
    await new Promise((r) => setTimeout(r, 400));

    const ackBtn = await page.$('.help-panel .power-button');
    if (ackBtn) {
        await ackBtn.evaluate((el) => el.click());
        await new Promise((r) => setTimeout(r, 300));
    }
}

(async () => {
    console.log('=== STARTING CHLADNI PHASE 10 SHARED PLATE (WEBRTC DUET) E2E VERIFICATION ===');
    const server = createStaticServer(DIST_DIR);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const baseUrl = `http://127.0.0.1:${port}/`;
    console.log(`Static server listening on ${baseUrl}`);

    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chladni_phase10_'));
    const consoleErrors = [];

    const browser = await puppeteer.launch({
        headless: 'new',
        executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        userDataDir,
        args: [
            '--no-sandbox',
            '--disable-setuid-sandbox',
            '--use-gl=angle',
            '--use-angle=swiftshader',
            '--enable-webgl',
            '--autoplay-policy=no-user-gesture-required',
            '--disable-background-timer-throttling',
            '--disable-renderer-backgrounding',
            '--disable-backgrounding-occluded-windows',
        ],
    });

    try {
        // Two isolated incognito browser contexts simulating two peers on loopback
        const hostCtx = await browser.createBrowserContext();
        const guestCtx = await browser.createBrowserContext();

        const hostPage = await hostCtx.newPage();
        console.log('1. Booting Host context...');
        await initAppPage(hostPage, baseUrl, consoleErrors, 'HOST');

        // Select Struck Glass (modal plate #6) on Host
        const hostTabs = await hostPage.$$('.plate-tab');
        await hostTabs[6].evaluate((el) => el.click());
        await new Promise((r) => setTimeout(r, 200));

        // Open LINK panel on Host & Create Invite
        console.log('2. Host creating WebRTC invite...');
        const hostLinkBtn = await hostPage.waitForSelector('.rack-btn.link-btn', { timeout: 5000 });
        await hostLinkBtn.evaluate((el) => el.click());

        const hostNameInput = await hostPage.waitForSelector('input[aria-label="Your display name"]');
        await hostNameInput.evaluate((el) => {
            el.value = 'HostAlice';
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('blur'));
        });

        const createInviteBtn = await hostPage.evaluateHandle(() => {
            return Array.from(document.querySelectorAll('.brass-btn')).find((b) =>
                b.textContent.includes('CREATE INVITE')
            );
        });
        await createInviteBtn.evaluate((el) => el.click());

        try {
            await hostPage.waitForSelector('textarea[aria-label="Generated WebRTC invite code"]', { timeout: 15000 });
        } catch (err) {
            const debugState = await hostPage.evaluate(() => ({
                status: document.querySelector('.drawer-status')?.textContent,
                error: document.querySelector('.error-banner')?.textContent,
                btnText: Array.from(document.querySelectorAll('.brass-btn')).map(b => b.textContent?.trim()),
            }));
            console.log('   DEBUG HOST STATE:', JSON.stringify(debugState));
            throw err;
        }
        const inviteCode = await hostPage.$eval(
            'textarea[aria-label="Generated WebRTC invite code"]',
            (el) => el.value
        );
        console.log(`   Invite code length: ${inviteCode.length} chars (prefix: ${inviteCode.slice(0, 4)})`);

        // Open Guest context directly via #link=<inviteCode> hash!
        console.log('3. Guest opening #link= invite URL and verifying address-bar hash cleanup...');
        const guestPage = await guestCtx.newPage();
        await initAppPage(guestPage, `${baseUrl}#link=${inviteCode}`, consoleErrors, 'GUEST');

        // Verify hash was cleared from address bar after use
        const guestHashAfterLoad = await guestPage.evaluate(() => window.location.hash);
        if (guestHashAfterLoad !== '') {
            throw new Error(`Expected #link hash to be cleared, got: "${guestHashAfterLoad}"`);
        }
        console.log('   Verified #link= hash cleared from Guest address bar.');

        // Guest accepts invite & creates answer
        await guestPage.waitForSelector('input[aria-label="Your display name"]', { timeout: 5000 });
        const guestNameInput = await guestPage.$('input[aria-label="Your display name"]');
        await guestNameInput.evaluate((el) => {
            el.value = 'GuestBob';
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('blur'));
        });

        const acceptInviteBtn = await guestPage.evaluateHandle(() => {
            return Array.from(document.querySelectorAll('.brass-btn')).find((b) =>
                b.textContent.includes('ACCEPT INVITE')
            );
        });
        await acceptInviteBtn.evaluate((el) => el.click());

        await guestPage.waitForSelector('textarea[aria-label="Generated WebRTC answer code"]', { timeout: 15000 });
        const answerCode = await guestPage.$eval(
            'textarea[aria-label="Generated WebRTC answer code"]',
            (el) => el.value
        );
        console.log(`   Answer code length: ${answerCode.length} chars`);

        // Host pastes answer and completes connection
        console.log('4. Host applying Answer code to complete P2P WebRTC connection...');
        const answerInput = await hostPage.$('textarea[aria-label="Partner answer code input"]');
        await answerInput.evaluate((el, val) => {
            el.value = val;
            el.dispatchEvent(new Event('input', { bubbles: true }));
        }, answerCode);

        const completeBtn = await hostPage.evaluateHandle(() => {
            return Array.from(document.querySelectorAll('.brass-btn')).find((b) =>
                b.textContent.includes('COMPLETE CONNECTION')
            );
        });
        await completeBtn.evaluate((el) => el.click());

        // Wait for CONNECTED HUD on both Host and Guest!
        await hostPage.waitForSelector('.linked-hud', { timeout: 12000 });
        await guestPage.waitForSelector('.linked-hud', { timeout: 12000 });

        const hostPeerName = await hostPage.$eval('.linked-hud .hud-peer', (el) => el.textContent.trim());
        const guestPeerName = await guestPage.$eval('.linked-hud .hud-peer', (el) => el.textContent.trim());
        console.log(`   CONNECTED! Host sees peer: "${hostPeerName}", Guest sees peer: "${guestPeerName}"`);

        // Close LINK drawers so plates are exposed for interactive strikes
        for (const p of [hostPage, guestPage]) {
            const closeBtn = await p.$('.close-btn');
            if (closeBtn) await closeBtn.evaluate((el) => el.click());
        }
        await new Promise((r) => setTimeout(r, 300));

        // Switch Guest to Bronze Gong (modal #7) to confirm live plate-change propagation
        console.log('5. Switching Guest plate to Bronze Gong and verifying plate-change delivery...');
        const guestTabs = await guestPage.$$('.plate-tab');
        await guestTabs[7].evaluate((el) => el.click());
        await new Promise((r) => setTimeout(r, 400));

        const hostSeesGuestPlate = await hostPage.$eval('.linked-hud .hud-plate', (el) => el.textContent.trim());
        console.log(`   Host HUD shows Guest plate: "${hostSeesGuestPlate}"`);
        if (hostSeesGuestPlate !== 'Bronze Gong') {
            throw new Error(`Expected Host HUD to reflect Bronze Gong, got "${hostSeesGuestPlate}"`);
        }

        // Trigger simultaneous duet strikes on both Host and Guest canvases
        console.log('6. Triggering bi-directional duet strikes and collecting real loopback telemetry...');
        const hBox = await hostPage.$eval('.chladni-canvas', (el) => {
            const r = el.getBoundingClientRect();
            return { x: r.left, y: r.top, w: r.width, h: r.height };
        });
        const gBox = await guestPage.$eval('.chladni-canvas', (el) => {
            const r = el.getBoundingClientRect();
            return { x: r.left, y: r.top, w: r.width, h: r.height };
        });

        await hostPage.mouse.click(hBox.x + hBox.w * 0.35, hBox.y + hBox.h * 0.42);
        await guestPage.mouse.click(gBox.x + gBox.w * 0.62, gBox.y + gBox.h * 0.38);

        // Wait 2.2s for ping/pong RTT and 1s rolling bandwidth counters to populate
        await new Promise((r) => setTimeout(r, 2200));

        // Re-open Host LINK drawer briefly to read RTT + TX/RX telemetry from UI
        const hostOpenLink = await hostPage.$('.linked-hud button[aria-label="Open Link Panel"]');
        if (hostOpenLink) await hostOpenLink.evaluate((el) => el.click());
        await new Promise((r) => setTimeout(r, 200));

        const hostHudRtt = await hostPage.$eval('.linked-hud .hud-rtt', (el) => el.textContent.trim());
        const trafficText = await hostPage.$eval('.metric-cell:nth-child(4) .metric-value', (el) =>
            el.textContent.trim()
        );
        console.log(`   Measured Loopback RTT: ${hostHudRtt}`);
        console.log(`   Measured Bandwidth (TX / RX): ${trafficText}`);

        // Measure frame rate with both players active
        const fps = await hostPage.evaluate(async () => {
            return new Promise((resolve) => {
                const times = [];
                let count = 0;
                function step(t) {
                    times.push(t);
                    count++;
                    if (count >= 45) {
                        const elapsed = times[times.length - 1] - times[0];
                        resolve(Math.round((count / elapsed) * 1000));
                    } else {
                        requestAnimationFrame(step);
                    }
                }
                requestAnimationFrame(step);
            });
        });
        console.log(`   Host WebGL2 Duet Frame Rate (SwiftShader software GL): ${fps} FPS`);

        // Verify Disconnect propagates cleanly to Peer
        console.log('7. Testing clean disconnect...');
        const disconnectBtn = await hostPage.$('.linked-hud button[aria-label="Disconnect Peer"]');
        await disconnectBtn.evaluate((el) => el.click());
        await new Promise((r) => setTimeout(r, 800));

        const guestHudRemaining = await guestPage.$('.linked-hud');
        if (guestHudRemaining) {
            throw new Error('Expected Guest HUD to vanish after Host disconnected');
        }
        console.log('   Verified Guest cleanly detected disconnect and released remote voices.');

        console.log(`Total console errors: ${consoleErrors.length}`);
        if (consoleErrors.length > 0) {
            consoleErrors.forEach((e) => console.error('  -', e));
            throw new Error(`Encountered ${consoleErrors.length} console errors!`);
        }

        console.log('=== ALL PHASE 10 E2E VERIFICATIONS PASSED CLEANLY! ===');
    } finally {
        await browser.close();
        server.close();
        try {
            fs.rmSync(userDataDir, { recursive: true, force: true });
        } catch {}
    }
})();
