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

(async () => {
    console.log('=== STARTING CHLADNI PHASE 11 WEB MIDI OUTPUT VERIFICATION ===');
    const server = createStaticServer(DIST_DIR);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const baseUrl = `http://127.0.0.1:${port}/`;
    console.log(`Static server listening on ${baseUrl}`);

    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chladni_phase11_'));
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
        ],
    });

    try {
        // Part A: Grant 'midi' permission cleanly via browser context and probe real OS Web MIDI ports
        const probeCtx = browser.defaultBrowserContext();
        await probeCtx.overridePermissions(baseUrl, ['midi']);
        const probePage = await browser.newPage();
        await probePage.goto(baseUrl, { waitUntil: 'networkidle0', timeout: 25000 });
        const realMidiProbe = await probePage.evaluate(async () => {
            if (typeof navigator.requestMIDIAccess !== 'function') {
                return { supported: false, outputs: [] };
            }
            try {
                const access = await navigator.requestMIDIAccess({ sysex: false });
                const outputs = [];
                access.outputs.forEach((p) => outputs.push({ id: p.id, name: p.name }));
                return { supported: true, outputs };
            } catch (e) {
                return { supported: true, error: e.message, outputs: [] };
            }
        });
        console.log('1. Real Browser Web MIDI Probe:', JSON.stringify(realMidiProbe));
        await probePage.close();

        // Part B: Full UI + Audio + Shader + Mocked MIDIAccess End-to-End Verification
        const page = await browser.newPage();
        await page.setViewport({ width: 1024, height: 768 });

        // Install a deterministic mocked requestMIDIAccess to log every byte sent by Chladni UI
        await page.evaluateOnNewDocument(() => {
            window.__midiLog = [];
            const mockPort = {
                id: 'virtual-loopmidi-1',
                name: 'Mock loopMIDI Synth',
                manufacturer: 'Chladni Test',
                send(bytes) {
                    window.__midiLog.push({ t: performance.now(), bytes: Array.from(bytes) });
                },
            };
            const outputs = new Map([['virtual-loopmidi-1', mockPort]]);
            navigator.requestMIDIAccess = async (opts) => {
                if (opts && opts.sysex) throw new Error('Sysex must never be requested');
                return {
                    outputs,
                    inputs: new Map(),
                    sysexEnabled: false,
                    onstatechange: null,
                };
            };
        });

        page.on('console', (msg) => {
            const text = msg.text();
            if (msg.type() === 'error') {
                if (!text.includes('CAMERA ACCESS') && !text.includes('NotAllowedError') && !text.includes('NotFoundError') && !text.includes('Failed to init')) {
                    consoleErrors.push(text);
                }
            }
        });
        page.on('pageerror', (err) => {
            consoleErrors.push(`PAGEERROR: ${err.message}`);
        });

        await page.goto(baseUrl, { waitUntil: 'networkidle0', timeout: 25000 });

        // Measure FPS with MIDI disabled (Solo baseline)
        const powerBtn = await page.waitForSelector('.power-button', { timeout: 10000 });
        await powerBtn.evaluate((el) => el.click());
        await page.waitForSelector('.help-panel .power-button, .fallback-warning', { timeout: 45000 });
        const ackBtn = await page.$('.help-panel .power-button');
        if (ackBtn) await ackBtn.evaluate((el) => el.click());

        const fpsSolo = await page.evaluate(async () => {
            return new Promise((resolve) => {
                const times = [];
                function step(t) {
                    times.push(t);
                    if (times.length >= 30) {
                        resolve(Math.round((times.length / (times[times.length - 1] - times[0])) * 1000));
                    } else {
                        requestAnimationFrame(step);
                    }
                }
                requestAnimationFrame(step);
            });
        });
        console.log(`2. Frame rate (MIDI OFF, SwiftShader): ${fpsSolo} FPS`);

        // Open MIDI panel from brass rack
        console.log('3. Opening MIDI Panel and enabling Web MIDI output...');
        const midiRackBtn = await page.waitForSelector('button[aria-label="Open Web MIDI Output"]', { timeout: 5000 });
        await midiRackBtn.evaluate((el) => el.click());

        const enableMidiBtn = await page.evaluateHandle(() => {
            return Array.from(document.querySelectorAll('.midi-drawer .brass-btn')).find((b) =>
                b.textContent.includes('ENABLE WEB MIDI')
            );
        });
        await enableMidiBtn.evaluate((el) => el.click());

        await page.waitForSelector('.midi-hud', { timeout: 5000 });
        const hudPort = await page.$eval('.midi-hud .hud-port', (el) => el.textContent.trim());
        console.log(`   Active MIDI HUD Port: "${hudPort}"`);
        if (hudPort !== 'Mock loopMIDI Synth') {
            throw new Error(`Expected Mock loopMIDI Synth, got "${hudPort}"`);
        }

        // Change Channel to 3 and enable Mute Internal Audio toggle
        await page.select('select[aria-label="MIDI Channel"]', '3');
        const muteCheckbox = await page.$('.mute-row input[type="checkbox"]');
        await muteCheckbox.evaluate((el) => {
            el.checked = true;
            el.dispatchEvent(new Event('change', { bubbles: true }));
        });

        // Close drawer & switch to Modal plate (Struck Glass)
        const closeBtn = await page.$('.midi-drawer .close-btn');
        await closeBtn.evaluate((el) => el.click());

        const tabs = await page.$$('.plate-tab');
        await tabs[6].evaluate((el) => el.click()); // Struck Glass
        await new Promise((r) => setTimeout(r, 200));

        // Click on the Chladni plate canvas -> triggers Modal Strike MIDI CC10 + Note-On + Note-Off on Channel 3!
        console.log('4. Triggering Modal Plate strike & verifying MIDI Note-On, CC 10, and Note-Off...');
        const box = await page.$eval('.chladni-canvas', (el) => {
            const r = el.getBoundingClientRect();
            return { x: r.left, y: r.top, w: r.width, h: r.height };
        });
        await page.mouse.click(box.x + box.w * 0.65, box.y + box.h * 0.4);
        await new Promise((r) => setTimeout(r, 350));

        const sentAfterStrike = await page.evaluate(() => window.__midiLog);
        console.log('   MIDI bytes transmitted after Modal strike:', JSON.stringify(sentAfterStrike.map((m) => m.bytes)));

        const hasCc10Ch3 = sentAfterStrike.some((m) => m.bytes[0] === (0xb0 | 2) && m.bytes[1] === 10);
        const hasNoteOnCh3 = sentAfterStrike.some((m) => m.bytes[0] === (0x90 | 2) && m.bytes[2] > 0);
        const hasNoteOffCh3 = sentAfterStrike.some((m) => m.bytes[0] === (0x80 | 2) && m.bytes[2] === 0);
        if (!hasCc10Ch3 || !hasNoteOnCh3 || !hasNoteOffCh3) {
            throw new Error('Missing expected Channel 3 Modal MIDI CC 10, Note-On, or auto Note-Off');
        }

        // Test PANIC button on HUD
        console.log('5. Testing PANIC button (CC 123 + CC 120)...');
        const panicBtn = await page.$('.midi-hud button[aria-label="MIDI Panic All Notes Off"]');
        await panicBtn.evaluate((el) => el.click());
        await new Promise((r) => setTimeout(r, 150));

        const sentAfterPanic = await page.evaluate(() => window.__midiLog);
        const hasAllNotesOff = sentAfterPanic.some((m) => m.bytes[0] === (0xb0 | 2) && m.bytes[1] === 123 && m.bytes[2] === 0);
        const hasAllSoundOff = sentAfterPanic.some((m) => m.bytes[0] === (0xb0 | 2) && m.bytes[1] === 120 && m.bytes[2] === 0);
        if (!hasAllNotesOff || !hasAllSoundOff) {
            throw new Error('PANIC failed to emit CC 123 and CC 120');
        }

        // Measure FPS with MIDI ON
        const fpsMidi = await page.evaluate(async () => {
            return new Promise((resolve) => {
                const times = [];
                function step(t) {
                    times.push(t);
                    if (times.length >= 30) {
                        resolve(Math.round((times.length / (times[times.length - 1] - times[0])) * 1000));
                    } else {
                        requestAnimationFrame(step);
                    }
                }
                requestAnimationFrame(step);
            });
        });
        console.log(`6. Frame rate (MIDI ON, SwiftShader): ${fpsMidi} FPS`);

        // Verify persisted settings in localStorage across reload
        await page.reload({ waitUntil: 'networkidle0', timeout: 25000 });
        const storedMidi = await page.evaluate(() => JSON.parse(localStorage.getItem('chladni_midi_settings_v1') || '{}'));
        console.log('7. Persisted localStorage MIDI settings:', JSON.stringify(storedMidi));
        if (storedMidi.channel !== 3 || storedMidi.enabled !== false) {
            throw new Error('Expected persisted channel=3 and auto-enable disabled on load');
        }

        console.log(`Total console errors: ${consoleErrors.length}`);
        if (consoleErrors.length > 0) {
            consoleErrors.forEach((e) => console.error('  -', e));
            throw new Error(`Encountered ${consoleErrors.length} console errors!`);
        }

        console.log('=== ALL PHASE 11 WEB MIDI VERIFICATIONS PASSED CLEANLY! ===');
    } finally {
        await browser.close();
        server.close();
        try {
            fs.rmSync(userDataDir, { recursive: true, force: true });
        } catch {}
    }
})();
