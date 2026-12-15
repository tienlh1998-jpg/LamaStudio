# sun-ver1 v1.8 và LamaStudio

Hướng dẫn này dành cho phiên nâng cấp Skill bên ngoài repo. Cấu hình và inventory kiểm thử nằm trong [MCP Setup](MCP_SETUP.md), [Tool Reference](MCP_TOOL_REFERENCE.md) và [Security](MCP_SECURITY.md). Dùng `tools/list` để lấy JSON Schema hiện hành và `get_capabilities` để kiểm tra các tool.

| Capability | Workflow |
| --- | --- |
| Phân tích / QC | analyze_audio hoặc analyze_audio_region → poll → get_audio_report |
| Phục hồi thủ công hoặc agent hỗ trợ | create_processing_plan → validate_effect_chain → render_preview → so A/B |
| Mastering | validate_effect_chain → render_preview → render_version → verify → request_version_approval → get_approval_status |
| Album có version đã khóa | list_albums → get_album → render_album → lấy chapters/QC và URL đầu ra |

Với Đêm Ba Mươi, xác định asset theo tên và ID nhận diện, đo take gốc và chọn vùng người dùng nghe có tạp âm. Phân biệt giá trị đo, giá trị ước lượng và dấu hiệu heuristic. Nếu có dấu hiệu ù 50/60 Hz, thử xử lý nhẹ trên một vùng, so ở cùng mức nghe và giữ take gốc nếu chưa nghe cải thiện. Tránh coi hơi thở, ambience hoặc màu vintage là lỗi.

Để master, dùng bước `loudnorm` với `targetLufs` và `truePeak` phù hợp mục tiêu. Đo lại version cuối sau khi chạy cả chuỗi. Report làm thay đổi revision, vì vậy đọc lại source trước khi tiếp tục. Khi người dùng chấp nhận version trong UI, gọi `adopt_approved_version` nếu cần thêm vào kho media.

Với album, người dùng tạo album, khóa version đã duyệt và đặt hiệu ứng chuyển bài trong UI. Sau khi cấp album ID, đọc revision, render `clean` và lấy chapters/QC từ job. Chỉ tạo Radio Edition khi được yêu cầu. Tên track và Suno ID là metadata, còn audio cần được cung cấp dưới dạng file local.

Các job trả ID để theo dõi và hủy. Khi gặp FORBIDDEN, kiểm tra cấu hình phạm vi. Khi gặp CONFLICT, đọc lại source hoặc album và xác nhận ý định trước khi thử lại. Dịch vụ local không có provider LLM tích hợp. Agent bên ngoài có thể phân tích report, đề xuất tham số và dùng cùng pipeline. Quyết định nghiệm thu nghệ thuật thuộc người nghe.

## Precision tonal restoration

For a narrow-band case, set tonal: true on analyze_audio and retrieve measured evidence with get_audio_report. Treat the origin as unknown; use create_processing_plan, validate_effect_chain and analyze_filter_safety before auditioning. Compare a new immutable version with generate_difference_signal. A delta may include vocal, instruments and phase differences. Keep artistic approval separate and avoid adoption until approved.

## v0.4 internal QA checkpoint

Production sources stay read-only. Track 03 still has no verified lossless WAV for the selected take, with reference ID ac93e1c0-2026-4362-a7e6-a578e627f0fb. No credits or regeneration were used.
