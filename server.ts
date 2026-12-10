/**
 * Server chuẩn cho Vua Chính Tả — Đấu Trường Tiếng Việt 1 vs 2 (LIVE-CHINHTA-TIKTOK · Port 4016)
 * Đồng nhất hệ sinh thái LIVE-CHUVIET, LIVE-TRANGNGUYEN & LIVE-PHO:
 * - Kết nối trực tiếp TikTok LIVE (tiktok-live-connector) + tự kết nối lại
 * - SSE /api/tiktok/events + đồng bộ ảnh chụp màn hình game /api/game/state
 * - Đồng bộ âm thanh thời gian thực Admin <-> Stage: /api/audio
 * - Tắt Server & giải phóng hoàn toàn Port 4016: /api/server/shutdown
 * - Giọng đọc VieNeu-TTS AI (Adam bựa / đa giọng) + Microsoft Edge Neural + Google TTS
 */
import express from 'express';
import dotenv from 'dotenv';
import crypto from 'crypto';
import os from 'os';
import path from 'path';
import fs from 'fs';
import { spawn, execFileSync, type ChildProcessByStdio } from 'child_process';
import type { Readable, Writable } from 'stream';
import { fileURLToPath } from 'url';
import { TikTokLiveConnection, WebcastEvent, ControlEvent } from 'tiktok-live-connector';
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';
import {
  extractTikTokAvatarUrl,
  extractTikTokGiftMeta,
  extractTikTokLikeCounts,
  extractTikTokNickname,
  extractTikTokUserId,
  extractTikTokViewerCount,
  isAllowedTikTokAvatarHost,
} from './src/live/tiktokUserExtractor.ts';
import { APP_CODE, createCommunityLicenseManager } from './src/server/communityLicense.ts';

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 4016;
const APP_VERSION = '1.1.0';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', 'lvh.me']);
const hostOk = (h?: string) => {
  if (!h) return false;
  const clean = h.replace(/:\d+$/, '').toLowerCase();
  return LOCAL_HOSTS.has(clean) || clean.endsWith('.lvh.me');
};
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (!hostOk(req.headers.host) || (origin && origin !== 'null' && !hostOk(origin.replace(/^https?:\/\//, '')))) return res.status(403).end();
  next();
});

app.use(express.json());

const DATA_DIR = path.join(__dirname, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

// ---------- Cổng Kích Hoạt SĐT Zalo Bản Cộng Đồng Vĩnh Viễn (0đ) ----------
const communityLicense = createCommunityLicenseManager(DATA_DIR);

app.get('/api/community/status', (_req, res) => {
  res.json(communityLicense.getStatusPayload());
});

app.post('/api/community/activate', async (req, res) => {
  try {
    const phone = typeof req.body?.phone === 'string' ? req.body.phone : '';
    const tiktok = typeof req.body?.tiktok === 'string' ? req.body.tiktok : '';
    const result = await communityLicense.activateWithPhone(phone, tiktok);
    if (!result.ok) {
      return res.status(400).json(result);
    }
    return res.json(result);
  } catch (err) {
    return res.status(500).json({ ok: false, error: (err as Error).message || 'Lỗi kích hoạt bản cộng đồng.' });
  }
});

// Quy tắc chặn route an toàn tuyệt đối cho sóng LIVE:
// - CHỈ redirect 302 -> /activate khi truy cập Bàn Điều Khiển Admin (/) mà chưa kích hoạt.
// - KHÔNG BAO GIỜ chặn route sân khấu (/?view=stage, /stage), /activate, /api/*, /assets/*, /huong-dan.
app.use((req, res, next) => {
  if (req.method === 'GET' && req.path === '/') {
    const viewParam = String(req.query.view || '').trim().toLowerCase();
    if (viewParam !== 'stage' && !communityLicense.isActivated()) {
      return res.redirect(302, '/activate');
    }
  }
  next();
});

app.use('/assets', express.static(path.join(__dirname, 'public', 'assets')));

interface LiveStats {
  isConnected: boolean;
  isConnecting: boolean;
  username: string;
  roomId: string;
  viewerCount: number;
  totalLikes: number;
  error?: string;
}

const emptyStats = (): LiveStats => ({
  isConnected: false,
  isConnecting: false,
  username: '',
  roomId: '',
  viewerCount: 0,
  totalLikes: 0,
  error: '',
});

let liveStats = emptyStats();
let sseClients: express.Response[] = [];
let stageIds: string[] = [];
const announceSpeaker = () => broadcast('speaker', { id: stageIds[stageIds.length - 1] ?? null, count: stageIds.length });
let activeConn: InstanceType<typeof TikTokLiveConnection> | null = null;
let lastRateControl: { action: string; text: string } | null = null;
let lastNameControl: { action: string; text: string } | null = null;
let latestGameState: unknown = null;

const SETTINGS_FILE = path.join(__dirname, 'settings.json');
let wantUser = '';

const clamp01 = (v: unknown, fb: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : fb;
};

interface SettingsData {
  channelName?: string;
  tiktokUser?: string;
  tieuDe?: string;
  tenMc?: string;
  thoiGianVong?: [number, number, number, number];
  thoiGianMoDapAn?: number;
  vieneuVoice?: string;
  edgeVoice?: string;
  masterEnabled?: boolean;
  musicEnabled?: boolean;
  voiceEnabled?: boolean;
  musicVolume?: number;
  sfxVolume?: number;
  voiceVolume?: number;
}

let settings: SettingsData = {};
try {
  settings = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
  if (typeof settings.channelName === 'string' && settings.channelName.trim()) {
    lastNameControl = { action: 'setName', text: settings.channelName.trim() };
  }
  if (typeof settings.tiktokUser === 'string') wantUser = settings.tiktokUser;
} catch {
  // Dùng mặc định
}

const saveSettings = (patch: Partial<SettingsData>) => {
  settings = { ...settings, ...patch };
  try {
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2));
  } catch (err) {
    console.error('Không lưu được settings.json:', err);
  }
};

const chuanHoaThoiGian = (raw?: unknown): [number, number, number, number] => {
  const def: [number, number, number, number] = [18, 20, 22, 25];
  if (!Array.isArray(raw) || raw.length < 4) return def;
  return [0, 1, 2, 3].map((i) => {
    const n = Math.round(Number(raw[i]));
    return Number.isFinite(n) ? Math.min(300, Math.max(5, n)) : def[i];
  }) as [number, number, number, number];
};

const chuanHoaThoiGianMoDapAn = (raw?: unknown): number => {
  const n = Math.round(Number(raw));
  return Number.isFinite(n) ? Math.min(30, Math.max(3, n)) : 4;
};

const caiDat = () => ({
  tieuDe: settings.tieuDe || 'VUA CHÍNH TẢ',
  tenMc: settings.tenMc || 'Học Giả Quốc Ngữ',
  channelName: settings.channelName || 'Vua Chính Tả',
  thoiGianVong: chuanHoaThoiGian(settings.thoiGianVong),
  thoiGianMoDapAn: chuanHoaThoiGianMoDapAn(settings.thoiGianMoDapAn),
});

const audioCfg = () => ({
  masterEnabled: settings.masterEnabled !== false,
  musicEnabled: settings.musicEnabled !== false,
  voiceEnabled: settings.voiceEnabled !== false,
  musicVolume: clamp01(settings.musicVolume, 0.16),
  sfxVolume: clamp01(settings.sfxVolume, 0.45),
  voiceVolume: clamp01(settings.voiceVolume, 1.0),
});

function broadcast(eventType: string, data: unknown) {
  const payload = `event: ${eventType}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of sseClients) {
    try {
      client.write(payload);
    } catch {
      // Đã đóng
    }
  }
}

app.get('/api/tiktok/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();
  res.write(`event: status\ndata: ${JSON.stringify(liveStats)}\n\n`);
  res.write(`event: caiDat\ndata: ${JSON.stringify(caiDat())}\n\n`);
  res.write(`event: audioCfg\ndata: ${JSON.stringify(audioCfg())}\n\n`);
  res.write(`event: vieneu\ndata: ${JSON.stringify(getVieneuStatus())}\n\n`);
  if (latestGameState) res.write(`event: gamestate\ndata: ${JSON.stringify(latestGameState)}\n\n`);
  if (lastRateControl) res.write(`event: control\ndata: ${JSON.stringify(lastRateControl)}\n\n`);
  if (lastNameControl) res.write(`event: control\ndata: ${JSON.stringify(lastNameControl)}\n\n`);
  sseClients.push(res);

  const stageId = typeof req.query.stage === 'string' ? req.query.stage.slice(0, 40) : '';
  if (stageId) {
    stageIds = [...stageIds.filter((x) => x !== stageId), stageId];
    announceSpeaker();
  } else {
    res.write(`event: speaker\ndata: ${JSON.stringify({ id: stageIds[stageIds.length - 1] ?? null, count: stageIds.length })}\n\n`);
  }

  const heartbeat = setInterval(() => {
    try {
      res.write(': keep-alive\n\n');
    } catch {
      clearInterval(heartbeat);
    }
  }, 20000);

  req.on('close', () => {
    clearInterval(heartbeat);
    sseClients = sseClients.filter((c) => c !== res);
    if (stageId) {
      stageIds = stageIds.filter((x) => x !== stageId);
      announceSpeaker();
    }
  });
});

app.get('/api/tiktok/status', (_req, res) => res.json({ success: true, data: liveStats }));

const avatarCache = new Map<string, { buf: Buffer; mime: string; ts: number }>();
app.get('/api/avatar-proxy', async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  const rawUrl = String(req.query.url || '').trim();
  if (!isAllowedTikTokAvatarHost(rawUrl)) return res.status(204).end();
  const hit = avatarCache.get(rawUrl);
  if (hit && Date.now() - hit.ts < 30 * 60_000) {
    res.setHeader('Content-Type', hit.mime);
    res.setHeader('Cache-Control', 'public, max-age=1800');
    return res.send(hit.buf);
  }
  try {
    const upstream = await fetch(rawUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
        Accept: 'image/webp,image/avif,image/apng,image/*,*/*;q=0.8',
        Referer: 'https://www.tiktok.com/',
      },
      signal: AbortSignal.timeout(3500),
    });
    if (!upstream.ok) return res.status(204).end();
    const mime = upstream.headers.get('Content-Type') || 'image/jpeg';
    if (!mime.startsWith('image/')) return res.status(204).end();
    const buf = Buffer.from(await upstream.arrayBuffer());
    avatarCache.set(rawUrl, { buf, mime, ts: Date.now() });
    if (avatarCache.size > 220) avatarCache.delete(avatarCache.keys().next().value!);
    res.setHeader('Content-Type', mime);
    res.setHeader('Cache-Control', 'public, max-age=1800');
    return res.send(buf);
  } catch {
    return res.status(204).end();
  }
});

const userOf = (data: any) => extractTikTokUserId(data);
const nickOf = (data: any) => extractTikTokNickname(data, 'Bạn');
const avatarOf = (data: any) => extractTikTokAvatarUrl(data, true);

let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectTries = 0;
function scheduleReconnect(why: string) {
  if (!wantUser || reconnectTimer) return;
  const delay = Math.min(120_000, 15_000 * 2 ** reconnectTries);
  reconnectTries++;
  liveStats = { ...liveStats, isConnected: false, isConnecting: false, error: `${why}. Tự kết nối lại sau ${delay / 1000} giây` };
  broadcast('status', liveStats);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectTikTok(wantUser).catch((err) => scheduleReconnect(`Chưa kết nối lại được (${err instanceof Error ? err.message : err})`));
  }, delay);
}
const stopReconnect = () => {
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = null;
  reconnectTries = 0;
};

app.post('/api/tiktok/connect', async (req, res) => {
  const cleanUser = String(req.body?.username || '').replace(/^@/, '').trim();
  if (!cleanUser) return res.status(400).json({ success: false, error: 'Chưa nhập username TikTok' });
  stopReconnect();
  wantUser = cleanUser;
  saveSettings({ tiktokUser: cleanUser });
  try {
    const state = await connectTikTok(cleanUser);
    return res.json({ success: true, roomId: state?.roomId });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    scheduleReconnect(`Không kết nối được: ${msg}`);
    return res.status(400).json({
      success: false,
      error: `Không kết nối được @${cleanUser}: ${msg}. Tài khoản phải đang LIVE trên TikTok. Server sẽ tự thử lại.`,
    });
  }
});

async function connectTikTok(cleanUser: string) {
  if (activeConn) {
    try { activeConn.disconnect(); } catch {}
    activeConn = null;
  }
  liveStats = { ...emptyStats(), isConnecting: true, username: cleanUser };
  broadcast('status', liveStats);

  const conn = new TikTokLiveConnection(cleanUser, {
    processInitialData: true,
    enableExtendedGiftInfo: false,
  });

  conn.on(ControlEvent.CONNECTED, (state: { roomId?: string }) => {
    liveStats = { ...liveStats, isConnected: true, isConnecting: false, roomId: state?.roomId || '', error: '' };
    broadcast('status', liveStats);
    reconnectTries = 0;
  });

  conn.on(ControlEvent.DISCONNECTED, () => {
    if (activeConn !== conn) return;
    liveStats = { ...liveStats, isConnected: false, isConnecting: false };
    broadcast('status', liveStats);
    scheduleReconnect('Mất kết nối TikTok');
  });

  conn.on(WebcastEvent.STREAM_END, () => {
    if (activeConn !== conn) return;
    liveStats = { ...liveStats, isConnected: false, isConnecting: false, error: 'Phiên live đã kết thúc' };
    broadcast('status', liveStats);
    scheduleReconnect('Phiên live đã kết thúc');
  });

  conn.on(WebcastEvent.CHAT, (data: any) => {
    const rawCreate = Number(data?.common?.createTime) || 0;
    const createTime = rawCreate > 0 && rawCreate < 1e11 ? rawCreate * 1000 : (rawCreate || Date.now());
    broadcast('chat', {
      username: userOf(data),
      nickname: nickOf(data),
      comment: data?.content || data?.comment || '',
      avatar: avatarOf(data),
      timestamp: Date.now(),
      createTime,
    });
  });

  const streakCounts = new Map<string, number>();
  conn.on(WebcastEvent.GIFT, (data: any) => {
    const username = userOf(data);
    const meta = extractTikTokGiftMeta(data);
    const key = `${username}_${meta.giftId}`;
    const delta = meta.repeatCount - (streakCounts.get(key) || 0);
    if (meta.isStreakable && !meta.repeatEnd) streakCounts.set(key, meta.repeatCount);
    else streakCounts.delete(key);
    if (delta <= 0) return;

    broadcast('gift', {
      username,
      nickname: nickOf(data),
      giftName: meta.giftName,
      giftId: meta.giftId,
      diamondCount: meta.diamondCount,
      repeatCount: delta,
      avatar: avatarOf(data),
      timestamp: Date.now(),
    });
  });

  conn.on(WebcastEvent.MEMBER, (data: any) => {
    broadcast('member', { username: userOf(data), nickname: nickOf(data), avatar: avatarOf(data), timestamp: Date.now() });
  });
  conn.on(WebcastEvent.FOLLOW, (data: any) => {
    broadcast('follow', { username: userOf(data), nickname: nickOf(data), avatar: avatarOf(data), timestamp: Date.now() });
  });
  conn.on(WebcastEvent.SHARE, (data: any) => {
    broadcast('share', { username: userOf(data), nickname: nickOf(data), avatar: avatarOf(data), timestamp: Date.now() });
  });
  conn.on(WebcastEvent.ROOM_USER, (data: any) => {
    const viewerCount = extractTikTokViewerCount(data);
    if (viewerCount !== null) {
      liveStats.viewerCount = viewerCount;
      broadcast('roomUser', { viewerCount });
    }
  });
  conn.on(WebcastEvent.LIKE, (data: any) => {
    const { likeCount, totalLikes } = extractTikTokLikeCounts(data, liveStats.totalLikes);
    liveStats.totalLikes = totalLikes;
    broadcast('like', {
      username: userOf(data),
      nickname: nickOf(data),
      likeCount,
      totalLikes: liveStats.totalLikes,
    });
  });
  conn.on(ControlEvent.ERROR, (err: unknown) => {
    liveStats.error = err instanceof Error ? err.message : String(err);
    broadcast('status', liveStats);
  });

  activeConn = conn;
  try {
    const live = await conn.fetchIsLive().catch(() => true);
    if (!live) throw new Error('TikTok báo tài khoản này CHƯA LIVE. Bấm Phát trực tiếp trong LIVE Studio trước rồi mới kết nối');
    return await Promise.race([
      conn.connect(),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('quá 30 giây không vào được phòng live')), 30_000)),
    ]);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    liveStats = { ...liveStats, isConnected: false, isConnecting: false, error: msg };
    broadcast('status', liveStats);
    if (activeConn === conn) {
      try { conn.disconnect(); } catch {}
      activeConn = null;
    }
    throw err;
  }
}

app.post('/api/tiktok/disconnect', (_req, res) => {
  stopReconnect();
  wantUser = '';
  saveSettings({ tiktokUser: '' });
  try { activeConn?.disconnect(); } catch {}
  activeConn = null;
  liveStats = emptyStats();
  broadcast('status', liveStats);
  res.json({ success: true });
});

// ---------- Tắt Server & giải phóng Port 4016 ----------
let httpServer: ReturnType<typeof app.listen> | null = null;
app.post('/api/server/shutdown', (_req, res) => {
  stopReconnect();
  wantUser = '';
  try { activeConn?.disconnect(); } catch {}
  activeConn = null;
  broadcast('shutdown', { port: PORT });
  res.json({ success: true, port: PORT, message: `Đã tắt Server và giải phóng hoàn toàn cổng ${PORT}` });
  setTimeout(() => {
    for (const c of sseClients) {
      try { c.end(); } catch {}
    }
    sseClients = [];
    cleanupWorker();
    try { (httpServer as any)?.closeAllConnections?.(); } catch {}
    httpServer?.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 300).unref();
  }, 180);
});

// ---------- Đồng bộ âm thanh Admin <-> Stage ----------
app.get('/api/audio', (_req, res) => res.json(audioCfg()));
app.post('/api/audio', (req, res) => {
  const body = req.body || {};
  const patch: Partial<SettingsData> = {};
  for (const k of ['masterEnabled', 'musicEnabled', 'voiceEnabled'] as const) {
    if (body[k] !== undefined) patch[k] = Boolean(body[k]);
  }
  if (body.musicVolume !== undefined) patch.musicVolume = clamp01(body.musicVolume, 0.16);
  if (body.sfxVolume !== undefined) patch.sfxVolume = clamp01(body.sfxVolume, 0.45);
  if (body.voiceVolume !== undefined) patch.voiceVolume = clamp01(body.voiceVolume, 1.0);
  saveSettings(patch);
  const next = audioCfg();
  broadcast('audioCfg', next);
  res.json({ success: true, ...next });
});

// ---------- Lệnh điều khiển ----------
const CONTROL_ACTIONS = ['speak', 'setRate', 'reset', 'setName', 'custom'];
app.post('/api/control', (req, res) => {
  const { action, text } = req.body || {};
  if (!CONTROL_ACTIONS.includes(action)) return res.status(400).json({ success: false, error: 'Lệnh không hợp lệ' });
  if (action === 'speak' && (typeof text !== 'string' || !text.trim())) {
    return res.status(400).json({ success: false, error: 'Chưa nhập nội dung cần đọc' });
  }
  const payload = { action, text: typeof text === 'string' ? text.trim().slice(0, 1000) : undefined };
  if (action === 'setRate' && payload.text) lastRateControl = { action, text: payload.text };
  if (action === 'setName') {
    const name = (payload.text || '').replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 40);
    if (!name) return res.status(400).json({ success: false, error: 'Chưa nhập tên kênh' });
    payload.text = name;
    lastNameControl = { action, text: name };
    saveSettings({ channelName: name });
    broadcast('caiDat', caiDat());
  }
  broadcast('control', payload);
  res.json({ success: true, pages: sseClients.length });
});

// ---------- Giả lập sự kiện ----------
const TEST_EVENTS = ['chat', 'gift', 'member', 'follow', 'share', 'like'];
app.post('/api/test/emit', (req, res) => {
  const { type, data } = req.body || {};
  if (!TEST_EVENTS.includes(type)) return res.status(400).json({ success: false, error: 'Loại sự kiện không hợp lệ' });
  const event = { timestamp: Date.now(), avatar: '', ...(data || {}) };
  if (type === 'like') {
    liveStats.totalLikes += Number(event.likeCount) || 1;
    event.totalLikes = liveStats.totalLikes;
  }
  broadcast(type, event);
  res.json({ success: true });
});

// ---------- Cài đặt hiển thị & Dữ liệu ván đấu ----------
app.get('/api/cai-dat', (_req, res) => res.json(caiDat()));
app.post('/api/cai-dat', (req, res) => {
  const sach = (x: unknown) => (typeof x === 'string' ? x.replace(/\s+/g, ' ').trim().slice(0, 34) : undefined);
  const tieuDe = sach(req.body?.tieuDe);
  const tenMc = sach(req.body?.tenMc);
  const thoiGianVong = Array.isArray(req.body?.thoiGianVong) ? chuanHoaThoiGian(req.body.thoiGianVong) : undefined;
  const thoiGianMoDapAn = req.body?.thoiGianMoDapAn !== undefined ? chuanHoaThoiGianMoDapAn(req.body.thoiGianMoDapAn) : undefined;
  saveSettings({
    ...(tieuDe !== undefined && { tieuDe }),
    ...(tenMc !== undefined && { tenMc }),
    ...(thoiGianVong !== undefined && { thoiGianVong }),
    ...(thoiGianMoDapAn !== undefined && { thoiGianMoDapAn }),
  });
  broadcast('caiDat', caiDat());
  res.json({ success: true, ...caiDat() });
});

app.post('/api/game/state', (req, res) => {
  latestGameState = req.body || {};
  broadcast('gamestate', latestGameState);
  res.json({ success: true });
});

const USED_FILE = path.join(__dirname, 'data', 'da-hoi.json');
app.get('/api/da-hoi', (_req, res) => {
  try {
    res.json(JSON.parse(fs.readFileSync(USED_FILE, 'utf8')));
  } catch {
    res.json({});
  }
});
app.post('/api/da-hoi', (req, res) => {
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return res.status(400).json({ success: false });
  const clean: Record<string, number> = {};
  for (const [k, v] of Object.entries(body)) if (typeof v === 'number' && k.length < 300) clean[k] = v;
  try {
    fs.mkdirSync(path.dirname(USED_FILE), { recursive: true });
    fs.writeFileSync(USED_FILE, JSON.stringify(clean));
    res.json({ success: true });
  } catch {
    res.status(500).json({ success: false });
  }
});

const TUAN_FILE = path.join(__dirname, 'data', 'bang-tuan.json');
type BangTuan = { tuan: string; ds: Record<string, { name: string; avatar: string; diem: number; van: number }> };
function tuanNay(d = new Date()) {
  const t = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  t.setDate(t.getDate() - ((t.getDay() + 6) % 7));
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
}
function docTuan(): BangTuan {
  try {
    const b = JSON.parse(fs.readFileSync(TUAN_FILE, 'utf8')) as BangTuan;
    if (b.tuan === tuanNay() && b.ds) return b;
  } catch {}
  return { tuan: tuanNay(), ds: {} };
}
const topTuan = (b: BangTuan, n = 10) =>
  Object.entries(b.ds)
    .sort((a, c) => c[1].diem - a[1].diem)
    .slice(0, n)
    .map(([id, x]) => ({ id, name: x.name, avatar: x.avatar, diem: x.diem }));

app.get('/api/bang-tuan', (_req, res) => res.json({ top: topTuan(docTuan()) }));
app.post('/api/bang-tuan', (req, res) => {
  const ds = Array.isArray(req.body?.ds) ? req.body.ds.slice(0, 2000) : null;
  if (!ds) return res.status(400).json({ success: false });
  const b = docTuan();
  for (const x of ds) {
    const id = typeof x?.id === 'string' ? x.id.slice(0, 100) : '';
    const diem = Number(x?.diem);
    if (!id || !Number.isFinite(diem) || diem <= 0 || diem > 30_000) continue;
    const cu = b.ds[id] ?? { name: '', avatar: '', diem: 0, van: 0 };
    b.ds[id] = {
      name: String(x.name ?? cu.name).slice(0, 60),
      avatar: typeof x.avatar === 'string' && x.avatar.startsWith('https://') ? x.avatar.slice(0, 500) : cu.avatar,
      diem: cu.diem + Math.round(diem),
      van: cu.van + 1,
    };
  }
  try {
    fs.mkdirSync(path.dirname(TUAN_FILE), { recursive: true });
    fs.writeFileSync(TUAN_FILE, JSON.stringify(b));
  } catch {}
  res.json({ top: topTuan(b) });
});

// ---------- Giọng đọc (VieNeu AI v3 Turbo + Microsoft Edge Neural + Google TTS) ----------
const escapeXml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Làm sạch văn bản trước khi đưa vào bộ tổng hợp giọng đọc tiếng Việt:
 * - Loại bỏ chữ Hán tự trong ngoặc (VD: "(燦爛: «xán» là sáng sủa)" -> "(xán là sáng sủa)", "(婦)" -> "")
 *   để bộ âm vị VieNeu / Edge TTS không bị ngắt câu giữa chừng khi gặp ký tự CJK.
 * - Chuẩn hóa các ký hiệu « », ×2, 1/2, A/B thành từ đọc tự nhiên.
 */
function sanitizeTextForTts(raw: string): string {
  return raw
    .replace(/\[[^\]]*\]\s*/g, '')
    .replace(/[\u3400-\u9FBF\uF900-\uFAFF]+/g, '')
    .replace(/\(\s*[:;,-]?\s*\)/g, '')
    .replace(/\(\s*[:;,-]+\s*/g, '(')
    .replace(/[«»“”"]/g, ' ')
    .replace(/×\s*2\b/gi, ' nhân đôi ')
    .replace(/\b1\s*\/\s*2\b/g, '1 hoặc 2')
    .replace(/\bA\s*\/\s*B\b/g, 'A hoặc B')
    .replace(/\s+/g, ' ')
    .trim();
}
function splitText(text: string, max = 190): string[] {
  const chunks: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    const win = rest.slice(0, max + 1);
    let cut = Math.max(win.lastIndexOf('. '), win.lastIndexOf('! '), win.lastIndexOf('? '));
    if (cut < max / 2) cut = Math.max(win.lastIndexOf(', '), win.lastIndexOf('; '));
    if (cut < max / 2) cut = win.lastIndexOf(' ');
    if (cut <= 0) cut = max - 1;
    chunks.push(rest.slice(0, cut + 1).trim());
    rest = rest.slice(cut + 1).trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

async function edgeTts(text: string, rate: number, voiceId = 'vi-VN-NamMinhNeural'): Promise<Buffer> {
  const tts = new MsEdgeTTS();
  try {
    await tts.setMetadata(voiceId, OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3);
    const pitch = voiceId.includes('HoaiMy') ? '+2%' : '-3%';
    const { audioStream } = tts.toStream(escapeXml(text), { rate: `${Math.round((rate - 1) * 100)}%`, pitch });
    const chunks: Buffer[] = [];
    const read = (async () => {
      for await (const c of audioStream) chunks.push(c as Buffer);
    })();
    await Promise.race([read, new Promise((_, reject) => setTimeout(() => reject(new Error('Edge TTS timeout')), 18_000))]);
    if (chunks.length === 0) throw new Error('Edge TTS empty');
    return Buffer.concat(chunks);
  } finally {
    tts.close();
  }
}

async function googleTts(text: string): Promise<Buffer> {
  const parts: Buffer[] = [];
  for (const chunk of splitText(text)) {
    const url = `https://translate.googleapis.com/translate_tts?ie=UTF-8&tl=vi&client=tw-ob&q=${encodeURIComponent(chunk)}`;
    const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
    if (!r.ok) throw new Error(`Google TTS HTTP ${r.status}`);
    parts.push(Buffer.from(await r.arrayBuffer()));
  }
  return Buffer.concat(parts);
}

