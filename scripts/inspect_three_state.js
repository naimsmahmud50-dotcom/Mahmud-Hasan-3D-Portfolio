const { spawn } = require('child_process');
const fs = require('fs');

async function test() {
  const tmpDir = fs.mkdtempSync('/tmp/chrome-test-');
  const chrome = spawn('google-chrome', [
    '--headless=new',
    '--remote-debugging-port=9470',
    '--remote-allow-origins=*',
    '--user-data-dir=' + tmpDir,
    '--no-sandbox',
    '--disable-extensions',
    'about:blank'
  ]);
  await new Promise(r => setTimeout(r, 1500));
  const res = await fetch('http://127.0.0.1:9470/json');
  const tabs = await res.json();
  const pageTab = tabs.find(t => t.type === 'page' && !t.url.startsWith('chrome-extension')) || tabs[0];
  const ws = new WebSocket(pageTab.webSocketDebuggerUrl);
  await new Promise(r => ws.onopen = r);

  let id = 1;
  const call = (method, params = {}) => new Promise((resolve) => {
    const mid = id++;
    const handler = (e) => {
      const m = JSON.parse(e.data);
      if (m.id === mid) {
        ws.removeEventListener('message', handler);
        resolve(m.result);
      }
    };
    ws.addEventListener('message', handler);
    ws.send(JSON.stringify({ id: mid, method, params }));
  });

  await call('Page.enable');
  await call('Runtime.enable');
  await call('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false
  });

  console.log('Navigating to http://127.0.0.1:3000/ ...');
  await call('Page.navigate', { url: 'http://127.0.0.1:3000/' });
  await new Promise(r => setTimeout(r, 4000));

  const debugInfo = await call('Runtime.evaluate', {
    expression: `(() => {
      const info = {
        scenes: Object.keys(window.__mhScenes || {}),
        landing: null,
        ctx: null,
        meshes: []
      };
      if (window.__mhScenes && window.__mhScenes.landing) {
        const ls = window.__mhScenes.landing.scene;
        info.landing = {
          visible: ls ? ls.visible : null,
          childrenCount: ls ? ls.children.length : 0,
          childrenNames: ls ? ls.children.map(c => c.name || c.type) : []
        };
        if (ls) {
          ls.traverse(obj => {
            if (obj.isMesh) {
              info.meshes.push({
                name: obj.name,
                visible: obj.visible,
                matType: obj.material ? obj.material.type : null,
                matOpacity: obj.material ? obj.material.opacity : null,
                matColor: obj.material && obj.material.color ? obj.material.color.getHexString() : null,
                matTransparent: obj.material ? obj.material.transparent : null
              });
            }
          });
        }
      }
      if (window.__mhLandingContext) {
        info.ctx = {
          h: window.__mhLandingContext.h?.value,
          d: window.__mhLandingContext.d?.value,
          spotIntensity: window.__mhLandingContext.m?.spot?.intensity,
          dirIntensity: window.__mhLandingContext.m?.directional?.intensity,
          fogDensity: window.__mhLandingContext.m?.fog?.density,
          cameraPos: window.__mhLandingContext.m?.camera?.position ? {
            x: window.__mhLandingContext.m.camera.position.x,
            y: window.__mhLandingContext.m.camera.position.y,
            z: window.__mhLandingContext.m.camera.position.z
          } : null,
          cameraFov: window.__mhLandingContext.m?.camera?.fov
        };
      }
      return info;
    })()`,
    returnByValue: true
  });

  console.log('Three.js state:', JSON.stringify(debugInfo.result.value, null, 2));

  // Also check if scene1 div or canvas has CSS background or opacity
  const cssInfo = await call('Runtime.evaluate', {
    expression: `(() => {
      const s1 = document.getElementById('scene1');
      const cv = document.querySelector('canvas');
      return {
        scene1Display: s1 ? getComputedStyle(s1).display : null,
        scene1Bg: s1 ? getComputedStyle(s1).background : null,
        canvasOpacity: cv ? getComputedStyle(cv).opacity : null,
        canvasFilter: cv ? getComputedStyle(cv).filter : null,
        canvasWidth: cv ? cv.width : null,
        canvasHeight: cv ? cv.height : null
      };
    })()`,
    returnByValue: true
  });
  console.log('CSS info:', cssInfo.result.value);

  // Take fresh screenshot
  const shot = await call('Page.captureScreenshot', { format: 'png', fromSurface: true });
  fs.writeFileSync('/tmp/debug_scene_4s.png', Buffer.from(shot.data, 'base64'));
  console.log('Saved /tmp/debug_scene_4s.png');

  ws.close();
  chrome.kill('SIGKILL');
}

test().catch(console.error);
