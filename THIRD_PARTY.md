# Thành phần bên thứ ba

Model không được huấn luyện bởi Minh Âm Studio. Thuật toán tích hợp ứng dụng và giao diện được viết độc lập.

| Thành phần | Nguồn | Giấy phép công bố |
|---|---|---|
| Omnilingual ASR 300M v2 | https://github.com/facebookresearch/omnilingual-asr | Apache-2.0 |
| Bản chuyển ONNX + tokenizer đang sử dụng | https://huggingface.co/EmreAkgul/omniASR-CTC-300M-v2-ONNX | Apache-2.0; bản LICENSE nằm cùng model |
| HT-Demucs ONNX, tùy chọn tách vocal/beat/stems | https://huggingface.co/StemSplitio/htdemucs-onnx | MIT theo model card; revision `d54ed9eb60e258ea82131c6ee14578628816456a`, SHA-256 được ghim trong script tải model |
| HT-Demucs gốc | https://github.com/facebookresearch/demucs | MIT; trích dẫn bài báo ICASSP 2023 ở model card |
| ONNX Runtime Node 1.23.2 | https://github.com/microsoft/onnxruntime | MIT |
| ffmpeg-static 5.2.0 và FFmpeg đi kèm | https://github.com/eugeneware/ffmpeg-static | Xem giấy phép wrapper và binary đi kèm trong package; FFmpeg build có libx264 |
| Playwright Core 1.56.1 | https://github.com/microsoft/playwright | Apache-2.0 |

Phiên bản npm được khóa trong `package-lock.json`. Revision model và SHA-256 được ghim trong các script cài model. Không sửa hay giải mã file model đóng gói của phần mềm khác.

Nếu phân phối lại ứng dụng/binary, cần kèm các giấy phép và đáp ứng điều kiện của từng thành phần/bản build cụ thể. Phông hệ thống được truy cập từ máy người dùng; không đóng gói lại các file phông.