const ttsCache = new Map<string, Buffer>();
interface VieneuVoiceInfo { id: string; name: string; description: string; gender: string; }
interface VieneuJob {
  id: number;
  text: string;
  voice: string;
  res: express.Response;
  parts: Buffer[];
  timer: ReturnType<typeof setTimeout>;
  resolve: (ok: boolean) => void;
}

let activeVieneuVoice = settings.vieneuVoice !== undefined ? settings.vieneuVoice : (process.env.VIENEU_VOICE ?? 'Adam bựa');
let activeEdgeVoice = settings.edgeVoice || 'vi-VN-NamMinhNeural';
let vieneuState: 'loading' | 'ready' | 'unavailable' = 'loading';
let vieneuVoices: VieneuVoiceInfo[] = [];
const vieneuCache = new Map<string, Buffer>();
let vieneuProc: ChildProcessByStdio<Writable, Readable, null> | null = null;
let nextJobId = 1;
let currentJob: VieneuJob | null = null;
const priorityJobs: VieneuJob[] = [];
const prefetchJobs: VieneuJob[] = [];

const getVieneuStatus = () => ({
  state: vieneuState,
  voice: activeVieneuVoice,
  edgeVoice: activeEdgeVoice,
  voices: vieneuVoices,
});

function pumpVieneuQueue() {
  if (currentJob || vieneuState !== 'ready' || !vieneuProc?.stdin.writable) return;
  while (priorityJobs.length > 0 || prefetchJobs.length > 0) {
    const job = priorityJobs.shift() ?? prefetchJobs.shift()!;
    if (job.res.writableEnded || job.res.destroyed) {
      clearTimeout(job.timer);
      job.resolve(true);
      continue;
    }
    const cacheKey = `${job.voice}|${job.text}`;
    const cached = vieneuCache.get(cacheKey);
    if (cached) {
      clearTimeout(job.timer);
      job.res.setHeader('Content-Type', 'audio/wav');
      job.res.send(cached);
      job.resolve(true);
      continue;
    }
    currentJob = job;
    try {
      vieneuProc.stdin.write(JSON.stringify({ id: job.id, text: job.text, voice: job.voice }) + '\n');
      return;
    } catch {
      clearTimeout(job.timer);
      currentJob = null;
      job.resolve(false);
    }
  }
}

