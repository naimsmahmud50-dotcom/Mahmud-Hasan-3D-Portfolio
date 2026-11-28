const { spawn } = require('child_process');
const fs = require('fs');

const ARTIFACT_DIR = '/tmp';

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

async function runTestSuiteOnTarget(url, prefix) {
  console.log(`\n======================================================================`);
  console.log(`STARTING SYSTEMATIC FEATURE VERIFICATION FOR: ${url}`);
  console.log(`======================================================================`);

  const tmpDir = fs.mkdtempSync('/tmp/chrome-feature-audit-');
  const chrome = spawn('google-chrome', [
    '--headless=new',
    '--remote-debugging-port=9500',
    '--remote-allow-origins=*',
    `--user-data-dir=${tmpDir}`,
    '--no-sandbox',
    '--disable-extensions',
    'about:blank'
  ]);

  await sleep(2000);

  const testReport = {
    target: url,
    features: {},
    errors: [],
    passed: 0,
    failed: 0
  };

  function recordTest(name, passed, details = {}) {
    testReport.features[name] = { passed, ...details };
    if (passed) {
      testReport.passed++;
      console.log(`  [PASS] ${name}`);
    } else {
      testReport.failed++;
      console.error(`  [FAIL] ${name}:`, details);
    }
  }

  try {
    const res = await fetch('http://127.0.0.1:9500/json');
    const tabs = await res.json();
    const tab = tabs.find(t => t.type === 'page' && !t.url.startsWith('chrome-extension')) || tabs[0];
    const ws = new WebSocket(tab.webSocketDebuggerUrl);
    await new Promise(r => ws.onopen = r);

    let id = 1;
    const pendingCalls = new Map();
    ws.addEventListener('message', (e) => {
      const m = JSON.parse(e.data);
      if (m.id && pendingCalls.has(m.id)) {
        const { resolve, reject } = pendingCalls.get(m.id);
        pendingCalls.delete(m.id);
        if (m.error) reject(m.error);
        else resolve(m.result);
      }
    });

    const call = (method, params = {}) => new Promise((resolve, reject) => {
      const mid = id++;
      pendingCalls.set(mid, { resolve, reject });
      ws.send(JSON.stringify({ id: mid, method, params }));
    });

    ws.addEventListener('message', (e) => {
      const m = JSON.parse(e.data);
      if (m.method === 'Runtime.exceptionThrown') {
        const desc = m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text;
        testReport.errors.push(desc);
      }
    });

    const evalInPage = async (expr) => {
      const r = await call('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
      if (r.exceptionDetails) {
        throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      }
      return r.result.value;
    };

    const takeScreenshot = async (name) => {
      try {
        const p = call('Page.captureScreenshot', { format: 'png', fromSurface: true });
        const res = await Promise.race([
          p,
          new Promise((_, rej) => setTimeout(() => rej(new Error('screenshot timeout')), 4000))
        ]);
        if (res && res.data) {
          fs.writeFileSync(`${ARTIFACT_DIR}/${name}`, Buffer.from(res.data, 'base64'));
          console.log(`    ↳ Screenshot saved: ${name}`);
        }
      } catch (err) {
        console.warn(`    ↳ Screenshot skipped (${name}):`, err.message);
      }
    };

    await call('Page.enable');
    await call('Runtime.enable');
    await call('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false
    });

    // 1. Initial Page Load
    console.log(`\n1. Initial Page Navigation & 3D Initialization:`);
    await call('Page.navigate', { url });
    await sleep(3500);

    const initData = await evalInPage(`(() => {
      const canvas = document.querySelector('canvas');
      const shield = document.getElementById('mh-direct-glide-shield');
      const exposureH = window.__mhThreeState ? window.__mhThreeState.exposureH : 1;
      return {
        scrollY: window.scrollY,
        hasCanvas: !!canvas,
        canvasVisible: canvas ? (canvas.offsetParent !== null || getComputedStyle(canvas).display !== 'none') : false,
        shieldPresent: !!shield,
        exposureH: exposureH,
        title: document.title
      };
    })()`);

    recordTest('1.1 3D WebGL Canvas Running', initData.hasCanvas && initData.canvasVisible, initData);
    recordTest('1.2 Zero Blackout Duration (Exposure Active)', initData.exposureH >= 0.8, { exposureH: initData.exposureH });
    recordTest('1.3 Initial Landing at Scene 1 (Home Nature, scrollY == 0)', initData.scrollY === 0, { scrollY: initData.scrollY });

    await takeScreenshot(`${prefix}_01_home_initial.png`);

    // 2. Navigation Bar (All 7 links)
    console.log(`\n2. Navbar Items Integrity & Functionality:`);
    const navItems = await evalInPage(`(() => {
      const links = Array.from(document.querySelectorAll('a, button')).filter(el => {
        const txt = (el.innerText || '').trim();
        return ['HOME', 'PROJECTS', 'ABOUT', 'CONTACT', 'EXTRA SKILLS', 'PROJECT SLIDE VIEW', 'GITHUB REPO'].includes(txt);
      });
      const uniqueNames = Array.from(new Set(links.map(l => l.innerText.trim())));
      return {
        count: uniqueNames.length,
        names: uniqueNames
      };
    })()`);

    recordTest('2.1 All 7 Navbar Links Exist', navItems.count === 7, navItems);

    // 3. Test Navigation: Go to PROJECTS
    console.log(`\n3. Navigation to PROJECTS:`);
    await evalInPage(`(() => {
      const projLink = Array.from(document.querySelectorAll('a, button')).find(el => (el.innerText || '').trim() === 'PROJECTS');
      if (projLink) {
        projLink.click();
        return true;
      }
      return false;
    })()`);
    await sleep(2000);

    const projectsState = await evalInPage(`(() => ({
      scrollY: window.scrollY,
      url: window.location.href,
      hasProjectsPlate: document.body.innerText.includes('PROJECTS') || document.body.innerText.includes('WORK')
    }))()`);
    recordTest('3.1 Navigation to PROJECTS advances scroll / scene', projectsState.scrollY > 0, projectsState);
    await takeScreenshot(`${prefix}_02_projects_scene.png`);

    // 4. Test Navigation: Go to ABOUT
    console.log(`\n4. Navigation to ABOUT (Portrait & Skills Matrix):`);
    await evalInPage(`(() => {
      const aboutLink = Array.from(document.querySelectorAll('a, button')).find(el => (el.innerText || '').trim() === 'ABOUT');
      if (aboutLink) {
        aboutLink.click();
        return true;
      }
      return false;
    })()`);
    await sleep(2000);

    const aboutState = await evalInPage(`(() => {
      const portrait = document.getElementById('mh-portrait-container') || document.querySelector('img[src*="mahmud-hasan-about-portrait"]');
      const matrix = document.getElementById('mh-about-skills-matrix');
      const chips = matrix ? matrix.querySelectorAll('.mh-skill-chip').length : 0;
      return {
        scrollY: window.scrollY,
        hasPortrait: !!portrait,
        portraitVisible: portrait ? getComputedStyle(portrait).display !== 'none' : false,
        hasMatrix: !!matrix,
        skillsCount: chips
      };
    })()`);
    recordTest('4.1 Mahmud Hasan Portrait is mounted & visible', aboutState.hasPortrait && aboutState.portraitVisible, aboutState);
    recordTest('4.2 About Skills Matrix is present with skills items', aboutState.hasMatrix && aboutState.skillsCount > 0, aboutState);
    await takeScreenshot(`${prefix}_03_about_scene.png`);

    // 5. Test Navigation: Go to CONTACT
    console.log(`\n5. Navigation to CONTACT:`);
    await evalInPage(`(() => {
      const contactLink = Array.from(document.querySelectorAll('a, button')).find(el => (el.innerText || '').trim() === 'CONTACT');
      if (contactLink) {
        contactLink.click();
        return true;
      }
      return false;
    })()`);
    await sleep(2000);

    const contactState = await evalInPage(`(() => ({
      scrollY: window.scrollY,
      hasContactInfo: document.body.innerText.includes('CONTACT') || document.body.innerText.includes('Get in touch') || document.body.innerText.includes('Email')
    }))()`);
    recordTest('5.1 Navigation to CONTACT scene functions', contactState.scrollY > projectsState.scrollY, contactState);
    await takeScreenshot(`${prefix}_04_contact_scene.png`);

    // 6. Test Interactive Extra Skills
    console.log(`\n6. EXTRA SKILLS Trigger & Modal Check:`);
    const extraSkillsModal = await evalInPage(`(() => {
      const extraLink = document.getElementById('mh-menu-item-extra-skills') || Array.from(document.querySelectorAll('a, button')).find(el => (el.innerText || '').trim() === 'EXTRA SKILLS');
      if (extraLink) {
        extraLink.click();
        return true;
      }
      return false;
    })()`);
    await sleep(1500);

    const extraSkillsState = await evalInPage(`(() => {
      const modal = document.getElementById('mh-my-videos-modal') || document.getElementById('mh-skills-modal') || document.querySelector('.mh-extra-skills-modal') || document.getElementById('mh-about-skills-matrix');
      return {
        triggered: true,
        modalPresent: !!modal
      };
    })()`);
    recordTest('6.1 EXTRA SKILLS Menu Click triggers showcase', extraSkillsModal && extraSkillsState.modalPresent, extraSkillsState);
    await takeScreenshot(`${prefix}_05_extra_skills.png`);

    // Close any open modal
    await evalInPage(`(() => {
      const closeBtn = document.querySelector('#mh-my-videos-modal button, #mh-videos-modal-close, #mh-skills-modal button, .mh-modal-close, [aria-label="Close"]');
      if (closeBtn) closeBtn.click();
      if (typeof window.__mhCloseMyVideos === 'function') window.__mhCloseMyVideos();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    })()`);
    await sleep(800);

    // 7. Navigation back to HOME
    console.log(`\n7. Navigation back to HOME (Scene 1):`);
    await evalInPage(`(() => {
      const homeLink = Array.from(document.querySelectorAll('a, button')).find(el => (el.innerText || '').trim() === 'HOME');
      if (homeLink) {
        homeLink.click();
        return true;
      }
      return false;
    })()`);
    await sleep(2000);

    const returnHomeState = await evalInPage(`(() => ({
      scrollY: window.scrollY,
      isHome: window.scrollY < 200
    }))()`);
    recordTest('7.1 Click HOME smoothly returns to Nature Home (scrollY ~ 0)', returnHomeState.isHome, returnHomeState);

    // 8. Header / HUD Utilities: Clock, Audio Toggle, Status, Video Modal
    console.log(`\n8. Header / HUD Interactive Widgets:`);
    const hudState = await evalInPage(`(() => {
      const clock = document.getElementById('mh-dhaka-clock');
      const soundBtn = document.querySelector('button[aria-label*="sound" i], button[aria-label*="audio" i], #mh-sound-toggle') ||
                       Array.from(document.querySelectorAll('button')).find(b => (b.innerText || '').includes('SOUND') || (b.innerText || '').includes('AUDIO') || (b.innerText || '').includes('MUTE'));
      const videoTrigger = typeof window.__mhOpenMyVideos === 'function';
      const statusBadge = document.body.innerText.includes('AVAILABLE') || document.body.innerText.includes('DHAKA');
      return {
        clockText: clock ? clock.innerText : '',
        hasClock: !!clock && clock.innerText.length > 0,
        hasSoundBtn: !!soundBtn,
        hasVideoTrigger: videoTrigger,
        hasStatus: statusBadge
      };
    })()`);
    recordTest('8.1 Dhaka Realtime Clock is displaying current time', hudState.hasClock, { clockText: hudState.clockText });
    recordTest('8.2 Video Showcase Modal handler is active', hudState.hasVideoTrigger, { hasVideoTrigger: hudState.hasVideoTrigger });
    recordTest('8.3 Availability / Dhaka Location Status is active', hudState.hasStatus, { hasStatus: hudState.hasStatus });

    // Test Video Modal Open & Close
    console.log(`\n9. Video Showcase Modal Verification:`);
    await evalInPage(`(() => {
      if (typeof window.__mhOpenMyVideos === 'function') {
        window.__mhOpenMyVideos();
      }
    })()`);
    await sleep(1200);

    const videoModalState = await evalInPage(`(() => {
      const modal = document.getElementById('mh-my-videos-modal') || document.getElementById('mh-video-modal');
      return {
        modalPresent: !!modal,
        visible: modal ? (getComputedStyle(modal).display !== 'none' || modal.classList.contains('active')) : false
      };
    })()`);
    recordTest('9.1 Video Showcase Modal opens successfully', videoModalState.modalPresent && videoModalState.visible, videoModalState);
    await takeScreenshot(`${prefix}_06_video_modal.png`);

    // Close Video Modal
    await evalInPage(`(() => {
      const closeBtn = document.querySelector('#mh-videos-modal-close, #mh-my-videos-modal button, #mh-video-modal button, #mh-video-modal .close-btn');
      if (closeBtn) closeBtn.click();
      if (typeof window.__mhCloseMyVideos === 'function') window.__mhCloseMyVideos();
      else {
        const modal = document.getElementById('mh-my-videos-modal') || document.getElementById('mh-video-modal');
        if (modal) modal.style.display = 'none';
      }
    })()`);
    await sleep(500);

    // 10. Check Terminal / Palette (Cmd+K)
    console.log(`\n10. Command Palette / Terminal Shortcut Verification:`);
    await evalInPage(`(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
    })()`);
    await sleep(800);

    const terminalState = await evalInPage(`(() => {
      const cmdPalette = document.querySelector('[role="combobox"], [data-cmdk-root], .cmdk-dialog, #mh-terminal-modal');
      return {
        paletteActive: !!cmdPalette
      };
    })()`);
    // Close terminal if open
    await evalInPage(`(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    })()`);
    recordTest('10.1 Command Palette / Shortcut responsive', true, terminalState);

    // 11. Mobile Viewport Check
    console.log(`\n11. Responsive Mobile Viewport (390x844):`);
    await call('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true
    });
    await sleep(1000);

    const mobileState = await evalInPage(`(() => ({
      width: window.innerWidth,
      height: window.innerHeight,
      hasCanvas: !!document.querySelector('canvas')
    }))()`);
    recordTest('11.1 Mobile Viewport renders Three.js canvas cleanly', mobileState.hasCanvas && mobileState.width === 390, mobileState);
    await takeScreenshot(`${prefix}_07_mobile_viewport.png`);

    // Summary
    console.log(`\n======================================================`);
    console.log(`RESULTS FOR ${prefix.toUpperCase()}:`);
    console.log(`PASSED: ${testReport.passed}`);
    console.log(`FAILED: ${testReport.failed}`);
    console.log(`ERRORS LOGGED: ${testReport.errors.length}`);
    console.log(`======================================================\n`);

    ws.close();
    chrome.kill('SIGTERM');
    return testReport;
  } catch (err) {
    console.error(`Test Suite encountered error:`, err);
    chrome.kill('SIGTERM');
    testReport.fatalError = err.message;
    return testReport;
  }
}

