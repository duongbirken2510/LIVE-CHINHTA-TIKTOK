# 👑 RELEASE NOTES — Vua Chính Tả (`LIVE-CHINHTA-TIKTOK` v1.0.1)

<div align="center">
  <img src="./docs/media/vuachinhta_brand_banner.png" alt="Vua Chính Tả Brand Banner" width="100%" />
  <br /><br />
  <a href="./Record_2026-vua-chinh-ta.mp4">
    <img src="./docs/media/vuachinhta_demo_preview.gif" alt="Video Demo Thực Tế Vua Chính Tả TikTok LIVE" width="320" />
  </a>
</div>

> **Tác giả / Author:** **Duong Birken** — [https://duongbirken.deta.vn](https://duongbirken.deta.vn)  
> **Kho mã nguồn / Repository:** [https://github.com/duongbirken2510/LIVE-CHINHTA-TIKTOK](https://github.com/duongbirken2510/LIVE-CHINHTA-TIKTOK)  
> **Video Demo Phiên LIVE Thực Tế:** [`Record_2026-vua-chinh-ta.mp4`](./Record_2026-vua-chinh-ta.mp4)  
> **Cổng mặc định / Default Port:** `http://localhost:4016` (Admin) · `http://lvh.me:4016/?view=stage` (TikTok LIVE Studio `1080 × 1920`)

---

## 🇻🇳 Điểm Mới Nổi Bật (v1.0.1)
1. **Gia Cố Toàn Diện Chuẩn An Toàn Chính Sách TikTok LIVE (`integrity-authenticity-on-tiktok` — Đạt `100%` Kiểm Định):**
   - **Lá chắn OCR & Giọng đọc Học Giả MC (`sanitizeViewerNickname` & `bannedWords.ts`):** Tự động che số điện thoại 10 số (`0[35789]...`), tên miền dẫn dụ chuyển nền tảng (`.com`, `.vn`, `.vip`, `.bet`, `zalo.me`, `t.me/`) và khóa cứng tiền tố thương hiệu nhạy cảm (`kubet`, `ku88`, `bet88`, `fun88`, `sunwin`, `go88`, `rikvip`, `hitclub`, `b52`, `tai xiu`, `no hu`) trên mọi luồng `onChat`, `onGift`, `onMember`, `onFollow`.
   - **Minh bạch AIGC trên sân khấu (`🎙️ MC AI`) & Tối ưu nhịp đọc rảnh (`35s`):** Bổ sung huy hiệu `🎙️ MC AI` trên thanh phụ đề sân khấu, loại bỏ các câu nhắc cũ và giãn chu kỳ thoại tự động từ `17s` lên `35s` để chống quét luồng lặp.
   - **Cảnh báo An toàn Tức thì khi bấm Test (`Warning-on-Click`):** Giữ mở khóa 100% các nút `Giả lập 1 chạm` và `Giả lập đám đông` để tiện kiểm thử giao diện/âm thanh, đồng thời bật thanh cảnh báo nhắc nhở rõ ràng ngay khi click (vàng hổ phách khi Offline · đỏ cảnh báo khi đang kết nối LIVE thật).
   - **Chuẩn hóa Kho 1.550 Câu Hỏi & Cẩm Nang 5 Quy Tắc Vàng:** Thay thế 5 mục từ dễ chạm bộ lọc tự động bằng các cặp chính tả chuẩn xác (`Dáo diết / Ráo riết`, `Xứ sở`, `Đắt giá`), bổ sung mục hướng dẫn vận hành an toàn trong `docs/USER_GUIDE.md` và bài kiểm thử tự động trong `chinhta.check.ts`.
2. **Bộ Trích Xuất TikTok Webcast Protobuf v3 Đa Thế Hệ & Proxy Avatar Tốc Độ Cao (`tiktokUserExtractor.ts` + `/api/avatar-proxy`):**
   - Tự động thích ứng cấu trúc gói tin TikTok LIVE mới nhất để trích xuất chính xác `uniqueId`, `nickname`, `avatar`, chuỗi combo quà tặng (`gift`), lượt xem (`viewerCount`) và tim (`totalLikes`).
   - Tích hợp `/api/avatar-proxy` có bộ nhớ đệm RAM 30 phút giúp hiển thị ảnh đại diện khán giả mượt mà, vượt rào cản CORS/Referer của CDN TikTok.
3. **Bộ Cài Đặt Windows 1-Click Độc Lập Mới Nhất (`Vua-Chinh-Ta-Setup-v1.0.1.exe` & `Vua-Chinh-Ta.exe`).**

---

## 🇬🇧 Release Highlights (v1.0.1)
- **100% TikTok LIVE Integrity & Authenticity Hardening (`integrity-authenticity-on-tiktok`):**
  - **On-Stage OCR & TTS Nickname Shield (`sanitizeViewerNickname`):** Automatically masks 10-digit phone numbers, external domains, and sensitive brand prefixes across chat, gifts, joins, and follows.
  - **Persistent `🎙️ MC AI` Transparency Badge, 35s Anti-Loop Idle Cadence & Warning-on-Click Test Controls:** Keeps simulation buttons fully accessible for testing while displaying immediate safety reminders when clicked.
  - **Refined 1,550-Question Orthography Bank & Automated Compliance Tests** (`0` errors, `0` warnings).
- **Adaptive TikTok Webcast Protobuf v3 Extractor & RAM-Cached `/api/avatar-proxy`:** Reliable viewer profile, avatar, gift streak, viewer count, and like extraction with zero CORS breakage.
- **Standalone 1-Click Windows Installer (`Vua-Chinh-Ta-Setup-v1.0.1.exe`)** bundling Node.js runtime, `1,550` questions, and silent app-mode launcher (`Vua-Chinh-Ta.exe`).

---

## 📌 Nền Tảng Cốt Lõi Từ v1.0.0 / Core Foundation (v1.0.0)
- **Cơ chế Gameplay theo vòng (`Vòng 1 & 3 Gõ 1/2 · Vòng 2 & 4 Gõ A/B`) & Luật "Bút Sa Gà Chết" (`ChinhTaEngine`)** khóa lựa chọn đầu tiên của mỗi người chơi.
- **Mở Đáp Án Siêu Tốc `4 Giây` Đồng Bộ Cả 4 Vòng & 16 Lời Khen Xoay Vòng** kèm miễn trừ `5 giây` bù trễ OBS (`buTreObsMs: 5000`), `Voice-Sync Hold` và Atomic WAV Header Patching.
- **Kho 1.550 Câu Hỏi Độc Nhất & Vòng 4 Phân Tích Từ Thuần Việt – Hán Việt `×2` Điểm** trên 5 bức tranh nền di sản văn hóa Việt Nam (`1080 × 1920`).

---

## 👨‍💻 Tác Giả & Liên Hệ / Author & Contact

| 🇻🇳 Lời nhắn từ Tác giả | 🇬🇧 Note from the Author |
| :--- | :--- |
| **Vua Chính Tả (`LIVE-CHINHTA-TIKTOK`)** được phát triển bởi **Duong Birken**. Hãy tặng 1 **⭐ Star** trên GitHub hoặc ghé thăm [https://duongbirken.deta.vn](https://duongbirken.deta.vn) để kết nối nhé! | **Vua Chính Tả (`LIVE-CHINHTA-TIKTOK`)** is created by **Duong Birken**. Give it a **⭐ Star** on GitHub or visit [https://duongbirken.deta.vn](https://duongbirken.deta.vn)! |