function findVieneuEnv() {
  const dirs = [
    process.env.VIENEU_DIR,
    path.join(__dirname, 'VieNeu-TTS'),
    path.resolve(__dirname, '..', 'LIVE-TRANGNGUYEN', 'VieNeu-TTS'),
  ].filter((x): x is string => Boolean(x));
  for (const d of dirs) {
    const pyExe = path.join(d, '.venv', 'Scripts', 'python.exe');
    const workers = [
      path.join(__dirname, 'tools', 'vieneu-worker.py'),
      path.resolve(d, '..', 'tools', 'vieneu-worker.py'),
    ];
    const workerScript = workers.find((w) => fs.existsSync(w));
    if (fs.existsSync(pyExe) && workerScript) return { vieneuDir: d, pyExe, workerScript };
  }
  return null;
}

function startVieneuWorker() {
  const found = findVieneuEnv();
  if (!found) {
    vieneuState = 'unavailable';
    broadcast('vieneu', getVieneuStatus());
    return;
  }
  vieneuState = 'loading';
  broadcast('vieneu', getVieneuStatus());

  const proc = spawn(found.pyExe, ['-u', found.workerScript], {
    cwd: found.vieneuDir,
    stdio: ['pipe', 'pipe', 'inherit'],
    windowsHide: true,
    env: {
      ...process.env,
      PYTHONIOENCODING: 'utf-8',
      HF_HUB_DISABLE_SYMLINKS_WARNING: '1',
      HF_HUB_OFFLINE: '1',
      VIENEU_PRECISION: process.env.VIENEU_PRECISION || 'int8',
      VIENEU_WATERMARK: '0',
    },
  });
  vieneuProc = proc;

  let rxBuf: Buffer = Buffer.alloc(0);
  proc.stdout.on('data', (chunk: Buffer) => {
    rxBuf = rxBuf.length === 0 ? chunk : Buffer.concat([rxBuf, chunk]);
    while (rxBuf.length >= 9) {
      const frameType = rxBuf.readUInt8(0);
      const reqId = rxBuf.readUInt32BE(1);
      const payloadLen = rxBuf.readUInt32BE(5);
      if (rxBuf.length < 9 + payloadLen) break;
      const payload = rxBuf.subarray(9, 9 + payloadLen);
      rxBuf = rxBuf.subarray(9 + payloadLen);

      if (frameType === 1) {
        try {
          const info = JSON.parse(payload.toString('utf8'));
          vieneuVoices = Array.isArray(info.voices) ? info.voices : [];
        } catch {
          vieneuVoices = [];
        }
        vieneuState = 'ready';
        broadcast('vieneu', getVieneuStatus());
        pumpVieneuQueue();
      } else if (frameType === 2 && currentJob?.id === reqId) {
        currentJob.parts.push(Buffer.from(payload));
      } else if (frameType === 3 && currentJob?.id === reqId) {
        const job = currentJob;
        currentJob = null;
        clearTimeout(job.timer);
        if (job.parts.length > 0) {
          const fullWav = Buffer.concat(job.parts);
          // Ghi chính xác độ dài byte thực tế vào WAV Header (offset 4 và offset 40) thay cho 0xFFFFFFFF
          // giúp trình duyệt phát trọn vẹn từ chữ đầu tới chữ cuối mà không bao giờ bị ngắt giữa các vế câu
          if (fullWav.length >= 44) {
            fullWav.writeUInt32LE(fullWav.length - 8, 4);
            fullWav.writeUInt32LE(fullWav.length - 44, 40);
          }
          vieneuCache.set(`${job.voice}|${job.text}`, fullWav);
          if (vieneuCache.size > 150) vieneuCache.delete(vieneuCache.keys().next().value!);
          if (!job.res.writableEnded && !job.res.destroyed) {
            job.res.setHeader('Content-Type', 'audio/wav');
            job.res.setHeader('Cache-Control', 'public, max-age=86400');
            job.res.send(fullWav);
          }
          job.resolve(true);
        } else {
          job.resolve(false);
        }
        pumpVieneuQueue();
      } else if (frameType === 4 && currentJob?.id === reqId) {
        const job = currentJob;
        currentJob = null;
        clearTimeout(job.timer);
        job.resolve(false);
        pumpVieneuQueue();
      }
    }
  });

  proc.on('exit', () => {
    if (vieneuProc !== proc) return;
    vieneuProc = null;
    if (currentJob) {
      const job = currentJob;
      currentJob = null;
      clearTimeout(job.timer);
      job.resolve(false);
    }
    vieneuState = 'unavailable';
    broadcast('vieneu', getVieneuStatus());
  });
}

