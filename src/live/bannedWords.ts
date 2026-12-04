const BANNED_TOKENS = new Set([
  'lồn', 'lìn', 'cặc', 'buồi', 'đéo', 'địt', 'đụ', 'đĩ', 'cứt', 'đm', 'đmm', 'đcm', 'đkm',
  'dm', 'dmm', 'dcm', 'dkm', 'vcl', 'vkl', 'vcc', 'vl', 'cc', 'clgt', 'loz', 'dit', 'ditme', 'dume', 'cmm',
  'fuck', 'fck', 'fuk', 'shit', 'bitch', 'dick', 'pussy', 'sex', 'sexy', 'porn', 'nude', 'xxx', 'cave', '18+',
  'giết', 'chém', 'casino', 'scam',
]);

const BANNED_SUBSTRINGS = [
  // Cờ bạc, cá độ, cổng game bài (Bảo vệ khỏi lỗi Cờ bạc & Lừa đảo OCR)
  'ca cuoc',
  'ca do',
  'dat cuoc',
  'co bac',
  'nha cai',
  'tai xiu',
  'chan le',
  'xoc dia',
  'lo de',
  'xo so',
  'no hu',
  'kubet',
  'ku88',
  'bet88',
  'fun88',
  'fb88',
  'w88',
  'm88',
  'vn88',
  'sunwin',
  'go88',
  'rikvip',
  'hitclub',
  'b52',
  // Bạo lực, chất cấm, nhạy cảm, từ lóng dễ kích hoạt AI kiểm duyệt
  'dot phao',
  'tu tu',
  'chem giet',
  'ma tuy',
  'thuoc lac',
  'can sa',
  'keo ke',
  'khieu dam',
  'lua dao',
  'chuyen khoan',
  'dit me',
  'du ma',
  'deo me',
  'ngu lon',
  // Điều hướng lừa đảo ngoài nền tảng trong khung chat / tên hiển thị
  'zalo.me',
  't.me/',
  'telegram',
  'http://',
  'https://',
];

const BANNED_BRAND_PREFIXES = [
  'kubet', 'ku88', 'bet88', 'fun88', 'fb88', 'w88', 'm88', 'vn88', 'sunwin', 'go88', 'rikvip', 'hitclub',
];

const BANNED_PHRASES_MASK = [
  'địt mẹ', 'đụ má', 'đù má', 'đéo mẹ', 'con đĩ', 'dit me', 'du ma',
  'ma túy', 'ma tuý', 'thuốc lắc', 'cần sa', 'cá độ', 'cá cược', 'đặt cược',
  'tài xỉu', 'nổ hũ', 'lô đề', 'cờ bạc', 'nhà cái', 'chuyển khoản', 'lừa đảo',
];

function normalizeForFilter(input: string): string {
  return (input || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9./+:\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const tokensAccented = (text: string) =>
  text.normalize('NFC').toLowerCase().split(/[^\p{L}\p{M}\p{N}+]+/u).filter(Boolean);

export function containsBanned(input: string): boolean {
  if (!input) return false;
  const accTokens = tokensAccented(input);
  if (accTokens.some((t) => BANNED_TOKENS.has(t))) return true;

  const norm = ` ${normalizeForFilter(input)} `;
  if (!norm.trim()) return false;
  const asciiTokens = norm.trim().split(/\s+/);
  if (asciiTokens.some((t) => BANNED_BRAND_PREFIXES.some((b) => t.startsWith(b)))) return true;
  return BANNED_SUBSTRINGS.some(
    (w) => norm.includes(` ${w} `) || ((w.includes('.') || w.includes('/')) && norm.includes(w))
  );
}

export function maskBanned(text: string): string {
  if (!containsBanned(text)) return text;
  let out = text.replace(/[\p{L}\p{M}\p{N}+]+/gu, (w) => {
    const low = w.normalize('NFC').toLowerCase();
    const ascii = normalizeForFilter(w);
    if (BANNED_TOKENS.has(low) || BANNED_BRAND_PREFIXES.some((b) => ascii.startsWith(b))) return '***';
    return w;
  });
  for (const p of BANNED_PHRASES_MASK) {
    out = out.replace(new RegExp(p.replace(/ /g, '\\s+'), 'giu'), '***');
  }
  return out;
}

/**
 * Làm sạch tên hiển thị của khán giả trước khi đưa lên Bảng Vàng / Sân Khấu 9:16:
 * - Chặn tên nick chứa thương hiệu cờ bạc / link điều hướng
 * - Che tự động chuỗi SĐT 10 số (09xx...) và tên miền (.com, .vn, .vip, .bet...) để tránh bị OCR TikTok quét nhầm
 */
export function sanitizeViewerNickname(rawName: string, fallback = 'Sĩ Tử Ẩn Danh'): string {
  if (!rawName) return fallback;
  if (containsBanned(rawName)) return fallback;
  const cleaned = rawName
    .replace(/\b0[35789]\d[\d.\s-]{6,10}\d\b/g, '***')
    .replace(/\b[a-z0-9-]+\.(?:com|vn|net|org|io|me|vip|club|win|bet)\b/gi, '***')
    .trim();
  return cleaned || fallback;
}