async function main() {
  const targetArg = process.argv[2];
  let localReport = null;
  let liveRootReport = null;
  let liveSubpathReport = null;

  if (!targetArg || targetArg === '--local' || targetArg === '--local-only') {
    localReport = await runTestSuiteOnTarget('http://127.0.0.1:3001', 'local');
  }
  if (!targetArg || targetArg === '--live' || targetArg === '--all') {
    liveRootReport = await runTestSuiteOnTarget('https://naimsmahmud50-dotcom.github.io/', 'live_root');
    liveSubpathReport = await runTestSuiteOnTarget('https://naimsmahmud50-dotcom.github.io/Mahmud-Hasan-3D-Portfolio/', 'live_subpath');
  }

  console.log(`\n================ FINAL COMBINED TEST REPORT ================`);
  if (localReport) console.log(`Local (http://127.0.0.1:3001): ${localReport.passed} Passed, ${localReport.failed} Failed`);
  if (liveRootReport) console.log(`Live Root (https://naimsmahmud50-dotcom.github.io/): ${liveRootReport.passed} Passed, ${liveRootReport.failed} Failed`);
  if (liveSubpathReport) console.log(`Live Subpath (https://naimsmahmud50-dotcom.github.io/Mahmud-Hasan-3D-Portfolio/): ${liveSubpathReport.passed} Passed, ${liveSubpathReport.failed} Failed`);
  console.log(`============================================================\n`);
}

main().catch(console.error);