const cleanupWorker = () => {
  if (vieneuProc) {
    try { vieneuProc.kill(); } catch {}
    vieneuProc = null;
  }
};
process.on('exit', cleanupWorker);
process.on('SIGINT', () => { cleanupWorker(); process.exit(0); });
process.on('SIGTERM', () => { cleanupWorker(); process.exit(0); });

async function vieneuTts(text: string, res: express.Response, isPrefetch: boolean): Promise<boolean> {
  const voice = activeVieneuVoice;
  if (!voice || voice.startsWith('edge:') || voice.startsWith('google:')) return false;
  const cacheKey = `${voice}|${text}`;
  const cached = vieneuCache.get(cacheKey);
  if (cached) {
    res.setHeader('Content-Type', 'audio/wav');
    res.send(cached);
    return true;
  }
  if (vieneuState === 'unavailable') return false;
  if (vieneuState === 'loading' && !isPrefetch) return false;

  return new Promise<boolean>((resolve) => {
    const id = nextJobId++;
    const timeoutMs = isPrefetch ? 45_000 : 12_000;
    const job: VieneuJob = {
      id, text, voice, res, parts: [], resolve,
      timer: setTimeout(() => {
        const idx1 = priorityJobs.indexOf(job);
        if (idx1 !== -1) priorityJobs.splice(idx1, 1);
        const idx2 = prefetchJobs.indexOf(job);
        if (idx2 !== -1) prefetchJobs.splice(idx2, 1);
        if (currentJob !== job) resolve(false);
      }, timeoutMs),
    };
    if (isPrefetch) prefetchJobs.push(job);
    else priorityJobs.push(job);
    pumpVieneuQueue();
  });
}

