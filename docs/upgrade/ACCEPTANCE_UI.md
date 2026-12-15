# Nghiệm thu UI với 10 WAV

## Kết quả

Chạy Edge headless trên Windows với Node 24.21.0 và FFmpeg/FFprobe 9.0.2. Tạo và nhập 10 WAV từ giao diện, nghe A/B trên preview của preset De-hum, lưu preset, chạy 10 bộ take theo lô, duyệt từng version, khóa 10 version đúng thứ tự trong Album Studio. Suite kiểm tra SHA-256 của cả 10 file fixture và WAV trong kho take. Tất cả giữ nguyên.

Tổng timeline là 665 giây. Track 10 bắt đầu tại 603 giây. Cue tổng hợp 1777 Hz nằm tại 662–664 giây, gần cuối track 10. Kiểm tra biên độ trong cửa sổ 0,4 giây tại mốc dự kiến và một cửa sổ trước cue.

| Tệp tải từ UI | Thời lượng FFprobe | Vị trí kiểm tra cue trong file | Biên độ cue / trước cue |
| --- | ---: | ---: | ---: |
| album.wav | 665,000 giây | 662,2 giây | 0,149955 / 0,00001634 |
| album.mp4 | 665,000 giây | 662,2 giây | 0,149964 / 0,00001629 |
| album-preview.mp4, chọn 11:00–11:05 | 5,000 giây | 2,2 giây | 0,149874 / 0,00001640 |

Cả hai video xuất H.264 1920×1080 và AAC. Stream hình và âm thanh đều bắt đầu tại 0,000 giây và khớp thời lượng container. Lượt đầu phát hiện stream hình trễ 125 ms. Lượt đạt đã chuẩn hóa timestamp hình và giới hạn thời lượng MP4 theo timeline audio. Job xuất ba đầu ra mất 118,394 giây trên máy kiểm thử.

Karaoke mode xuất MP4 1,000 giây qua renderer hiện có. Short dọc 9:16 dài 0,667 giây. Cả hai decode được hình và âm thanh. Suite 43/43 đã đạt sau khi thêm batch và MP4 vùng. Sau sửa timestamp, chạy lại syntax, test album video và suite MCP. MCP kiểm thử thêm việc render và lấy preview MP4, vẫn yêu cầu duyệt riêng trước adoption.

## Bằng chứng và lặp lại

Artefact nằm tại `exports/acceptance-ui-10-wavs/` trên máy nghiệm thu, ngoài Git. `acceptance.json` chứa số đo, stream và SHA-256. `album-qc.json` chứa thứ tự track, chapters và QC. Hai MP4 regression nằm cùng thư mục.

```powershell
node tools/acceptance-album-ui.mjs D:/OLD/LamaStudio/exports/acceptance-ui-10-wavs
```

## Điều kiện còn lại

Fixture chứng minh luồng kỹ thuật. Tiến cần cung cấp WAV của **Đêm Ba Mươi** và các bản thu còn lại, sau đó nghe A/B và duyệt trước khi chốt bản phát hành. Nếu nghiệm thu căn lời và tách stem trong release, cần trọng số Omni CTC và HT-Demucs local hoặc quyền tải từ nguồn đã duyệt. Add graph CPU/DirectML đã kiểm thử trước đó. Provider LLM tích hợp được hoãn. Advisor theo quy tắc và agent qua MCP vẫn dùng được. Hai cảnh báo audit trong cây phụ thuộc bộ cài ONNX vẫn cần đánh giá khi cập nhật runtime.
