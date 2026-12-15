# LamaStudio MCP Tool Reference

`tools/list` công bố JSON Schema của mọi input. Mỗi tool trả cả `structuredContent` và bản JSON trong `content`. Tất cả ID là UUID. Các job dài trả `{job: {id, state, progress}}`. `get_job_result` trả kết quả cùng trạng thái cuối.

| Tool | Input chính | Kết quả |
| --- | --- | --- |
| get_capabilities / get_app_status | Rỗng | Danh mục và phạm vi / trạng thái FFmpeg và job |
| list_projects / get_project | Rỗng / projectId | Tóm tắt / dự án trong phạm vi |
| list_sources / get_source | Rỗng / sourceId | Nguồn và revision hiện tại |
| list_takes / list_versions | sourceId | Take hoặc version đã lưu |
| analyze_audio / measure_loudness / generate_qc_report | sourceId, revision, targetType, targetId | Job đo full-file và lưu report |
| analyze_audio_region | Như analyze_audio và region {start, end} | Job phân tích vùng từ 0,2 đến 60 giây |
| get_audio_report | sourceId, reportId | Report, coverage và provenance |
| list_effects / get_effect_schema | Rỗng / type | Schema và giới hạn |
| validate_effect_chain | steps | Chuỗi chuẩn hóa, 1–10 bước |
| create_processing_plan | sourceId, revision, takeId, reportId, intent | Đề xuất theo quy tắc dựa trên report của take |
| render_preview | sourceId, takeId, revision, steps, region | Job, URL local A/B và metrics trước/sau |
| render_version | sourceId, takeId, revision, steps | Job và version mới |
| compare_versions | sourceId, versionId, otherVersionId | Metrics của hai version cùng take |
| get_job_status / get_job_result / cancel_job | jobId | Trạng thái / kết quả / yêu cầu hủy |
| request_version_approval / get_approval_status | sourceId, versionId | Yêu cầu người dùng duyệt và trạng thái |
| adopt_approved_version | sourceId, versionId, revision, requestId | Asset trong kho media để dùng trong dự án |
| list_albums / get_album | Rỗng / albumId | Album đã cấp quyền, thứ tự và các version khóa |
| render_album | albumId, revision, format, edition, video và videoPreview tùy chọn | Job, chapters, QC và URL local |

Ví dụ vùng `{"start":12.5,"end":19.25}` tính theo giây trên source. Từng effect cũng nhận region tùy chọn, với chồng lấn 10 ms ở mỗi biên. Ví dụ bước `{"type":"dehum","frequency":50,"depth":6,"enabled":true,"schemaVersion":1}`. `format` album là `wav24` hoặc `flac`. `edition` là `clean` hoặc `radio`.

Trong các tool có `requestId`, gửi cùng UUID khi thử lại cùng input. Dùng UUID mới sau khi sửa input. Việc lưu report hoặc version làm tăng source revision. Gọi lại `get_source` trước khi khởi tạo bước kế tiếp.

Với render_album, `videoPreview: {start, end}` yêu cầu MP4 của khoảng 0,5–60 giây theo timeline album. Kết quả có `videoPreviewUrl`; `video: true` vẫn tạo MP4 đầy đủ riêng.

## Precision tonal restoration

Pass tonal: true to analyze_audio to collect persistent tonal evidence; get_audio_report returns report.tonal. analyze_filter_safety accepts {steps, sampleRate} and reports the precision filter model. generate_difference_signal accepts {sourceId, versionId, revision, requestId?}, emits an owned job and resolves to a Float32 delta URL and metrics. Join it with the existing validate_effect_chain, render_preview and render_version. The new precisionTonalRepair step has frequency, q, gain, precision (float64), and the usual region/enabled/schemaVersion fields.

## v0.4 internal QA checkpoint

Advisor v2 reports semantic decision, evidence and optional trial steps. The normal chain remains empty. Album render accepts optional Radio target, ceiling and allowlisted EQ/dynamics steps.
