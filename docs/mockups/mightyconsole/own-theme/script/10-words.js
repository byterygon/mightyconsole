<script>
"use strict";
/* The frames' words. English is the source; the Vietnamese follows the app's own catalogue
   (locales/vi/settings.json: a theme is "chủ đề") and i18n/glossary.md. */
const VI_WORDS = {
  "Settings": "Cài đặt", "Appearance": "Giao diện", "Live views": "Xem trực tiếp", "Profiles": "Hồ sơ", "Network": "Mạng", "Databases": "Cơ sở dữ liệu", "This browser": "Trình duyệt này",
  "Language": "Ngôn ngữ", "Kept on the account, for every browser": "Lưu theo tài khoản, cho mọi trình duyệt", "Theme": "Chủ đề", "Colour scheme": "Chế độ màu", "System": "Hệ thống", "Light": "Sáng", "Dark": "Tối",
  "Density": "Mật độ", "Compact fits more rows": "Gọn hiển thị nhiều dòng hơn", "Comfortable": "Thoải mái", "Compact": "Gọn", "Editor font size": "Cỡ chữ trình soạn thảo",
  "Byterygon (default)": "Byterygon (mặc định)", "Aurora": "Aurora", "Terminal": "Terminal", "Classic": "Cổ điển", "High contrast": "Tương phản cao", "Midnight": "Nửa đêm", "Paper": "Giấy", "Slate": "Đá phiến",
  "Search commands": "Tìm lệnh", "Connections": "Kết nối", "Filter connections": "Lọc kết nối", "{n} connections": "{n} kết nối", "Help": "Trợ giúp", "Add connection": "Thêm kết nối",
  "Streams": "Stream", "Name": "Tên", "Subjects": "Subject", "Messages": "Message", "Size": "Kích thước", "Last message": "Message cuối", "{n} min ago": "{n} phút trước", "{n} of {m}": "{n} trên {m}",
  "My themes": "Chủ đề của tôi", "Built in": "Có sẵn", "No themes added": "Chưa thêm chủ đề", "Add theme…": "Thêm chủ đề…", "Add theme": "Thêm chủ đề",
  "You can keep 10 themes. Remove one first.": "Giữ được tối đa 10 chủ đề. Gỡ bớt một chủ đề trước.",
  "In use": "Đang dùng", "Needs a fix": "Cần sửa", "Actions for {name}": "Thao tác với {name}",
  "Some text would be hard to read. Download the file and fix it in Theme Studio.": "Một số chữ sẽ khó đọc. Tải tệp xuống và sửa trong Theme Studio.",
  "Page hard to use after a theme change? Open it with {address}": "Trang khó dùng sau khi đổi chủ đề? Mở lại với {address}",
  "Rename…": "Đổi tên…", "Replace file…": "Thay tệp…", "Download": "Tải xuống", "Remove…": "Gỡ…",
  "Theme file": "Tệp chủ đề", "Drop a theme file here, or {choose}": "Thả tệp chủ đề vào đây, hoặc {choose}", "choose a file": "chọn tệp", "Change": "Đổi tệp", "Change file, {file} is chosen": "Đổi tệp, đang chọn {file}", "A .json file from Theme Studio, up to 128 KB": "Tệp .json từ Theme Studio, tối đa 128 KB", "Choose a theme file": "Chọn một tệp chủ đề",
  "Cancel": "Huỷ", "Close": "Đóng", "Details": "Chi tiết", "Enter a name": "Nhập tên", "Use at most 64 characters": "Dùng tối đa 64 ký tự", "You already have a theme with this name": "Đã có chủ đề mang tên này",
  "Some parts will be left out": "Một số phần sẽ được bỏ qua", "Mightyconsole cannot use them. The rest of the theme is kept.": "Mightyconsole không dùng được các phần này. Phần còn lại của chủ đề được giữ.",
  "Spacing": "Khoảng cách", "Stacking order": "Thứ tự xếp lớp", "From a newer Theme Studio": "Từ Theme Studio mới hơn",
  "Unable to add {file}": "Không thêm được {file}",
  "This is not a theme file. In Theme Studio, download the theme file and add that.": "Đây không phải tệp chủ đề. Trong Theme Studio, tải tệp chủ đề xuống rồi thêm tệp đó.",
  "The file is damaged or incomplete. Download it again.": "Tệp bị hỏng hoặc thiếu. Tải lại tệp.",
  "This file is larger than 128 KB. Choose a theme file from Theme Studio.": "Tệp lớn hơn 128 KB. Chọn một tệp chủ đề từ Theme Studio.",
  "This theme has values Mightyconsole cannot use. Open it in Theme Studio to fix them.": "Chủ đề có giá trị Mightyconsole không dùng được. Mở trong Theme Studio để sửa.",
  "Some text would be hard to read with this theme. Open it in Theme Studio and fix the checks.": "Một số chữ sẽ khó đọc với chủ đề này. Mở trong Theme Studio và sửa các mục kiểm tra.",
  "{value} is not a colour": "{value} không phải là màu", "Not a known setting": "Không có thiết lập này",
  "Text on buttons while pressed, in light": "Chữ trên nút khi đang nhấn, ở chế độ sáng", "Outline of the selected field, in light": "Viền của trường đang chọn, ở chế độ sáng",
  "Unable to save the theme": "Không lưu được chủ đề", "Try again.": "Thử lại.",
  "Theme added": "Đã thêm chủ đề", "Theme added. Some parts were left out.": "Đã thêm chủ đề. Một số phần đã được bỏ qua.", "Use theme": "Dùng chủ đề",
  "Keep this theme?": "Giữ chủ đề này?", "{name} is on this page now.": "Trang này đang dùng {name}.", "Goes back to {name} in {n} seconds": "Quay lại {name} sau {n} giây", "Goes back to {name} in 1 second": "Quay lại {name} sau 1 giây",
  "Go back": "Quay lại", "Keep theme": "Giữ chủ đề", "Back to {name}": "Đã quay lại {name}", "{n} seconds left": "Còn {n} giây",
  "Rename theme": "Đổi tên chủ đề", "Rename": "Đổi tên", "Replace the file of {name}": "Thay tệp của {name}", "Replace file": "Thay tệp", "File replaced": "Đã thay tệp",
  "Remove theme {name}?": "Gỡ chủ đề {name}?", "Remove theme": "Gỡ chủ đề", "{name} is deleted from the account. Download it first to keep the file.": "{name} sẽ bị xoá khỏi tài khoản. Tải xuống trước nếu muốn giữ tệp.",
  "The page goes back to {look}, and {name} is deleted from the account. Download it first to keep the file.": "Trang quay lại {look}, và {name} bị xoá khỏi tài khoản. Tải xuống trước nếu muốn giữ tệp.",
  "Downloaded {file}": "Đã tải xuống {file}",
  "{name} needs a fix": "{name} cần sửa", "Some text would be hard to read with it. {look} is used instead.": "Một số chữ sẽ khó đọc với chủ đề này. Đang dùng {look} thay thế.",
  "The theme you used was removed": "Chủ đề đang dùng đã bị gỡ", "{look} is used instead.": "Đang dùng {look} thay thế.", "Open Settings": "Mở Cài đặt",
};
let L = "en";
const MISSED = new Set();
const T = (en, vars = {}) => {
  if (L === "vi" && !(en in VI_WORDS)) MISSED.add(en);
  return ((L === "vi" && VI_WORDS[en]) || en).replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? "");
};
</script>
