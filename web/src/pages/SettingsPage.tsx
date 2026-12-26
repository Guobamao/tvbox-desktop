import { useEffect, useRef, useState } from 'react';
import { api, isTauriRuntime } from '@/api/tauri';
import { useAppStore } from '@/store/appStore';
import type { PlayerInfo, ThemeMode, UiDensity } from '@/types';
import { ACCENT_PALETTE, resolveAccent } from '@/utils/media';
import { useScrollMemory } from '@/utils/useScrollMemory';

const ANCHORS = [
  { id: 'set-appearance', label: '外观' },
  { id: 'set-playback', label: '播放' },
  { id: 'set-danmaku', label: '弹幕' },
  { id: 'set-cloud', label: '网盘缓存' },
  { id: 'set-network', label: '网络' },
  { id: 'set-about', label: '关于' },
];

const PREVIEW_TEXTS = [
  '4K 原画直连太丝滑了',
  '这一帧构图绝美',
  'TVBox Desktop 2.0 质感拉满',
  '前方高能名场面预警',
  '防重叠弹幕轨道测试',
];

export function SettingsPage() {
  useScrollMemory('settings');
  const { settings, appInfo, updateSettings, openConfirm, showToast } = useAppStore();
  const [activeAnchor, setActiveAnchor] = useState('set-appearance');
  const [players, setPlayers] = useState<PlayerInfo[]>([]);
  const [detectingPlayers, setDetectingPlayers] = useState(false);
  const [dmTestResult, setDmTestResult] = useState<string>('');
  const [testingDm, setTestingDm] = useState(false);

  const [extCommand, setExtCommand] = useState(settings.externalPlayer.command);
  const [dmApiBase, setDmApiBase] = useState(settings.danmaku.apiBase);
  const [cacheDirName, setCacheDirName] = useState(settings.netdisk.cacheDirName);
  const [userAgent, setUserAgent] = useState(settings.userAgent);

  const stageRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setExtCommand(settings.externalPlayer.command);
    setDmApiBase(settings.danmaku.apiBase);
    setCacheDirName(settings.netdisk.cacheDirName);
    setUserAgent(settings.userAgent);
  }, [settings]);

  useEffect(() => {
    if (isTauriRuntime()) {
      void api.playerDetect().then(setPlayers).catch(() => {});
    }
  }, []);

  // Sync active left anchor with scroll container position
  useEffect(() => {
    const scroller = document.getElementById('app-scroll-container');
    if (!scroller) return;
    const onScroll = () => {
      const topOffset = scroller.getBoundingClientRect().top + 120;
      let current = ANCHORS[0].id;
      for (const a of ANCHORS) {
        const el = document.getElementById(a.id);
        if (el && el.getBoundingClientRect().top <= topOffset) {
          current = a.id;
        }
      }
      setActiveAnchor(current);
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => scroller.removeEventListener('scroll', onScroll);
  }, []);

  // Live animated danmaku preview stage
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    stage.innerHTML = '';
    const dm = settings.danmaku;
    const fontPx = Math.max(11, Math.round((dm.fontSize || 22) * 0.65));
    const maxH = (92 * (dm.area || 50)) / 100;
    const lanes = Math.max(1, Math.floor(maxH / (fontPx + 6)));

    const nodes = PREVIEW_TEXTS.map((text, i) => {
      const el = document.createElement('div');
      el.className = 'danmaku-item';
      el.textContent = text;
      el.style.color = i % 2 === 0 ? '#FFFFFF' : '#CBD5E1';
      el.style.fontSize = `${fontPx}px`;
      el.style.opacity = dm.enabled ? String(dm.opacity ?? 0.8) : '0';
      el.style.top = dm.antiOverlap ? `${6 + (i % lanes) * (fontPx + 5)}px` : `${6 + (i % 2) * 8}px`;
      stage.appendChild(el);
      return { el, x: 640 + i * 165, speed: 55 + (i % 3) * 14 };
    });

    let rafId = 0;
    let last = performance.now();
    const speedFactor = Math.max(0.4, (dm.speed || 7) / 7);

    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      if (dm.enabled) {
        const w = stage.clientWidth || 700;
        for (const item of nodes) {
          item.x -= item.speed * speedFactor * dt;
          if (item.x < -220) item.x = w + 30 + Math.random() * 100;
          item.el.style.transform = `translate3d(${item.x}px, 0, 0)`;
        }
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [
    settings.danmaku.enabled,
    settings.danmaku.opacity,
    settings.danmaku.fontSize,
    settings.danmaku.area,
    settings.danmaku.speed,
    settings.danmaku.antiOverlap,
  ]);

  const patchSave = async (patch: Record<string, unknown>, toastMsg?: string) => {
    try {
      await updateSettings(patch);
      if (toastMsg) showToast(toastMsg);
    } catch (err) {
      showToast(`保存设置失败：${String(err)}`);
    }
  };

  const handleTestDanmaku = async () => {
    setTestingDm(true);
    try {
      const res = await api.danmakuTest(dmApiBase.trim() || undefined);
      setDmTestResult(res.ok ? `已连通 · ${res.ms}ms` : res.message);
      showToast(res.ok ? `弹幕接口连通正常 (${res.ms}ms)` : `连通失败：${res.message}`);
    } catch (err) {
      const msg = String(err);
      setDmTestResult(msg);
      showToast(`弹幕接口测试失败：${msg}`);
    } finally {
      setTestingDm(false);
    }
  };

  const handleResetDefaults = () => {
    openConfirm({
      title: '恢复默认设置',
      desc: '将重置主题外观、弹幕、网盘缓存与网络偏好为默认值（不会删除订阅源、收藏与网盘账号）。',
      confirmLabel: '恢复默认',
      danger: true,
      onConfirm: async () => {
        await patchSave(
          {
            theme: 'system',
            accent: '#3B82F6',
            density: 'standard',
            concurrency: 8,
            timeout: 20,
            filterAds: true,
            autoPlayNext: true,
            danmaku: {
              enabled: true,
              opacity: 0.8,
              fontSize: 22,
              area: 50,
              speed: 7,
              antiOverlap: true,
            },
            netdisk: {
              cacheDirName: 'TVBoxDesktop_Cache',
              maxCacheFiles: 10,
              cleanOnQuit: true,
              preferTranscodeEmbedded: false,
            },
          },
          '已恢复默认设置',
        );
      },
    });
  };

  const activeAccent = resolveAccent(settings.accent);
  const opacityPct = Math.round((settings.danmaku.opacity ?? 0.8) * 100);

  return (
    <main className="relative z-10 max-w-[1080px] mx-auto px-6 pt-8 pb-24 flex items-start justify-center gap-10">
      {/* Left Sticky Anchor Nav */}
      <aside className="hidden lg:block w-[176px] shrink-0 sticky top-6">
        <nav className="space-y-1.5">
          {ANCHORS.map((a) => (
            <button
              key={a.id}
              type="button"
              onClick={() => {
                setActiveAnchor(a.id);
                document.getElementById(a.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
              }}
              className={`anchor-item w-full flex items-center gap-2.5 px-3.5 py-2 rounded-full text-[13px] text-left ${activeAnchor === a.id ? 'active' : ''}`}
            >
              {a.label}
            </button>
          ))}
        </nav>
      </aside>

      {/* Right Settings Cards */}
      <div className="w-full max-w-[820px] flex-1 min-w-0">
        <div className="flex items-end justify-between gap-4 mb-7">
          <div>
            <h1 className="text-[28px] sm:text-[30px] font-bold tracking-tight">设置</h1>
            <p className="mt-1 text-[13.5px]" style={{ color: 'var(--text-secondary)' }}>
              主题外观、播放引擎与本地数据偏好
            </p>
          </div>
          <button
            type="button"
            onClick={handleResetDefaults}
            className="frosted-btn px-4 py-1.5 rounded-full text-[12.5px] font-medium"
          >
            恢复默认
          </button>
        </div>

        <div className="flex flex-col" style={{ gap: 'var(--group-gap)' }}>
          {/* 1. 外观 */}
          <section id="set-appearance" className="scroll-mt-6">
            <h2 className="text-[12.5px] font-semibold tracking-wider uppercase px-1.5 mb-2.5" style={{ color: 'var(--text-secondary)' }}>
              外观
            </h2>
            <div className="settings-card">
              <div className="settings-row">
                <div>
                  <div className="text-[14px] font-medium">外观模式</div>
                  <div className="text-[12px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                    支持浅色清透、深色影院与跟随系统三态切换
                  </div>
                </div>
                <div className="seg-control">
                  {([
                    { val: 'light', label: '浅色' },
                    { val: 'dark', label: '深色' },
                    { val: 'system', label: '跟随系统' },
                  ] as { val: ThemeMode; label: string }[]).map((opt) => (
                    <button
                      key={opt.val}
                      type="button"
                      onClick={() => void patchSave({ theme: opt.val })}
                      className={`seg-btn ${settings.theme === opt.val ? 'active' : ''}`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="settings-row">
                <div>
                  <div className="text-[14px] font-medium">强调色</div>
                  <div className="text-[12px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                    {activeAccent.name} {activeAccent.hex}
                  </div>
                </div>
                <div className="flex items-center gap-2.5">
                  {ACCENT_PALETTE.map((sw) => (
                    <button
                      key={sw.hex}
                      type="button"
                      title={sw.name}
                      onClick={() => void patchSave({ accent: sw.hex }, `已切换强调色：${sw.name}`)}
                      className={`color-swatch ${activeAccent.hex === sw.hex ? 'active' : ''}`}
                      style={{ background: sw.hex, ['--swatch-color' as string]: sw.hex }}
                    />
                  ))}
                </div>
              </div>

              <div className="settings-row">
                <div>
                  <div className="text-[14px] font-medium">界面密度</div>
                  <div className="text-[12px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                    调整全局卡片间距与设置行高
                  </div>
                </div>
                <div className="seg-control">
                  {([
                    { val: 'compact', label: '紧凑' },
                    { val: 'standard', label: '标准' },
                    { val: 'spacious', label: '舒展' },
                  ] as { val: UiDensity; label: string }[]).map((opt) => (
                    <button
                      key={opt.val}
                      type="button"
                      onClick={() => void patchSave({ density: opt.val })}
                      className={`seg-btn ${settings.density === opt.val ? 'active' : ''}`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </section>

          {/* 2. 播放 */}
          <section id="set-playback" className="scroll-mt-6">
            <h2 className="text-[12.5px] font-semibold tracking-wider uppercase px-1.5 mb-2.5" style={{ color: 'var(--text-secondary)' }}>
              播放
            </h2>
            <div className="settings-card">
              <div className="settings-row">
                <div>
                  <div className="text-[14px] font-medium">播完自动连播</div>
                  <div className="text-[12px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                    当前剧集播放结束后自动衔接下一集
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.autoPlayNext}
                  onClick={() => void patchSave({ autoPlayNext: !settings.autoPlayNext })}
                  className="apple-switch"
                >
                  <span className="knob" />
                </button>
              </div>

              <div className="settings-row">
                <div>
                  <div className="text-[14px] font-medium">M3U8 插播广告过滤</div>
                  <div className="text-[12px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                    通过本地 HLS 代理自动剔除切片流中的插播广告片段
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.filterAds}
                  onClick={() => void patchSave({ filterAds: !settings.filterAds })}
                  className="apple-switch"
                >
                  <span className="knob" />
                </button>
              </div>

              <div className="settings-row">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[14px] font-medium">已探测外部播放器</span>
                    <span
                      className="px-2 py-0.5 rounded-full text-[11px] font-medium"
                      style={{ background: 'var(--success-soft)', color: 'var(--success-text)' }}
                    >
                      {players.length > 0 ? players.map((p) => p.name).join(' · ') : '未检测到常见播放器'}
                    </span>
                  </div>
                  <div className="text-[12px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                    支持 PotPlayer / mpv / VLC 接续播放
                  </div>
                </div>
                <button
                  type="button"
                  disabled={detectingPlayers}
                  onClick={async () => {
                    setDetectingPlayers(true);
                    try {
                      const list = await api.playerDetect();
                      setPlayers(list);
                      showToast(
                        list.length > 0 ? `已检测到 ${list.map((p) => p.name).join('、')}` : '未检测到本地播放器',
                      );
                    } catch (err) {
                      showToast(`探测外部播放器失败：${String(err)}`);
                    } finally {
                      setDetectingPlayers(false);
                    }
                  }}
                  className="frosted-btn h-8 px-3.5 rounded-full text-[12.5px] shrink-0"
                >
                  {detectingPlayers ? '探测中...' : '重新探测'}
                </button>
              </div>

              <div className="settings-row flex-col !items-stretch !gap-2">
                <div>
                  <div className="text-[14px] font-medium">自定义外部播放器路径</div>
                  <div className="text-[12px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                    留空时自动优先调用已探测到的本地播放器
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={extCommand}
                    onChange={(e) => setExtCommand(e.target.value)}
                    placeholder="例如 C:\Program Files\DAUM\PotPlayer\PotPlayerMini64.exe"
                    className="cinema-input flex-1 font-mono text-[12px]"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      void patchSave({ externalPlayer: { command: extCommand.trim() } }, '已保存外部播放器路径')
                    }
                    className="frosted-btn h-8 px-3.5 rounded-full text-[12.5px] shrink-0"
                  >
                    保存
                  </button>
                </div>
              </div>
            </div>
          </section>

          {/* 3. 弹幕 */}
          <section id="set-danmaku" className="scroll-mt-6">
            <h2 className="text-[12.5px] font-semibold tracking-wider uppercase px-1.5 mb-2.5" style={{ color: 'var(--text-secondary)' }}>
              弹幕
            </h2>
            <div className="settings-card">
              <div className="settings-row">
                <div>
                  <div className="text-[14px] font-medium">默认开启弹幕</div>
                  <div className="text-[12px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                    进入播放页时自动匹配并加载弹幕
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.danmaku.enabled}
                  onClick={() => void patchSave({ danmaku: { enabled: !settings.danmaku.enabled } })}
                  className="apple-switch"
                >
                  <span className="knob" />
                </button>
              </div>

              <div className="settings-row flex-col !items-stretch !gap-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[14px] font-medium">自定义弹幕 API 地址（可选）</span>
                  {dmTestResult && (
                    <span className="px-2 py-0.5 rounded-full text-[11px]" style={{ background: 'var(--chip-bg)', color: 'var(--accent-text)' }}>
                      {dmTestResult}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={dmApiBase}
                    onChange={(e) => setDmApiBase(e.target.value)}
                    placeholder="留空则使用内置多平台直连弹幕源..."
                    className="cinema-input flex-1 font-mono text-[12px]"
                  />
                  <button
                    type="button"
                    onClick={() => void patchSave({ danmaku: { apiBase: dmApiBase.trim() } }, '已保存弹幕 API')}
                    className="frosted-btn h-8 px-3.5 rounded-full text-[12.5px] shrink-0"
                  >
                    保存
                  </button>
                  <button
                    type="button"
                    disabled={testingDm}
                    onClick={() => void handleTestDanmaku()}
                    className="frosted-btn h-8 px-3.5 rounded-full text-[12.5px] shrink-0"
                  >
                    {testingDm ? '测试中...' : '测试连通性'}
                  </button>
                </div>
              </div>

              <div className="settings-row flex-col !items-stretch !gap-2">
                <div className="flex items-center justify-between">
                  <span className="text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                    实时弹幕效果预览
                  </span>
                  <span className="text-[11.5px] font-mono" style={{ color: 'var(--text-muted)' }}>
                    {opacityPct}% · {settings.danmaku.fontSize}px · {settings.danmaku.area}%屏 · 速度 {settings.danmaku.speed}
                  </span>
                </div>
                <div ref={stageRef} className="danmaku-stage" style={{ opacity: settings.danmaku.enabled ? 1 : 0.3 }} />
              </div>

              <div className="settings-row">
                <div className="text-[14px] font-medium">不透明度</div>
                <div className="flex items-center gap-3">
                  <input
                    type="range"
                    min={20}
                    max={100}
                    step={5}
                    value={opacityPct}
                    onChange={(e) => void patchSave({ danmaku: { opacity: Number(e.target.value) / 100 } })}
                    className="cinema-slider w-44 sm:w-52"
                  />
                  <span className="w-12 text-right font-mono text-[12.5px]" style={{ color: 'var(--text-secondary)' }}>
                    {opacityPct}%
                  </span>
                </div>
              </div>

              <div className="settings-row">
                <div className="text-[14px] font-medium">字号</div>
                <div className="flex items-center gap-3">
                  <input
                    type="range"
                    min={16}
                    max={36}
                    step={1}
                    value={settings.danmaku.fontSize}
                    onChange={(e) => void patchSave({ danmaku: { fontSize: Number(e.target.value) } })}
                    className="cinema-slider w-44 sm:w-52"
                  />
                  <span className="w-12 text-right font-mono text-[12.5px]" style={{ color: 'var(--text-secondary)' }}>
                    {settings.danmaku.fontSize}px
                  </span>
                </div>
              </div>

              <div className="settings-row">
                <div className="text-[14px] font-medium">显示区域</div>
                <div className="flex items-center gap-3">
                  <input
                    type="range"
                    min={25}
                    max={100}
                    step={25}
                    value={settings.danmaku.area}
                    onChange={(e) => void patchSave({ danmaku: { area: Number(e.target.value) } })}
                    className="cinema-slider w-44 sm:w-52"
                  />
                  <span className="w-14 text-right font-mono text-[12.5px]" style={{ color: 'var(--text-secondary)' }}>
                    {settings.danmaku.area}%
                  </span>
                </div>
              </div>

              <div className="settings-row">
                <div className="text-[14px] font-medium">滚动速度</div>
                <div className="flex items-center gap-3">
                  <input
                    type="range"
                    min={3}
                    max={12}
                    step={1}
                    value={settings.danmaku.speed}
                    onChange={(e) => void patchSave({ danmaku: { speed: Number(e.target.value) } })}
                    className="cinema-slider w-44 sm:w-52"
                  />
                  <span className="w-12 text-right font-mono text-[12.5px]" style={{ color: 'var(--text-secondary)' }}>
                    {settings.danmaku.speed}
                  </span>
                </div>
              </div>

              <div className="settings-row">
                <div>
                  <div className="text-[14px] font-medium">防重叠</div>
                  <div className="text-[12px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                    高密度弹幕时自动避让重叠轨道
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.danmaku.antiOverlap}
                  onClick={() => void patchSave({ danmaku: { antiOverlap: !settings.danmaku.antiOverlap } })}
                  className="apple-switch"
                >
                  <span className="knob" />
                </button>
              </div>
            </div>
          </section>

          {/* 4. 网盘缓存 */}
          <section id="set-cloud" className="scroll-mt-6">
            <h2 className="text-[12.5px] font-semibold tracking-wider uppercase px-1.5 mb-2.5" style={{ color: 'var(--text-secondary)' }}>
              网盘缓存
            </h2>
            <div className="settings-card">
              <div className="settings-row">
                <div>
                  <div className="text-[14px] font-medium">临时转存目录名</div>
                  <div className="text-[12px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                    网盘按需转存时在根目录创建的缓存目录
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={cacheDirName}
                    onChange={(e) => setCacheDirName(e.target.value)}
                    className="cinema-input w-44 font-mono text-[12.5px]"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      void patchSave({ netdisk: { cacheDirName: cacheDirName.trim() || 'TVBoxDesktop_Cache' } }, '已保存转存目录名')
                    }
                    className="frosted-btn h-8 px-3.5 rounded-full text-[12.5px] shrink-0"
                  >
                    保存
                  </button>
                </div>
              </div>

              <div className="settings-row">
                <div>
                  <div className="text-[14px] font-medium">最大缓存文件数上限</div>
                  <div className="text-[12px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                    超出上限自动按先进先出清理最早转存文件
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <input
                    type="range"
                    min={1}
                    max={30}
                    step={1}
                    value={settings.netdisk.maxCacheFiles}
                    onChange={(e) => void patchSave({ netdisk: { maxCacheFiles: Number(e.target.value) } })}
                    className="cinema-slider w-36"
                  />
                  <span className="w-12 text-right font-mono text-[12.5px]" style={{ color: 'var(--text-secondary)' }}>
                    {settings.netdisk.maxCacheFiles} 个
                  </span>
                </div>
              </div>

              <div className="settings-row">
                <div>
                  <div className="text-[14px] font-medium">退出时自动清理</div>
                  <div className="text-[12px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                    关闭软件时自动回收临时转存缓存
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.netdisk.cleanOnQuit}
                  onClick={() => void patchSave({ netdisk: { cleanOnQuit: !settings.netdisk.cleanOnQuit } })}
                  className="apple-switch"
                >
                  <span className="knob" />
                </button>
              </div>

              <div className="settings-row">
                <div>
                  <div className="text-[14px] font-medium">内嵌播放优先转码流</div>
                  <div className="text-[12px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                    默认优先播放多连接加速的原画直链并在解码失败时自动回退转码流；开启后改为优先尝试转码流
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.netdisk.preferTranscodeEmbedded}
                  onClick={() =>
                    void patchSave({ netdisk: { preferTranscodeEmbedded: !settings.netdisk.preferTranscodeEmbedded } })
                  }
                  className="apple-switch"
                >
                  <span className="knob" />
                </button>
              </div>
            </div>
          </section>

          {/* 5. 网络 */}
          <section id="set-network" className="scroll-mt-6">
            <h2 className="text-[12.5px] font-semibold tracking-wider uppercase px-1.5 mb-2.5" style={{ color: 'var(--text-secondary)' }}>
              网络
            </h2>
            <div className="settings-card">
              <div className="settings-row">
                <div>
                  <div className="text-[14px] font-medium">聚合搜索并发数</div>
                  <div className="text-[12px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                    同时请求的影视源站点数量，过高可能触发部分站点限流
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <input
                    type="range"
                    min={2}
                    max={16}
                    step={1}
                    value={settings.concurrency}
                    onChange={(e) => void patchSave({ concurrency: Number(e.target.value) })}
                    className="cinema-slider w-40 sm:w-48"
                  />
                  <span className="w-10 text-right font-mono text-[12.5px]" style={{ color: 'var(--text-secondary)' }}>
                    {settings.concurrency}
                  </span>
                </div>
              </div>

              <div className="settings-row">
                <div>
                  <div className="text-[14px] font-medium">单站请求超时</div>
                  <div className="text-[12px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                    搜索与解析单个站点时的最长等待秒数
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <input
                    type="range"
                    min={5}
                    max={30}
                    step={1}
                    value={settings.timeout}
                    onChange={(e) => void patchSave({ timeout: Number(e.target.value) })}
                    className="cinema-slider w-40 sm:w-48"
                  />
                  <span className="w-10 text-right font-mono text-[12.5px]" style={{ color: 'var(--text-secondary)' }}>
                    {settings.timeout}s
                  </span>
                </div>
              </div>

              <div className="settings-row flex-col !items-stretch !gap-2">
                <div>
                  <div className="text-[14px] font-medium">User-Agent</div>
                  <div className="text-[12px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                    请求影视源与播放流时发送的默认客户端标识
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={userAgent}
                    onChange={(e) => setUserAgent(e.target.value)}
                    className="cinema-input flex-1 font-mono text-[12px]"
                  />
                  <button
                    type="button"
                    onClick={() => void patchSave({ userAgent: userAgent.trim() }, '已保存 User-Agent')}
                    className="frosted-btn h-8 px-3.5 rounded-full text-[12.5px] shrink-0"
                  >
                    保存
                  </button>
                </div>
              </div>
            </div>
          </section>

          {/* 6. 关于 */}
          <section id="set-about" className="scroll-mt-6">
            <h2 className="text-[12.5px] font-semibold tracking-wider uppercase px-1.5 mb-2.5" style={{ color: 'var(--text-secondary)' }}>
              关于
            </h2>
            <div className="settings-card">
              <div className="settings-row">
                <div className="min-w-0 flex-1">
                  <div className="text-[14px] font-medium">便携数据目录</div>
                  <div className="text-[12px] font-mono truncate mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                    {appInfo?.data_dir || './data'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    const dir = appInfo?.data_dir || './data';
                    try {
                      await navigator.clipboard.writeText(dir);
                      showToast('已复制便携数据目录路径');
                    } catch (err) {
                      showToast(`复制失败：${String(err)}`);
                    }
                  }}
                  className="frosted-btn h-8 px-3.5 rounded-full text-[12.5px] shrink-0"
                >
                  复制路径
                </button>
              </div>

              <div className="settings-row">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-[15px] font-semibold">TVBox Desktop</span>
                    <span
                      className="px-2 py-0.5 rounded-md font-mono text-[11px]"
                      style={{ background: 'var(--chip-bg)', color: 'var(--text-secondary)' }}
                    >
                      v{appInfo?.version || '2.0.0'} ({appInfo?.arch || 'x86_64'})
                    </span>
                  </div>
                  <div className="text-[12px] mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                    Rust + Tauri 2 现代影院级桌面影视客户端 · 所有数据与凭证均保存在本地便携目录
                  </div>
                </div>
              </div>
            </div>
          </section>
        </div>
      </div>
    </main>
  );
}