app.get('/api/tts/status', (_req, res) => res.json(getVieneuStatus()));
app.post('/api/tts/voice', (req, res) => {
  const v = typeof req.body?.voice === 'string' ? req.body.voice.trim().slice(0, 60) : '';
  if (v.startsWith('edge:')) {
    activeVieneuVoice = '';
    activeEdgeVoice = v.slice(5) || 'vi-VN-NamMinhNeural';
    saveSettings({ vieneuVoice: '', edgeVoice: activeEdgeVoice });
  } else if (v === 'google:vi') {
    activeVieneuVoice = 'google:vi';
    saveSettings({ vieneuVoice: 'google:vi' });
  } else {
    activeVieneuVoice = v;
    saveSettings({ vieneuVoice: v });
  }
  broadcast('vieneu', getVieneuStatus());
  broadcast('control', { action: 'setVoice', text: v || activeEdgeVoice });
  res.json({ success: true, ...getVieneuStatus() });
});

app.get('/api/tts', async (req, res) => {
  try {
    const raw = String(req.query.text || '').trim().slice(0, 1500);
    if (!raw) return res.status(400).send('Thiếu text');
    const text = sanitizeTextForTts(raw);
    if (!text) return res.status(204).end();
    const rate = Math.min(1.5, Math.max(0.5, Number(req.query.rate) || 1));
    const isPrefetch = req.query.prefetch === '1';
    if (activeVieneuVoice && !activeVieneuVoice.startsWith('edge:') && activeVieneuVoice !== 'google:vi') {
      if (await vieneuTts(text, res, isPrefetch)) return;
    }
    const engineKey = activeVieneuVoice === 'google:vi' ? 'google' : activeEdgeVoice;
    const key = `${engineKey}|${rate}|${text}`;
    let audio = ttsCache.get(key);
    if (!audio) {
      if (activeVieneuVoice === 'google:vi') {
        audio = await googleTts(text);
      } else {
        try {
          audio = await edgeTts(text, rate, activeEdgeVoice);
        } catch {
          audio = await googleTts(text);
        }
      }
      ttsCache.set(key, audio);
      if (ttsCache.size > 200) ttsCache.delete(ttsCache.keys().next().value!);
    }
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.send(audio);
  } catch (err) {
    console.error('TTS lỗi:', err);
    res.status(500).json({ error: 'TTS failed' });
  }
});

