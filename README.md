# Dx Social v4.0 – Tự động hoá Facebook, Instagram & Threads

Extension Chrome (Manifest V3) độc lập hoàn toàn, **không cần tạo Meta App**, hoạt động trực tiếp trên phiên đăng nhập trình duyệt với giao diện **Cam Pastel** bo góc, tự động đổi **Sáng / Tối theo hệ thống (System)**, phông chữ **Google Sans** và thanh menu bên tay phải.

## Tính năng chính

| Nền tảng / Công cụ | Cơ chế hoạt động |
|---|---|
| 👥 **Đa tài khoản & Avatar (FB · IG · Threads)** | Hiển thị đầy đủ **Avatar thực, Tên & `@handle`** của cả **Facebook, Instagram và Threads** ngay trên thanh menu phải, trang Tổng quan và từng tab riêng; lưu ảnh đại diện dạng base64 (không bị chặn CORP / hết hạn link CDN) và hỗ trợ **lưu & chuyển đổi 1 chạm** nhiều tài khoản cho cả 3 nền tảng. |
| ✍️ **Facebook (Đăng bài, Share, Comment, Auto-Rep kèm ảnh)** | Giả lập thao tác đăng bài nhiều ảnh/video, share vào Page & Nhóm đã tham gia, comment hẹn giờ; **Auto-Reply thông minh** hỗ trợ tạo nhiều nhóm từ khoá khác nhau, mỗi nhóm có nhiều mẫu câu trả lời bốc ngẫu nhiên và **đính kèm ảnh riêng** (bảng giá, bảng size…). |
| 📸 **Instagram (Đăng bài & Share lên Tin Story)** | Tự động mở hộp tạo bài trên `instagram.com` để đăng nhiều ảnh/video kèm chú thích; tự dựng ảnh khung chuẩn `9:16 (1080×1920)` bo góc có nền mờ và mở phiên Mobile Instagram độc lập để **đăng / share lên Tin (Story)**. |
| 🧵 **Threads (Đăng bài & Auto-Rep từ khoá kèm ảnh)** | Tự động đăng bài chữ / ảnh / video / link trên `threads.com`; định kỳ quét bài chỉ định hoặc các bài mới nhất trên trang Threads để trả lời theo **nhiều nhóm từ khoá → nhiều câu trả lời ngẫu nhiên + đính kèm ảnh** (hỗ trợ `{name}` gắn `@username` và `{a|b|c}`). |
| 📣 **Quảng cáo (Ads Manager)** | Kết nối 1 chạm từ phiên `adsmanager.facebook.com` trên trình duyệt để xem chi tiêu/CTR/CPC, bật/tắt chiến dịch và tạo quảng cáo **Boost bài viết**. |
| 🌗 **Cam Pastel & Sáng / Tối tự động** | Tự động chuyển đổi giao diện Light / Dark theo cài đặt hệ điều hành (`prefers-color-scheme`) hoặc tuỳ chỉnh thủ công trong Cài đặt. |

---

## Cài đặt & Sử dụng nhanh

1. Mở `chrome://extensions` → bật **Developer mode** → bấm **Load unpacked** (hoặc **Reload ↻**) → chọn thư mục **`FBPilot`**.
2. Đảm bảo trình duyệt đã đăng nhập các nền tảng bạn muốn dùng (`facebook.com`, `instagram.com`, `threads.com`).
3. Bấm biểu tượng 🐼 **Dx Social** (gấu trúc cam pastel) trên thanh công cụ để mở Dashboard.

## Cấu trúc thư mục

```text
FBPilot/
├─ manifest.json          # Cấu hình Chrome Extension MV3
├─ background.js          # Điều phối cửa sổ, đa tài khoản, hàng đợi FB/IG/Threads, auto-reply
├─ lib/
│  ├─ fbkit.js            # Bộ giả lập thao tác DOM trên facebook.com
│  ├─ igkit.js            # Bộ giả lập đăng bài Feed & dựng ảnh 9:16 đăng Tin Story trên instagram.com
│  ├─ threadskit.js       # Bộ giả lập đăng bài & trả lời bình luận theo từ khoá trên threads.com
│  ├─ graph.js            # Kết nối phiên Ads Manager cho tab Quảng cáo
│  └─ store.js            # Lưu trữ cục bộ chrome.storage.local
├─ dashboard/
│  ├─ index.html          # Giao diện Web Dashboard (menu bên phải)
│  ├─ styles.css          # Thiết kế bo góc, màu Cam Pastel, Light / Dark tự động theo hệ thống
│  └─ app.js              # Logic điều khiển trên Dashboard
└─ icons/                 # Bộ biểu tượng Cam Pastel 16 / 32 / 48 / 128px
```

## Chạy nền, tiến độ và dừng hàng đợi

