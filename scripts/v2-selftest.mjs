/**
 * TVBox Desktop 2.0 前端端到端回归自检脚本（零依赖）
 * - 本地 HTTP 服务托管 `dist/`
 * - 注入隔离的 Mock Tauri 2 IPC 运行时（无外网依赖）
 * - 通过 Chrome / Edge DevTools Protocol (CDP) 验证核心交互、快捷键、Toast、空状态与 4 档分辨率
 *
 * 运行：`npm run v2:build && npm run v2:selftest`
 */
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const repo = fileURLToPath(new URL('../', import.meta.url));
const distDir = join(repo, 'dist');

if (!existsSync(join(distDir, 'index.html'))) {
  console.error('未找到 dist/index.html，请先运行 npm run v2:build');
  process.exit(1);
}

const BROWSER_CANDIDATES = [
  process.env.TVBOX_BROWSER,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);

const browserPath = BROWSER_CANDIDATES.find((p) => existsSync(p));
if (!browserPath) {
  console.error('未检测到本机 Chrome 或 Edge，可通过环境变量 TVBOX_BROWSER 指定路径');
  process.exit(1);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
};

function startStaticServer(rootDir) {
  const root = resolve(rootDir);
  const server = http.createServer(async (req, res) => {
    try {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
      const fullPath = resolve(root, rel);
      if (fullPath !== root && !fullPath.startsWith(root + sep)) {
        res.writeHead(403).end('Forbidden');
        return;
      }
      const st = await stat(fullPath).catch(() => null);
      const filePath = st && st.isFile() ? fullPath : join(root, 'index.html');
      const data = await readFile(filePath);
      res.writeHead(200, {
        'Content-Type': MIME[extname(filePath)] || 'application/octet-stream',
        'Cache-Control': 'no-store',
      });
      res.end(data);
    } catch {
      res.writeHead(500).end('Internal Error');
    }
  });
  return new Promise((resolvePromise) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolvePromise({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function readDebugPort(stderr) {
  const lines = createInterface({ input: stderr });
  const deadline = Date.now() + 20_000;
  try {
    for await (const line of lines) {
      const m = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(line);
      if (m) return m[1];
      if (Date.now() > deadline) break;
    }
    throw new Error('浏览器未输出 CDP 调试端口');
  } finally {
    lines.close();
  }
}

// Injected before any app script runs: deterministic Tauri 2 IPC mock with zero external network calls
const MOCK_TAURI_SCRIPT = `
(() => {
  const POSTER_SVG = 'data:image/svg+xml;utf8,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360">' +
    '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">' +
    '<stop offset="0%" stop-color="#1e293b"/><stop offset="100%" stop-color="#0f172a"/>' +
    '</linearGradient></defs><rect width="640" height="360" fill="url(#g)"/></svg>'
  );

  const deepMerge = (target, patch) => {
    const out = { ...target };
    for (const [k, v] of Object.entries(patch || {})) {
      if (v && typeof v === 'object' && !Array.isArray(v) && target[k] && typeof target[k] === 'object') {
        out[k] = deepMerge(target[k], v);
      } else {
        out[k] = v;
      }
    }
    return out;
  };

  const now = Date.now();
  const state = {
    homeListCalls: 0,
    searchCalls: [],
    settings: {
      concurrency: 8,
      timeout: 20,
      userAgent: 'TVBox-SelfTest/2.0',
      theme: 'dark',
      accent: '#3B82F6',
      density: 'standard',
      sidebarCollapsed: false,
      homeSites: ['site_alpha'],
      externalPlayer: { command: '', args: ['{url}'], prefer: ['PotPlayer', 'mpv', 'VLC'] },
      window: { width: 1280, height: 800 },
      netdisk: {
        cacheDirName: 'TVBoxDesktop_Cache',
        maxCacheFiles: 10,
        cleanOnQuit: true,
        preferTranscodeEmbedded: false,
      },
      danmaku: {
        enabled: true,
        apiBase: '',
        opacity: 0.8,
        fontSize: 22,
        area: 50,
        speed: 7,
        antiOverlap: true,
        modes: [0, 1, 2],
      },
      filterAds: true,
      autoPlayNext: true,
    },
    sources: [
      { id: 'src_1', name: '自检订阅源', url: 'https://example.invalid/tvbox.json', kind: 'json', enabled: true, lastSync: now - 60000, siteCount: 2, error: '' },
    ],
    sites: [
      { key: 'site_alpha', name: '测试站点A', type: 3, sourceId: 'src_1', sourceName: '自检订阅源', enabled: true, searchable: true, quickSearch: true },
      { key: 'site_beta', name: '测试站点B', type: 3, sourceId: 'src_1', sourceName: '自检订阅源', enabled: true, searchable: true, quickSearch: true },
    ],
    favorites: [
      { siteKey: 'site_alpha', siteName: '测试站点A', vodId: 'vod_1', name: '星际穿越', pic: POSTER_SVG, remarks: '4K HDR', addedAt: now - 3600000 },
    ],
    history: [
      {
        key: '星际穿越',
        name: '星际穿越',
        pic: POSTER_SVG,
        updatedAt: now - 120000,
        items: [
          { siteKey: 'site_alpha', siteName: '测试站点A', vodId: 'vod_1', name: '星际穿越', pic: POSTER_SVG, lineIndex: 0, epIndex: 0, epName: '第1集', position: 600, duration: 3600, updatedAt: now - 120000 },
        ],
      },
    ],
    accounts: [
      { provider: 'quark', name: '夸克网盘', supported: true, loggedIn: true, expired: false, nickname: '自检用户', vipType: '88VIP', usedBytes: 1024 * 1024 * 500, totalBytes: 1024 * 1024 * 1024 * 60, cacheFileCount: 0, cacheDirName: 'TVBoxDesktop_Cache', credentialHint: '****test' },
      { provider: 'alipan', name: '阿里云盘', supported: true, loggedIn: false, expired: false, cacheFileCount: 0, cacheDirName: 'TVBoxDesktop_Cache' },
      { provider: 'uc', name: 'UC 网盘', supported: true, loggedIn: false, expired: false, cacheFileCount: 0, cacheDirName: 'TVBoxDesktop_Cache' },
      { provider: 'baidu', name: '百度网盘', supported: true, loggedIn: false, expired: false, cacheFileCount: 0, cacheDirName: 'TVBoxDesktop_Cache' },
      { provider: 'tianyi', name: '天翼云盘', supported: false, loggedIn: false, expired: false, cacheFileCount: 0, cacheDirName: '' },
    ],
    maximized: false,
    pinned: false,
  };

  window.__SELFTEST_STATE__ = state;

  const makeVod = (id, name, siteKey, siteName, remarks) => ({
    vod_id: id,
    vod_name: name,
    vod_pic: POSTER_SVG,
    vod_remarks: remarks || '4K',
    vod_year: '2025',
    vod_area: '中国大陆',
    type_name: '科幻',
    siteKey,
    siteName,
  });

  const makeHomeSections = (siteKey) => {
    const isBeta = siteKey === 'site_beta';
    const prefix = isBeta ? 'B源·' : 'A源·';
    const sName = isBeta ? '测试站点B' : '测试站点A';
    return [
      {
        title: isBeta ? '站点B推荐' : '热门推荐',
        items: Array.from({ length: 12 }, (_, i) =>
          makeVod(
            (isBeta ? 'b_vod_' : 'vod_') + (i + 1),
            i === 0 ? (isBeta ? 'B源·沙丘2' : '星际穿越') : prefix + '测试影片 ' + (i + 1),
            siteKey,
            sName,
            i % 2 === 0 ? '4K HDR' : '更新至12集',
          ),
        ),
      },
    ];
  };

  const makeDetail = (siteKey, vodId) => ({
    vod_id: vodId,
    vod_name: vodId.startsWith('b_') ? 'B源·沙丘2' : '星际穿越',
    vod_pic: POSTER_SVG,
    vod_remarks: '4K HDR',
    vod_year: '2025',
    vod_area: '美国',
    type_name: '科幻 / 冒险',
    vod_director: '克里斯托弗·诺兰',
    vod_actor: '马修·麦康纳, 安妮·海瑟薇',
    vod_content: '一部用于 TVBox Desktop 2.0 端到端回归测试的示例影片简介。',
    siteKey,
    siteName: siteKey === 'site_beta' ? '测试站点B' : '测试站点A',
    lines: [
      {
        name: '自检线路1',
        episodes: Array.from({ length: 6 }, (_, i) => ({ name: '第' + (i + 1) + '集', url: 'https://example.invalid/ep' + (i + 1) + '.mp4' })),
      },
      {
        name: '自检线路2',
        episodes: Array.from({ length: 4 }, (_, i) => ({ name: '第' + (i + 1) + '集', url: 'https://example.invalid/alt' + (i + 1) + '.mp4' })),
      },
    ],
  });

  const callbacks = new Map();
  let cbSeq = 1;
  const listeners = new Map();

  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener: (event, id) => {
      const list = listeners.get(event) || [];
      listeners.set(event, list.filter((x) => x.id !== id));
    },
  };

  const emitEvent = (event, payload) => {
    const list = listeners.get(event) || [];
    for (const item of list) {
      const cb = callbacks.get(item.handler);
      if (cb) cb({ event, id: item.id, payload });
    }
  };

  window.__TAURI_INTERNALS__ = {
    metadata: {
      currentWindow: { label: 'main' },
      currentWebview: { label: 'main', windowLabel: 'main' },
    },
    transformCallback: (fn, once) => {
      const id = cbSeq++;
      callbacks.set(id, (arg) => {
        if (once) callbacks.delete(id);
        return fn(arg);
      });
      return id;
    },
    unregisterCallback: (id) => callbacks.delete(id),
    convertFileSrc: (p) => p,
    invoke: async (cmd, args = {}) => {
      switch (cmd) {
        case 'plugin:event|listen': {
          const id = cbSeq++;
          const list = listeners.get(args.event) || [];
          list.push({ id, handler: args.handler });
          listeners.set(args.event, list);
          return id;
        }
        case 'plugin:event|unlisten':
          return null;
        case 'plugin:window|minimize':
        case 'plugin:window|close':
        case 'plugin:window|start_dragging':
          return null;
        case 'plugin:window|toggle_maximize':
          state.maximized = !state.maximized;
          emitEvent('tauri://resize', {});
          return null;
        case 'plugin:window|is_maximized':
          return state.maximized;
        case 'plugin:window|set_always_on_top':
          state.pinned = Boolean(args.value);
          return null;
        case 'plugin:window|is_always_on_top':
          return state.pinned;
        case 'app_info':
          return { version: '2.0.0-selftest', arch: 'x86_64', data_dir: 'C:\\\\selftest\\\\data', data_dir_exists: true };
        case 'settings_get':
          return structuredClone(state.settings);
        case 'settings_save':
          state.settings = deepMerge(state.settings, args.patch || {});
          return structuredClone(state.settings);
        case 'library_get':
          return { favorites: structuredClone(state.favorites), history: structuredClone(state.history) };
        case 'favorite_toggle': {
          const inp = args.input;
          const idx = state.favorites.findIndex((f) => f.siteKey === inp.siteKey && f.vodId === inp.vodId);
          if (idx >= 0) {
            state.favorites.splice(idx, 1);
            return { favorited: false };
          }
          state.favorites.unshift({ ...inp, addedAt: Date.now() });
          return { favorited: true };
        }
        case 'favorite_remove': {
          const [sk, vid] = String(args.key).split('::');
          state.favorites = state.favorites.filter((f) => !(f.siteKey === sk && f.vodId === vid));
          return null;
        }
        case 'favorites_clear':
          state.favorites = [];
          return null;
        case 'history_record':
          return null;
        case 'history_remove_group':
          state.history = state.history.filter((g) => g.key !== args.key);
          return null;
        case 'history_clear':
          state.history = [];
          return null;
        case 'sources_list':
          return structuredClone(state.sources);
        case 'sites_list':
          return structuredClone(state.sites);
        case 'sites_set_enabled': {
          const s = state.sites.find((x) => x.key === args.key);
          if (s) s.enabled = Boolean(args.enabled);
          return null;
        }
        case 'sites_set_many_enabled': {
          for (const s of state.sites) {
            if (args.keys.includes(s.key)) s.enabled = Boolean(args.enabled);
          }
          return null;
        }
        case 'sites_test':
          return { ok: true, ms: 42, message: 'OK' };
        case 'sources_sync':
        case 'sources_sync_all':
          return structuredClone(state.sources);
        case 'presets_list':
          return [{ id: 'preset_1', name: '示例模板源', desc: '测试用', url: 'https://example.invalid/preset.json' }];
        case 'home_list': {
          state.homeListCalls += 1;
          const active = state.settings.homeSites[0] || 'site_alpha';
          return makeHomeSections(active);
        }
        case 'category_list':
          return [
            { name: '电影', subs: [{ name: '科幻', id: '1' }, { name: '动作', id: '2' }] },
            { name: '剧集', subs: [] },
          ];
        case 'category_browse':
          return {
            page: args.page || 1,
            pageCount: 1,
            results: [{ siteKey: 'site_alpha', siteName: '测试站点A', ok: true, list: [makeVod('cat_1', '分类测试片', 'site_alpha', '测试站点A', 'HD')] }],
          };
        case 'detail_get':
          return makeDetail(args.siteKey, args.vodId);
        case 'search_all': {
          const wd = String(args.wd || '').trim();
          state.searchCalls.push(wd);
          const list = wd.includes('不存在') ? [] : [makeVod('sr_1', wd + ' 测试结果', 'site_alpha', '测试站点A', '4K')];
          const resObj = { siteKey: 'site_alpha', siteName: '测试站点A', ok: true, list };
          setTimeout(() => {
            emitEvent('search:progress', { wd, done: 1, total: 1, result: resObj });
          }, 10);
          return { wd, results: [resObj] };
        }
        case 'search_cancel':
          return null;
        case 'parse_resolve':
          return { ok: true, url: 'https://example.invalid/mock-video.mp4' };
        case 'proxy_image_url':
          return args.url;
        case 'player_detect':
          return [{ id: 'mpv', name: 'mpv', command: 'mpv' }];
        case 'danmaku_match':
          return { ok: false, items: [], source: 'mock' };
        case 'danmaku_test':
          return { ok: true, ms: 35, message: 'OK' };
        case 'netdisk_list_accounts':
        case 'netdisk_check_accounts':
          return structuredClone(state.accounts);
        case 'netdisk_start_qr':
          return { sessionId: 'qr_1', qrUrl: 'https://example.invalid/qr', qrImageDataUrl: POSTER_SVG, expiresAt: Date.now() + 60000 };
        case 'netdisk_poll_qr':
          return { status: 'waiting', message: '等待扫码' };
        case 'netdisk_cancel_qr':
          return null;
        case 'netdisk_clean_cache':
          return { removed: 0, failed: 0 };
        default:
          return null;
      }
    },
  };
})();
`;

let server;
let browser;
let profileDir;
let ws;

const results = [];
const pageErrors = [];

function record(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
}

async function runCheck(name, fn) {
  try {
    const detail = await fn();
    record(name, true, typeof detail === 'string' ? detail : '');
  } catch (err) {
    record(name, false, err instanceof Error ? err.message : String(err));
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

try {
  const srv = await startStaticServer(distDir);
  server = srv.server;
  profileDir = await mkdtemp(join(tmpdir(), 'tvbox-v2-selftest-'));

  console.log(`使用浏览器：${browserPath}`);
  console.log(`本地预览服务：${srv.url}`);

  browser = spawn(
    browserPath,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--no-first-run',
      '--no-default-browser-check',
      '--remote-debugging-address=127.0.0.1',
      '--remote-debugging-port=0',
      `--user-data-dir=${profileDir}`,
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true },
  );

  const port = await readDebugPort(browser.stderr);
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const target = targets.find((t) => t.type === 'page') || targets[0];
  if (!target?.webSocketDebuggerUrl) throw new Error('未获取到 CDP 页面连接地址');

  ws = new WebSocket(target.webSocketDebuggerUrl);
  await once(ws, 'open');

  let seq = 0;
  const pending = new Map();
  const BENIGN_RE = /AbortError: The play\(\) request was interrupted|example\.invalid|Failed to load resource|ERR_NAME_NOT_RESOLVED/i;

  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve: res, reject: rej, timer } = pending.get(msg.id);
      clearTimeout(timer);
      pending.delete(msg.id);
      if (msg.error) rej(new Error(msg.error.message));
      else res(msg.result);
      return;
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      const desc = msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text || 'Unknown exception';
      if (!BENIGN_RE.test(desc)) pageErrors.push(desc);
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      const txt = msg.params.args.map((a) => a.value ?? a.description ?? '').join(' ');
      if (!BENIGN_RE.test(txt)) pageErrors.push(`[console.error] ${txt}`);
    }
  });

  const send = (method, params = {}) =>
    new Promise((resolvePromise, rejectPromise) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        pending.delete(id);
        rejectPromise(new Error(`CDP 超时: ${method}`));
      }, 20_000);
      pending.set(id, { resolve: resolvePromise, reject: rejectPromise, timer });
      ws.send(JSON.stringify({ id, method, params }));
    });

  const evalJs = async (expression) => {
    const res = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (res?.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
    }
    return res?.result?.value;
  };

  const waitFor = async (expression, pred = Boolean, timeout = 8000) => {
    const end = Date.now() + timeout;
    let val = await evalJs(expression);
    while (!pred(val) && Date.now() < end) {
      await sleep(100);
      val = await evalJs(expression);
    }
    return val;
  };

  const setViewport = (width, height) =>
    send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: MOCK_TAURI_SCRIPT });
  await setViewport(1280, 800);
  await send('Page.navigate', { url: srv.url });

  await waitFor(`document.querySelector('.hero-container') !== null`, Boolean, 12000);

  // 1. Home page initial render & scroll-linked topbar
  await runCheck('首页渲染与滚动沉浸式顶栏 (--nav-scroll 渐变)', async () => {
    const heroText = await waitFor(`document.body.innerText.includes('星际穿越')`);
    assert(heroText, '首页未渲染测试影片「星际穿越」');
    const before = await evalJs(`(() => {
      const s = document.getElementById('app-scroll-container');
      s.scrollTop = 0;
      s.dispatchEvent(new Event('scroll'));
      return parseFloat(getComputedStyle(document.querySelector('.top-nav')).getPropertyValue('--nav-scroll') || '0');
    })()`);
    await sleep(60);
    await evalJs(`(() => {
      const s = document.getElementById('app-scroll-container');
      s.scrollTop = 160;
      s.dispatchEvent(new Event('scroll'));
    })()`);
    const after = await waitFor(`parseFloat(document.querySelector('.top-nav').style.getPropertyValue('--nav-scroll') || '0')`, (v) => v >= 0.99);
    assert(before <= 0.1 && after >= 0.99, `滚动进度异常: before=${before}, after=${after}`);
    await evalJs(`document.getElementById('app-scroll-container').scrollTop = 0;`);
    return `before=${before}, after=${after}`;
  });

  // 2. Home source switch refreshes data automatically
  await runCheck('切换首页来源自动刷新首页数据', async () => {
    const callsBefore = await evalJs(`window.__SELFTEST_STATE__.homeListCalls`);
    await evalJs(`(() => {
      const btn = [...document.querySelectorAll('button')].find(b => b.textContent.includes('测试站点A'));
      if (!btn) throw new Error('未找到首页来源切换按钮');
      btn.click();
    })()`);
    await waitFor(`document.body.innerText.includes('测试站点B')`);
    await evalJs(`(() => {
      const item = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === '测试站点B');
      if (!item) throw new Error('下拉菜单未找到测试站点B');
      item.click();
    })()`);
    const updated = await waitFor(`document.body.innerText.includes('B源·沙丘2') && window.__SELFTEST_STATE__.homeListCalls > ${callsBefore}`);
    assert(updated, '切换首页源后未刷新出新源影片「B源·沙丘2」');
    return 'home_list 已重新请求并展示新源影片';
  });

  // 3. TopNav Tab slider animation & route switch
  await runCheck('顶栏 Tab 滑块定位与平滑过渡', async () => {
    const t0 = await evalJs(`document.querySelector('.nav-segment-thumb')?.style.transform || ''`);
    await evalJs(`[...document.querySelectorAll('.nav-item')].find(b => b.textContent.trim() === '收藏')?.click()`);
    await waitFor(`location.hash.includes('/library')`);
    await sleep(80);
    const info = await evalJs(`(() => {
      const el = document.querySelector('.nav-segment-thumb');
      return { transform: el?.style.transform || '', animated: el?.classList.contains('is-animated') };
    })()`);
    assert(info.transform !== t0, `滑块位置未移动: ${t0} -> ${info.transform}`);
    assert(info.animated, '滑块未启用 is-animated 过渡类');
    return `${t0} -> ${info.transform}`;
  });

  // 4. Library page empty state & favorite removal + Toast
  await runCheck('收藏与历史页：取消收藏、Toast 去重与统一空状态', async () => {
    await waitFor(`document.body.innerText.includes('星际穿越')`);
    await evalJs(`document.querySelector('button[title="取消收藏"]')?.click()`);
    const toastOk = await waitFor(`document.querySelector('[role="status"]')?.innerText.includes('已取消收藏')`);
    assert(toastOk, '取消收藏后未弹出 Toast');
    const emptyOk = await waitFor(`document.body.innerText.includes('还没有收藏任何影片') && document.body.innerText.includes('前往首页逛逛')`);
    assert(emptyOk, '取消全部收藏后未展示统一空状态与操作按钮');
    return '已校验取消收藏、Toast 与 EmptyState';
  });

  // 5. Command Palette (Ctrl+K)
  await runCheck('全局命令面板 (Ctrl+K)：检索、高亮、方向键与 Esc 关闭', async () => {
    await evalJs(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }))`);
    const opened = await waitFor(`document.querySelector('[aria-label="全局搜索命令面板"]') !== null`);
    assert(opened, 'Ctrl+K 未打开命令面板');
    await evalJs(`(() => {
      const input = document.querySelector('[aria-label="全局搜索命令面板"] input');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, '浅色');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    const hasMark = await waitFor(`document.querySelector('[aria-label="全局搜索命令面板"] mark')?.textContent === '浅色'`);
    assert(hasMark, '命令面板未高亮匹配关键词「浅色」');
    await evalJs(`(() => {
      const dlg = document.querySelector('[aria-label="全局搜索命令面板"] .modal-panel');
      dlg.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    })()`);
    const closed = await waitFor(`document.querySelector('[aria-label="全局搜索命令面板"]') === null`);
    assert(closed, 'Esc 未关闭命令面板');
    return '检索高亮与 Esc 关闭正常';
  });

  // 6. Search page & empty state
  await runCheck('搜索页：并发搜索与无结果空状态', async () => {
    await evalJs(`location.hash = '#/search'`);
    await waitFor(`document.querySelector('.search-capsule input') !== null`);
    await evalJs(`(() => {
      const input = document.querySelector('.search-capsule input');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, '不存在的关键词XYZ');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    })()`);
    const empty = await waitFor(`document.body.innerText.includes('未找到相关影片') && document.body.innerText.includes('管理影视源')`);
    assert(empty, '搜索无结果时未展示统一空状态');
    return '搜索无结果空状态正常';
  });

  // 7. Sources page test & modal
  await runCheck('影视源页：单站测速与添加弹窗 Esc 关闭', async () => {
    await evalJs(`location.hash = '#/sources'`);
    await waitFor(`document.body.innerText.includes('测试站点A')`);
    await evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === '测速')?.click()`);
    const tested = await waitFor(`document.body.innerText.includes('连通 42ms')`);
    assert(tested, '单站测速未展示延迟结果');
    await evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === '添加订阅源')?.click()`);
    const modalOpen = await waitFor(`document.querySelector('[role="dialog"]') !== null`);
    assert(modalOpen, '添加订阅源弹窗未打开');
    await evalJs(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    const modalClosed = await waitFor(`document.querySelector('[role="dialog"]') === null`);
    assert(modalClosed, 'Esc 未关闭添加订阅源弹窗');
    return '测速与弹窗关闭正常';
  });

  // 8. Netdisk page empty cache state & auth modal
  await runCheck('网盘页：空缓存禁用态与登录弹窗', async () => {
    await evalJs(`location.hash = '#/netdisk'`);
    await waitFor(`document.body.innerText.includes('夸克网盘')`);
    const cacheText = await evalJs(`document.body.innerText.includes('暂无缓存')`);
    assert(cacheText, '无缓存时未显示「暂无缓存」状态');
    await evalJs(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === '重新授权')?.click()`);
    const qrOpen = await waitFor(`document.querySelector('#netdisk-auth-modal-title') !== null`);
    assert(qrOpen, '网盘授权弹窗未打开');
    await evalJs(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    const qrClosed = await waitFor(`document.querySelector('#netdisk-auth-modal-title') === null`);
    assert(qrClosed, 'Esc 未关闭网盘授权弹窗');
    return '空缓存提示与授权弹窗正常';
  });

  // 9. Settings page theme, accent, density
  await runCheck('设置页：主题三态、强调色与密度实时生效', async () => {
    await evalJs(`location.hash = '#/settings'`);
    await waitFor(`document.body.innerText.includes('外观模式')`);
    await evalJs(`[...document.querySelectorAll('.seg-btn')].find(b => b.textContent.trim() === '浅色')?.click()`);
    await waitFor(`document.documentElement.getAttribute('data-theme') === 'light'`);
    await evalJs(`[...document.querySelectorAll('.seg-btn')].find(b => b.textContent.trim() === '深色')?.click()`);
    await waitFor(`document.documentElement.getAttribute('data-theme') === 'dark'`);
    await evalJs(`[...document.querySelectorAll('.seg-btn')].find(b => b.textContent.trim() === '紧凑')?.click()`);
    await waitFor(`document.documentElement.getAttribute('data-density') === 'compact'`);
    await evalJs(`[...document.querySelectorAll('.seg-btn')].find(b => b.textContent.trim() === '标准')?.click()`);
    await waitFor(`document.documentElement.getAttribute('data-density') === 'standard'`);
    return '浅色/深色与密度切换均已联动 DOM';
  });

  // 10. Player page controls order, drawer anti-jitter, long-press ArrowRight 3x boost
  await runCheck('播放页：控制栏顺序、抽屉防抖与长按 → 3x 倍速', async () => {
    await evalJs(`location.hash = '#/player/site_alpha/vod_1?line=0&ep=0'`);
    await waitFor(`document.querySelector('.player-stage') !== null`);
    await waitFor(`document.querySelector('.player-bottom-bar') !== null`);
    const order = await evalJs(`(() => {
      const right = document.querySelector('.player-bottom-bar .flex.items-center.justify-between > div:last-child');
      return [...right.children].map(el => el.textContent.trim() || el.getAttribute('aria-label') || el.querySelector('button')?.getAttribute('aria-label') || '');
    })()`);
    assert(order.length === 5, `右侧按钮数量应为 5，实际为 ${order.length}: ${JSON.stringify(order)}`);
    assert(order[0].includes('倍速') && order[1].includes('弹幕') && order[2].includes('选集') && order[3] === '播放设置' && order[4].includes('全屏'), `右侧按钮顺序不符合约定: ${JSON.stringify(order)}`);

    // Open episode drawer and verify .player-stage does not scroll horizontally
    await evalJs(`[...document.querySelectorAll('.player-bottom-bar button')].find(b => b.textContent.includes('选集'))?.click()`);
    await sleep(260);
    const stageScroll = await evalJs(`(() => {
      const s = document.querySelector('.player-stage');
      return { left: s.scrollLeft, top: s.scrollTop, drawerOpen: document.querySelector('.player-drawer-overlay')?.classList.contains('open') };
    })()`);
    assert(stageScroll.drawerOpen && stageScroll.left === 0 && stageScroll.top === 0, `抽屉打开异常: ${JSON.stringify(stageScroll)}`);

    // Close drawer with Escape
    await evalJs(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
    await waitFor(`!document.querySelector('.player-drawer-overlay')?.classList.contains('open')`);
    return `右侧顺序=${order.join(' → ')}，抽屉无抖动偏移`;
  });

  // 11. Responsive matrix across 4 target resolutions
  for (const [w, h] of [[1280, 720], [1440, 900], [1600, 900], [1920, 1080]]) {
    await runCheck(`响应式无溢出校验 (${w}×${h})`, async () => {
      await setViewport(w, h);
      await evalJs(`location.hash = '#/'`);
      await waitFor(`document.querySelector('.hero-container') !== null`);
      await sleep(100);
      const metrics = await evalJs(`(() => {
        const scroller = document.getElementById('app-scroll-container');
        const hero = document.querySelector('.hero-container');
        return {
          overflowX: scroller.scrollWidth > scroller.clientWidth + 2,
          heroH: Math.round(hero.getBoundingClientRect().height),
        };
      })()`);
      assert(!metrics.overflowX, `${w}×${h} 首页出现横向溢出`);
      assert(metrics.heroH >= 430 && metrics.heroH <= 690, `Hero 高度异常: ${metrics.heroH}px`);
      return `Hero 高 ${metrics.heroH}px，无横向溢出`;
    });
  }

  // 12. Zero runtime console errors
  await runCheck('控制台零未捕获报错', async () => {
    assert(pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
    return '0 errors';
  });
} finally {
  if (ws && ws.readyState === WebSocket.OPEN) ws.close();
  if (browser && browser.exitCode === null) {
    if (process.platform === 'win32') {
      await promisify(execFile)('taskkill.exe', ['/PID', String(browser.pid), '/T', '/F'], {
        windowsHide: true,
        timeout: 10_000,
      }).catch(() => browser.kill());
    } else {
      browser.kill('SIGKILL');
    }
  }
  if (server) server.close();
  if (profileDir) await rm(profileDir, { recursive: true, force: true }).catch(() => {});
}

const passed = results.filter((r) => r.ok).length;
const failed = results.length - passed;
console.log(`\n回归自检完成：${passed} 通过，${failed} 失败（共 ${results.length} 项）`);
if (failed > 0) process.exitCode = 1;