// ---------- Kiểm tra phiên bản mới & Tự động cập nhật 1-Click Hot-Patch OTA SHA-256 (duongbirken2510/birken-releases) ----------
const DEFAULT_EXE_UPDATE_URL = `https://github.com/duongbirken2510/birken-releases/releases/download/chinhta-v${APP_VERSION}/Vua-Chinh-Ta-Setup-v${APP_VERSION}.exe`;
let updateInfo = {
  checked: false,
  currentVersion: APP_VERSION,
  latestVersion: APP_VERSION,
  hasUpdate: false,
  downloadUrl: DEFAULT_EXE_UPDATE_URL,
  patchUrl: '',
  patchSha256: '',
  releaseNotes: '',
  checkedAt: '',
};
let isDownloadingUpdate = false;

function copyHotPatchSafe(srcDir: string, destDir: string) {
  const skipTopLevel = new Set(['data', 'runtime', 'node_modules', 'settings.json']);
  for (const entry of fs.readdirSync(srcDir)) {
    if (skipTopLevel.has(entry.toLowerCase())) continue;
    const srcPath = path.join(srcDir, entry);
    const destPath = path.join(destDir, entry);
    const st = fs.statSync(srcPath);
    if (st.isDirectory()) {
      fs.mkdirSync(destPath, { recursive: true });
      copyHotPatchSafe(srcPath, destPath);
    } else {
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      try {
        fs.copyFileSync(srcPath, destPath);
      } catch {}
    }
  }
}

