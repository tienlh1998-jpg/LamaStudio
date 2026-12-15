# LamaStudio MCP cục bộ

LamaStudio chạy trên 127.0.0.1. Tiến trình MCP stdio gọi đúng dịch vụ xử lý mà giao diện sử dụng. Kiểm thử dùng Node SDK để khởi tạo kết nối, xem danh mục, chạy job và đọc kết quả. Codex CLI cũng đã đọc được cấu hình dưới đây qua tùy chọn tạm thời `-c`. Thiết lập này dành cho Codex cục bộ.

## Khởi động

Trong PowerShell ở thư mục checkout, chạy `npm ci`. Cần Node.js >= 20 và FFmpeg có các bộ lọc cần dùng. Ứng dụng ưu tiên `FFMPEG_BIN`, sau đó bản đóng gói, rồi `ffmpeg` trên PATH. `GET /api/effects` trả danh sách filter và encoder thực tế.

```powershell
$env:PORT = '4173'
$env:LUMA_MCP_PORT = $env:PORT
$env:LUMA_MCP_TOKEN = node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))"
$env:LUMA_MCP_SOURCE_IDS = '<UUID nguồn được cấp phép>'
$env:LUMA_MCP_PROJECT_IDS = '<UUID dự án được cấp phép>'
$env:LUMA_MCP_ALBUM_IDS = '<UUID album được cấp phép>'
$env:LUMA_MCP_REFERENCE_IDS = '<UUID hồ sơ tham chiếu được cấp phép>'
npm start
```

Thay từng UUID bằng ID thật từ URL hoặc API cục bộ. Mỗi biến chấp nhận nhiều UUID cách nhau bằng dấu phẩy. Có thể bỏ biến tương ứng nếu không cấp quyền. Cấp token giống nhau cho ứng dụng và tiến trình khởi động Codex. Giữ bí mật trong môi trường tiến trình riêng của bạn. Khởi động lại ứng dụng sau khi đổi danh sách cấp quyền.

## Cấu hình Codex

Thêm cấu hình sau vào `config.toml` của Codex và khởi động lại máy khách. Các biến trong `env_vars` được chuyển tiếp từ môi trường Codex. [Hướng dẫn Codex MCP](https://learn.chatgpt.com/docs/extend/mcp?surface=cli)

```toml
[mcp_servers.lamastudio]
command = "node"
args = ["D:/OLD/LamaStudio/backend/mcp-server.mjs"]
cwd = "D:/OLD/LamaStudio"
env_vars = ["LUMA_MCP_TOKEN", "LUMA_MCP_PORT"]
```

Xác minh bằng `codex mcp list`, rồi gọi `get_app_status`, `get_capabilities` và `list_sources`. `node --test tests/mcp.test.mjs` chạy ứng dụng cô lập và kiểm thử cùng executable và entry point stdio.

## Gỡ thiết lập

Tắt bảng cấu hình MCP bằng `enabled = false` hoặc gỡ bảng cấu hình. Khởi động ứng dụng mà không cấp `LUMA_MCP_TOKEN` để khóa cầu nối MCP. Các album và version đã tạo vẫn nằm trong thư mục dữ liệu của ứng dụng.

## v0.4 internal QA checkpoint

For QA, use an isolated LUMA_DATA_DIR as the SDK fixture runner does. Check approvals and the audit stream after a restart, and expect transient job IDs to expire on restart.