- Bật **Chạy nền khi tự động đăng/gửi** ở trang đăng bài hoặc Cài đặt. Khi chọn chế độ tự động, cửa sổ thao tác được tạo ở trạng thái thu nhỏ, không bật lên trước màn hình. Chrome vẫn cần chạy; chế độ soạn sẵn vẫn mở cửa sổ để bạn tự gửi.
- Thanh **Tiến độ toàn bộ hàng đợi** trên các trang đăng bài và Hàng đợi & Nhật ký cập nhật số việc thành công, lỗi, chờ gửi, đã dừng và bước đang thực hiện. Phần trăm tính theo số việc đã kết thúc xử lý, bao gồm việc lỗi/đã dừng; không phải phần trăm tải tệp.
- **Dừng tất cả** đóng cửa sổ do tool tạo, dừng việc đang chạy/chờ gửi/chờ chạy và tạm dừng tự động trả lời. Danh sách cùng ảnh đính kèm được giữ lại để kiểm tra và chạy lại từng việc khi cần. Dùng **Bật lại tự động trả lời** để tiếp tục lịch quét bình luận.
- **Xoá toàn bộ hàng đợi** thực hiện dừng rồi xoá tất cả việc và tệp đính kèm của hàng đợi. Nhật ký, các mẫu tự động trả lời và bài đã gửi lên nền tảng được giữ lại.
- Nếu dừng đúng lúc đã bấm gửi hoặc phiên chạy bị gián đoạn, hãy kiểm tra bài trên nền tảng trước khi chạy lại để tránh đăng trùng.

Kiểm thử điều khiển tiến trình: `node --test tests/background-control.test.cjs`.

## Tự bình luận và thích bài vừa đăng

Ở trang đăng bài Facebook có hai tuỳ chọn độc lập, mặc định tắt:

- **Tự bình luận đầu tiên ngay sau khi đăng**: bật rồi nhập nội dung; hỗ trợ `{a|b}`. Áp dụng cả bài nhóm, Page và trang cá nhân.
- **Tự thích bài viết sau khi đăng**: chỉ bấm Thích nếu bài chưa được thích.

Chọn chế độ **Tự động bấm Đăng** để sử dụng. Tool thực hiện ngay trong phiên đăng bài sau khi xác định được bài mới, không xếp thêm lượt bình luận chờ 25–45 giây. Bình luận/thích bị lỗi không làm bài đã đăng bị đánh dấu thất bại để đăng lại. Kết quả từng bước được lưu trong nhật ký.

Bài đang chờ duyệt, không tìm thấy liên kết mới hoặc chưa xác minh được tác giả/nội dung sẽ được bỏ qua và ghi rõ lý do. Bình luận tự động được gửi sớm nhất sau bước xác minh, không bảo đảm đứng trước bình luận của người khác.

Kiểm thử: `node --test tests/background-control.test.cjs tests/post-followups.test.cjs`.

## Đọc dữ liệu tài khoản trong nền

Kiểm tra Facebook không tự kéo theo việc mở Instagram/Threads. Giao diện không liên tục kiểm tra lại khi avatar bị thiếu. Những yêu cầu kiểm tra trùng nhau được gộp, kết quả đọc hồ sơ (kể cả thiếu avatar hoặc lỗi) được giữ tạm 5 phút; nút làm mới tài khoản vẫn cho phép đọc lại ngay.

Khi cần trang mới để đọc hồ sơ, quét nhóm/Page/bài viết hoặc kết nối Ads Manager, tool dùng cửa sổ thu nhỏ không giành focus và tự đóng sau khi đọc, kể cả khi thất bại. Việc tự động quét/trả lời cũng không bật cửa sổ lên trước. Các nút chủ động thêm tài khoản/đăng nhập và chế độ soạn sẵn để người dùng tự gửi vẫn mở giao diện khi cần.

Kiểm thử đọc nền: `node --test tests/background-reads.test.cjs`.

## Quét nhóm và lưu tập nhóm

- **Tự quét nhóm đã tham gia** chạy nền, cuộn từng đoạn trong khung danh sách thực tế và gom cả các nhóm của danh sách ảo. Kết quả được lưu theo từng đợt, kèm số nhóm đã đọc. Tool chờ tải ở cuối danh sách lâu hơn thay vì dừng sau 40 lần cuộn. Nếu quá 10 phút hoặc bị gián đoạn, tool báo chưa hoàn tất và giữ các nhóm đã lưu; không xoá nhóm cũ.
- Ở phần chọn nhóm khi đăng/share, tích các nhóm mong muốn, nhập tên (ví dụ **Tập nhóm 1**) rồi bấm **Lưu tập mới**. Lần sau chọn tên tập và bấm **Dùng tập** để thay thế lựa chọn hiện tại, hoặc **Thêm tập vào lựa chọn** để gộp nhiều tập.
- Đổi danh sách nhóm/tên rồi bấm **Cập nhật tập** để lưu vào tập đang chọn. **Xoá tập** chỉ xoá tập, không xoá các nhóm. Tập nhóm được lưu riêng theo tài khoản Facebook và được giữ sau khi tải lại Dashboard.
- Nhóm đã tích vẫn được giữ khi lọc tên. **Chọn tất cả** chọn các nhóm đang hiển thị; **Bỏ chọn** xoá toàn bộ lựa chọn. Khi áp dụng tập, nhóm không còn trong danh sách sẽ được bỏ qua và thông báo số lượng.

Kiểm thử: `node --test tests/group-tools.test.cjs`.