function compareVersionStrings(curVer: string, latestVer: string): number {
  const a = String(curVer || '0.0.0').replace(/^v/i, '').trim().split('.').map((n) => parseInt(n, 10) || 0);
  const b = String(latestVer || '0.0.0').replace(/^v/i, '').trim().split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((b[i] || 0) > (a[i] || 0)) return 1;
    if ((b[i] || 0) < (a[i] || 0)) return -1;
  }
  return 0;
}

async function checkAppVersionOnStartupOnce() {
  try {
    const birkenManifestUrl = 'https://raw.githubusercontent.com/duongbirken2510/birken-releases/main/versions.json';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    const resp = await fetch(birkenManifestUrl, {
      headers: { Accept: 'application/json', 'Cache-Control': 'no-cache' },
      signal: controller.signal,
    }).catch(() => null);
    clearTimeout(timer);
    if (resp && resp.ok) {
      const manifestRaw: any = await resp.json();
      const hubEntry = manifestRaw?.apps?.[APP_CODE] || manifestRaw?.[APP_CODE];
      if (hubEntry && hubEntry.latestVersion) {
        const latestClean = String(hubEntry.latestVersion).replace(/^v/i, '').trim();
        const hasUpdate = compareVersionStrings(APP_VERSION, latestClean) > 0;
        updateInfo = {
          checked: true,
          currentVersion: APP_VERSION,
          latestVersion: latestClean || APP_VERSION,
          hasUpdate,
          downloadUrl: String(hubEntry.downloadUrl || DEFAULT_EXE_UPDATE_URL).trim(),
          patchUrl: String(hubEntry.patchUrl || '').trim(),
          patchSha256: String(hubEntry.patchSha256 || '').trim().toLowerCase(),
          releaseNotes: hubEntry.releaseNotes || 'Cập nhật Vua Chính Tả Tiếng Việt & tối ưu livestream.',
          checkedAt: new Date().toISOString(),
        };
      }
    }
    updateInfo.checked = true;
  } catch {
    updateInfo.checked = true;
  }
  return updateInfo;
}

