const puppeteer = require('puppeteer');
const path = require('path');
const fs = require('fs');

const ARTIFACTS_DIR = '/tmp';

async function testFreshVisit() {
  console.log('Testing fresh visit on http://localhost:3000 ...');
  const browser = await puppeteer.launch({
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });

  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 900 });

    // Emulate fresh cold load (clean sessionStorage)
    console.log('Navigating to http://localhost:3000 ...');
    await page.goto('http://localhost:3000', { waitUntil: 'domcontentloaded' });

    // Check at 500ms
    await new Promise(r => setTimeout(r, 500));
    const state500ms = await page.evaluate(() => {
      const enterLoader = document.querySelector('.y9w63G_loaderContainer');
      const enterLoaderStyle = enterLoader ? window.getComputedStyle(enterLoader).display : null;
      const fastLoader = document.getElementById('mh-fast-init-loader');
      const hasCanvas = !!document.querySelector('canvas');
      return {
        enterLoaderDisplay: enterLoaderStyle,
        fastLoaderPresent: !!fastLoader,
        hasCanvas
      };
    });
    console.log('State at 500ms:', state500ms);
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, 'fresh_visit_500ms.png') });

    // Check at 1500ms
    await new Promise(r => setTimeout(r, 1000));
    const state1500ms = await page.evaluate(() => {
      const enterLoader = document.querySelector('.y9w63G_loaderContainer');
      const enterLoaderStyle = enterLoader ? window.getComputedStyle(enterLoader).display : null;
      const fastLoader = document.getElementById('mh-fast-init-loader');
      const cv = document.querySelector('canvas');
      return {
        enterLoaderDisplay: enterLoaderStyle,
        fastLoaderPresent: !!fastLoader,
        hasCanvas: !!cv,
        canvasWidth: cv ? cv.offsetWidth : 0
      };
    });
    console.log('State at 1500ms:', state1500ms);
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, 'fresh_visit_1500ms.png') });

    // Check at 3000ms
    await new Promise(r => setTimeout(r, 1500));
    const state3000ms = await page.evaluate(() => {
      const cv = document.querySelector('canvas');
      const fastLoader = document.getElementById('mh-fast-init-loader');
      const landingVisible = window.__mhScenes?.landing?.scene?.visible;
      const navbarVisible = document.querySelector('nav._rHu7W_nav') ? window.getComputedStyle(document.querySelector('nav._rHu7W_nav')).display : null;
      return {
        hasCanvas: !!cv,
        canvasWidth: cv ? cv.offsetWidth : 0,
        fastLoaderPresent: !!fastLoader,
        landingVisible,
        navbarVisible
      };
    });
    console.log('State at 3000ms:', state3000ms);
    await page.screenshot({ path: path.join(ARTIFACTS_DIR, 'fresh_visit_3000ms.png') });

    console.log('\nVerification complete!');
  } finally {
    await browser.close();
  }
}

testFreshVisit().catch(err => {
  console.error('Test error:', err);
  process.exit(1);
});