app.get('/api/version', async (req, res) => {
  if (!updateInfo.checked || req.query.force === '1') await checkAppVersionOnStartupOnce();
  res.json({ ok: true, ...updateInfo });
});

app.post('/api/system/auto-update', async (_req, res) => {
  if (isDownloadingUpdate) {
    return res.json({ ok: false, error: 'Hệ thống đang tải gói cập nhật ở chế độ nền, vui lòng đợi...' });
  }
  isDownloadingUpdate = true;
  try {
    await checkAppVersionOnStartupOnce();
    if (!updateInfo.hasUpdate) {
      isDownloadingUpdate = false;
      return res.json({ ok: false, error: `Bạn đang dùng phiên bản mới nhất (v${APP_VERSION}).` });
    }

    // Ưu tiên Hot-Patch OTA (.ZIP + SHA-256) bảo toàn 100% thư mục data/ & settings.json
    if (updateInfo.patchUrl) {
      const patchResp = await fetch(updateInfo.patchUrl, { method: 'GET', redirect: 'follow' });
      if (!patchResp.ok) throw new Error(`Không tải được gói Hot-Patch OTA (HTTP ${patchResp.status})`);
      const patchBuf = Buffer.from(await patchResp.arrayBuffer());
      if (
        patchBuf.length < 16 * 1024 ||
        patchBuf[0] !== 0x50 ||
        patchBuf[1] !== 0x4b ||
        patchBuf[2] !== 0x03 ||
        patchBuf[3] !== 0x04
      ) {
        throw new Error('Gói Hot-Patch OTA không đúng định dạng ZIP.');
      }
      if (updateInfo.patchSha256) {
        const actualSha = crypto.createHash('sha256').update(patchBuf).digest('hex').toLowerCase();
        if (actualSha !== updateInfo.patchSha256) {
          throw new Error('Mã kiểm tra toàn vẹn SHA-256 của gói Hot-Patch không khớp!');
        }
      }
      const otaTmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'chinhta-ota-'));
      const zipFile = path.join(otaTmpRoot, 'patch.zip');
      const extractDir = path.join(otaTmpRoot, 'extracted');
      fs.writeFileSync(zipFile, patchBuf);
      fs.mkdirSync(extractDir, { recursive: true });
      if (process.platform === 'win32') {
        execFileSync(
          'powershell',
          [
            '-NoProfile',
            '-Command',
            `Expand-Archive -Path '${zipFile.replace(/'/g, "''")}' -DestinationPath '${extractDir.replace(/'/g, "''")}' -Force`,
          ],
          { windowsHide: true }
        );
      } else {
        execFileSync('unzip', ['-oq', zipFile, '-d', extractDir]);
      }
      copyHotPatchSafe(extractDir, __dirname);
      try {
        fs.rmSync(otaTmpRoot, { recursive: true, force: true });
      } catch {}
      isDownloadingUpdate = false;
      return res.json({
        ok: true,
        mode: 'hot-patch',
        latestVersion: updateInfo.latestVersion,
        message: `🎉 Đã cập nhật Hot-Patch OTA v${updateInfo.latestVersion} thành công (bảo toàn 100% dữ liệu & bản quyền)! Hãy mở lại phần mềm để áp dụng bản mới.`,
      });
    }

    const rawUrl = String(updateInfo.downloadUrl || '').trim();
    const resp = await fetch(rawUrl, { method: 'GET', redirect: 'follow' });
    if (!resp.ok) throw new Error(`Không tải được bộ cài (HTTP ${resp.status})`);
    const buf = Buffer.from(await resp.arrayBuffer());
    if (buf.length < 5 * 1024 * 1024 || buf[0] !== 0x4d || buf[1] !== 0x5a) {
      throw new Error('Gói cài đặt tải về không hợp lệ.');
    }
    const tempExePath = path.join(os.tmpdir(), `Vua-Chinh-Ta-Setup-v${updateInfo.latestVersion || 'latest'}.exe`);
    fs.writeFileSync(tempExePath, buf);
    const child = spawn(tempExePath, ['/SILENT'], { detached: true, stdio: 'ignore', windowsHide: false });
    child.unref();
    isDownloadingUpdate = false;
    return res.json({
      ok: true,
      mode: 'installer',
      tempExePath,
      latestVersion: updateInfo.latestVersion,
      message: `🎉 Đã tải xong Vua Chính Tả v${updateInfo.latestVersion}! Đang tự động nâng cấp!`,
    });
  } catch (err) {
    isDownloadingUpdate = false;
    return res.status(500).json({ ok: false, error: (err as Error).message });
  }
});

async function start() {
  const distDir = path.join(__dirname, 'dist');
  const distIndex = path.join(distDir, 'index.html');
  if (process.env.NODE_ENV !== 'production' || !fs.existsSync(distIndex)) {
    const { createServer } = await import('vite');
    const vite = await createServer({
      server: process.env.LIVE_MODE === '1' ? { middlewareMode: true, hmr: false, ws: false } : { middlewareMode: true, hmr: { port: 24686 } },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => res.sendFile(distIndex));
  }

  startVieneuWorker();

  httpServer = app.listen(PORT, '127.0.0.1', () => {
    console.log(`Vua Chính Tả chạy ở http://localhost:${PORT}  |  Link LIVE Studio: http://lvh.me:${PORT}/?view=stage`);
    checkAppVersionOnStartupOnce().catch(() => {});
    setTimeout(() => {
      communityLicense.retryPendingSyncIfNeeded().catch(() => {});
    }, 2500);
    if (wantUser && process.env.NO_AUTOCONNECT !== '1') {
      connectTikTok(wantUser).catch((err) => scheduleReconnect(`Chưa kết nối được (${err instanceof Error ? err.message : err})`));
    }
  });
}

start();
