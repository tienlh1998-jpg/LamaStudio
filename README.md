# Minh Âm Studio v0.3 — local lyric & karaoke workspace

Ứng dụng độc lập: bộ chạy ONNX, FFmpeg, model và dữ liệu đều nằm trong thư mục ứng dụng. Không đọc hay yêu cầu bộ cài của ứng dụng tham khảo.

## Mở ứng dụng

Cần Node.js 20 trở lên và Edge hoặc Chrome có sẵn. Trên máy hiện tại, thư viện và model đã được cài. Bấm đúp `MO-APP.cmd` hoặc chạy:

```powershell
npm start
```

Mở http://127.0.0.1:4173. Giữ cửa sổ server hoạt động. Có thể đặt `PORT` để dùng cổng khác; đặt `LUMA_BROWSER` nếu trình duyệt cài ở vị trí khác mặc định.

## Audio Engineering v0.4

- **Nguồn nhạc → Xử lý & Version → Chuỗi hiệu ứng** mở trình chỉnh chuỗi, phân tích vùng, nghe A/B và render version.
- **Album Studio** khóa các version đã duyệt, sắp xếp bài, thiết lập chuyển đoạn và xuất audio, chapters, QC hoặc MP4.
- [Cấu hình MCP cục bộ](docs/integrations/MCP_SETUP.md) kèm quyền theo source, project và album. [Trạng thái kiểm thử](docs/upgrade/RELEASE_READINESS.md).

## Quy trình làm một video

1. Tạo dự án, nhập lời đúng bài hát (mỗi câu một dòng) và chọn nhạc. Có thể nhập lời từ TXT. Nếu đã có video MV kèm nhạc, có thể thêm video trước rồi lấy âm thanh từ video làm nhạc.
2. Nhạc được sao chép vào kho `data/media` trên máy này. Thêm ảnh hoặc video tại tab Hình nền nếu cần; video nền có thể được trích âm thanh thành track riêng.
3. Chọn **Căn lời AI**. Có thể chọn vocal đã tách làm nguồn căn, trong khi video vẫn dùng nhạc gốc. Vocal phải bắt đầu cùng thời điểm và có cùng độ dài với nhạc gốc.
4. Engine Omni CTC 300M phân tích âm thanh và tìm thời gian từng từ bằng CTC forced alignment. Chọn **Tự động** (ưu tiên GPU DirectML, thử lại CPU nếu GPU lỗi), **GPU DirectML** hoặc **CPU**. Tiến độ và nút hủy xuất hiện trong hộp tác vụ. Có thể dùng **Công cụ âm thanh → Tách vocal** để tạo nguồn căn riêng; bỏ trống trường vocal sẽ căn trên bài hát có cả giọng và beat.
5. Trong **Lời & thời gian**, mở từng câu để sửa thời gian từ. Chữ màu cam là những từ nên nghe kiểm tra (khớp yếu, rất ngắn hoặc có khoảng trống dài sau từ). Đây không phải một xác suất chính xác đã được hiệu chuẩn. Chọn câu trên timeline rồi bấm **Vừa câu** để kéo timing trực tiếp.
6. Chế độ Karaoke tô chữ theo từng từ; Video Lyric hiển thị nguyên câu. Có thể chia đều timing trong một câu để chỉnh bằng tay; thao tác đó được ghi nhận là thủ công.
7. Chọn **Xuất → Video MP4**. Nên thử 5–10 giây ở 360p trước, rồi xuất cả bài ở 720p hoặc 1080p, 24/30 fps.

Renderer dùng cùng module dựng cảnh với preview, chụp từng khung hình bằng trình duyệt headless rồi mã hóa H.264/AAC bằng FFmpeg CPU. Video gồm âm thanh, ảnh/video nền, chữ, tô karaoke và lớp sóng. Sóng video tính phổ offline, có thể khác nhẹ với bộ phân tích Web Audio khi nghe preview. Render CPU có thể chậm hơn thời gian thực; 1080p là độ phân giải xuất, không phải AI upscale.

### Cắt short

- **Từ video MP4 đã xuất**: nút **Cắt short** trên header hoặc trong **Xuất → Cắt short từ video**. Chọn 1–2 đoạn, crop 9:16/1:1/16:9, kéo khung crop trên preview, xuất bằng FFmpeg. Cách này nhanh, không render lại toàn bài; video được mã hóa lại nên không phải bản lossless.
- **Từ dự án hiện tại**: render lại đoạn đã chọn với tỉ lệ short, giữ lời/overlay và bố cục dọc. Chậm hơn cách cắt MP4; vùng crop tự động theo tỉ lệ (muốn kéo crop tự do thì dùng chế độ MP4).
- Short xuất 1080×1920 (9:16), 1080×1080 (1:1) hoặc 1920×1080 (16:9), audio AAC. Chưa có tự phát hiện chorus/beat hoặc auto caption.

## Nguồn nhạc

Workspace **Nguồn nhạc** nằm trước dự án, dùng để xử lý bản nhạc gốc trước khi dựng lyric/karaoke:

- Tạo **bộ take** cho một bài, nhập tối đa 8 file Suno (MP3/WAV/M4A/FLAC/OGG/AAC/WebM), lưu style prompt và ghi chú.
- Nghe từng take gốc ngay sau khi nhập (không cần đo trước), xem waveform, đo DSP bằng cùng engine **Kiểm tra chất lượng**, xem report card + spectrogram.
- Chỉ chế độ A/B cân âm lượng cần hai take đã đo; mỗi take được cân gain về -14 LUFS khi nghe để so công bằng, không phải bản master.
- Tạo **version** bằng chuỗi bước lọc nhiễu và/hoặc loudnorm. Version luôn render lại từ take gốc theo toàn bộ danh sách bước, file gốc bất biến; WAV cuối 24-bit giữ tần số lấy mẫu và bố trí kênh nguồn.
- Duyệt đúng một version làm **master**, rồi dùng **Từ Nguồn nhạc** trong editor để đưa master vào dự án qua kho media.
- Metadata có bản dự phòng `source.backup.json` kèm checksum, cập nhật theo mỗi thay đổi. Bộ take cũ được bổ sung bản dự phòng khi mở danh sách Nguồn nhạc. Nếu `source.json` lỗi, app mở bản dự phòng và hiện nút **Khôi phục metadata**; bản lỗi được giữ ở `source.damaged.json` khi khôi phục. Nếu cả hai bản đều lỗi, danh sách hiện cảnh báo và giữ nguyên take/version để kiểm tra.
- Dữ liệu nguồn nằm trong `data/sources/<id>` (`takes/`, `versions/`, `reports/`), không nằm trong `data/media` hay `data/jobs`. Nút dọn media/jobs hiện tại không xóa nguồn nhạc.

- **Reference profile**: tạo từ 1–3 bài pro, chỉ lưu curve 1/3 octave và metrics trong `data/references`; audio tạm bị xóa sau phân tích. Tab **Tham chiếu** so sánh band của take với profile; delta dương = target sáng hơn reference.
- **Match EQ**: thêm bước version theo reference profile, strength 0–100%; server tự tính gain từng band, làm mượt và áp chain `equalizer` trước loudnorm. Đây là chỉnh cân bằng tần số, không sửa lỗi vocal/arrangement.
- **Section report**: phân tích năng lượng cửa sổ 2 giây và flag heuristic (flat energy, level jump, abrupt end, no fade, long intro); có timestamp để nghe lại.
- **QC vocal stem**: tách vocal bằng Demucs local, đo sibilance 5–9 kHz, jitter cao độ bằng autocorrelation và flag hơi thở/nhiễu; chỉ báo flag + timestamp, không tự sửa file.
- **Xếp hạng take**: căn envelope các take theo cross-correlation, hiện offset và bảng điểm tham khảo từ loudness/true peak/crest/clipping/report. Người dùng vẫn tự chọn take.

Giới hạn Phase 1–3: tối đa 8 take/bộ, mỗi file tải lên tối đa 512 MB; reference profile tối đa 3 bài và không lưu audio; Match EQ/section report/QC vocal/xếp hạng take là heuristic DSP, không phải phán đoán thẩm mỹ; hệ thống không tự chọn take hay tự sửa file; QC vocal cần model tách nhạc.

## Công cụ âm thanh

Trong **Công cụ âm thanh**:

- **Kiểm tra chất lượng** phân tích DSP file nhạc: peak/true peak, LUFS/LRA, RMS/crest, nhiễu nền/SNR, hiss tần cao, dải tần bị giới hạn, hum 50/60 Hz, clipping, transient/click, silence và stereo/phase; xuất spectrogram. Báo cáo có cảnh báo và gợi ý xử lý (lọc nhiễu, hạ gain, high-pass, notch...). Ngay trong báo cáo có **Chuẩn hóa âm lượng**: giữ loudness gần nhất hoặc đưa về -14/-16/-23 LUFS, true peak -1/-1,5/-2 dBTP, dùng FFmpeg `loudnorm` hai lượt và xuất WAV 16-bit, WAV 24-bit, WAV Float32 hoặc FLAC 24-bit kèm so sánh trước/sau. Không cần model và không gửi file lên mạng; kết quả là **tham khảo DSP**, không phải điểm MOS đã huấn luyện.
- **Lọc nhiễu** dùng FFmpeg `afftdn` với theo dõi noise floor và làm mượt gain theo phổ. Có thể nghe A/B bản gốc và bản lọc; mức cao có thể làm mỏng cymbal/nhạc cụ. Mức 0% bỏ qua bộ lọc và chỉ ghi WAV. Công cụ phù hợp hơn với hiss/fizz nền, không đảm bảo sửa được warble hay âm méo biến đổi liên tục.
- Trong **Nguồn nhạc → Xử lý**, bước **Giảm gắt / tiếng rít** có hai chế độ. **Làm dịu** hạ nhẹ vùng 3,2 và 6,7 kHz khi bản mix bị chói. **Giảm rít kim loại** hạ một vùng hẹp quanh tần số bạn chọn, phù hợp khi tiếng rít có cao độ ổn định. Dùng **A/B take gốc** sau khi đo chất lượng take để so ở cùng mức nghe, rồi duyệt version dùng làm master.
- **Nối nhạc** ghép 2–8 file theo thứ tự đã chọn, có thể thêm crossfade tối đa 5 giây.
- Nền dự án nhận một ảnh/video hoặc **slideshow 2–12 ảnh tĩnh**. Ảnh/video đơn có thể chỉnh fit cover/contain, zoom, dịch X/Y, độ sáng/tương phản/bão hòa/làm mờ. Ảnh có thêm chuyển động Ken Burns zoom/pan, float hoặc drift; slideshow có thời lượng từng ảnh, đổi thứ tự, chia đều và transition cắt/mờ dần. Video được tắt tiếng để tránh lặp; có thể trích âm thanh của video thành track riêng hoặc dùng làm nhạc chính. Video chỉ nhận chỉnh khung/màu, không cắt đoạn hay đổi tốc độ. Gói `.luma.zip` mang theo ảnh slideshow/video nền và track âm thanh video nếu có.
- Lớp Sóng có 14 thiết kế canvas: Thanh phổ, Đối xứng, Đường sóng mượt, Vòng tròn, Equalizer màu, Vòng đa tầng, Tia tròn, Sóng hạt sáng, Dao động mềm, Khối LED, Ma trận điểm, Vòng cột, Dải lụa và Xoắn ốc. Các kiểu dùng cùng renderer trong preview và video xuất, không cần thư viện sóng bên ngoài.
- Nút **SUB · Tải phụ đề .SRT** nằm dưới danh sách lời trong editor; SRT chứa thời gian theo câu.
- **Tách vocal**, **Tách beat** và **Tách stems** chạy HT-Demucs ONNX local. Beat là phần drums+bass+nhạc cụ do model dự đoán; bốn stem dự đoán riêng nên tổng của chúng có thể không khớp tuyệt đối với bản gốc.
- **Căn thời gian lời** mở bộ căn Omni CTC đang dùng trong trình chỉnh sửa. Chọn một dự án có cả lời và file nhạc trước.

Lần đầu dùng tách nhạc, chạy `npm run setup:separation-model` trong thư mục ứng dụng. Script tải model công khai HT-Demucs fp16 (~166 MB), ghim revision, kiểm tra kích thước và SHA-256 trước khi lưu. Model khai báo giấy phép MIT; xem nguồn và thông tin ghi công trong `THIRD_PARTY.md`. Việc cài model là tùy chọn; kiểm tra chất lượng, lọc nhiễu và nối nhạc không cần tải model. Tác vụ chạy trên máy, có tiến độ và nút hủy; file nguồn tạm được xóa sau lượt xử lý.

## Giao diện đã có

- Trang dự án, tìm kiếm, 13 giao diện mẫu (Aurora, Ember, Midnight, Neon, Ocean, Vinyl, Minimal, City, Blossom, Noir, Paper, Forest, Sunrise), nhập/xuất dự án JSON và phụ đề SRT; có thể xóa dự án cùng bản dự phòng sau xác nhận. Media trong kho chung được giữ nguyên.
- 13 phông hệ thống cho lời và **lớp chữ overlay**; cỡ/màu/độ hiện, vị trí, in hoa và phát sáng. Lớp overlay có thêm căn trái/giữa/phải, độ đậm, giãn chữ, giãn dòng. Phông không có trên máy sẽ dùng phông dự phòng.
- Vị trí lời chi tiết: 3 mốc trên/giữa/dưới, dịch ngang/dọc ±25%, hoặc kéo trực tiếp dòng chữ trên khung. Vị trí dùng chung cho preview và video xuất.
- 12 kiểu chạy chữ: Tĩnh, Mờ dần, Trượt lên/xuống, Phóng nhẹ, Mờ ảo, Đánh máy, Lượn sóng, Nhịp nhẹ, Phát sáng theo nhịp, Karaoke từ nhô lên/trượt lên. Animation tính theo thời gian bài nên khớp khi xuất; kiểu Karaoke cần timing từng từ, câu chưa có từ sẽ dùng mờ dần.
- Lớp overlay có 9 hiệu ứng: Tĩnh, Mờ dần, Trượt lên/xuống, Phóng nhẹ, Mờ ảo, Đánh máy, Nhịp nhẹ, Phát sáng, Trôi nhẹ. Hiệu ứng chạy theo thời gian overlay và dùng cùng mã cho preview/xuất video.
- Khung 16:9, 9:16, 1:1; nền ảnh/video MP4/WebM hoặc slideshow ảnh tĩnh.
- Nhạc local, phát/dừng/tua/âm lượng; waveform lấy từ tín hiệu thật.
- Track Sóng riêng: 14 kiểu canvas; chỉnh màu, số thanh, vị trí, kích thước, độ hiện và phát sáng. Kiểu vòng/tia/xoắn ốc tự đưa về giữa khung khi chọn nếu đang nằm quá thấp.
- Kéo hai đầu clip Sóng để cắt, kéo giữa để di chuyển hoặc nhập thời gian bằng số.
- Sửa thời gian từng câu/từ; lưu lại timing trong JSON và localStorage.
- Zoom timeline từ 1× đến 64×, xem cả bài hoặc vừa câu đang chọn; waveform chi tiết vẽ theo vùng đang xem.
- Hàng **Từ** hiển thị các từ của câu đang chọn. Kéo hai đầu để chỉnh mốc, kéo giữa để dịch từ và giữ độ dài. Không cho kéo chồng từ kế bên hoặc ra ngoài thời lượng nhạc. Escape hủy thao tác kéo đang thực hiện.
- Khi chọn nhạc mới ngắn hơn timing các câu, ứng dụng cảnh báo và có thể **co toàn bộ lời theo bài** (giữ thứ tự tương đối; có thể Undo). Nếu giữ nguyên, export MP4/SRT sẽ bị chặn cho tới khi sửa timing.
- Bấm từ trong danh sách hoặc timeline để nghe riêng từ đó (có khoảng đệm ngắn, tự dừng).
- **Lặp đoạn** cho nhập điểm vào/ra hoặc lấy vùng câu/từ đã chọn. Bật lặp rồi bấm phát để nghe nhiều lần. Tua thủ công ra ngoài vùng sẽ tắt lặp.
- **Tách câu** chọn từ bắt đầu câu mới; **Gộp câu sau** nối hai câu liên tiếp. Timing từng từ được giữ nguyên. Hai câu đang chồng thời gian hoặc chỉ một câu có timing từ cần được chỉnh cho tương thích trước khi gộp.
- **Undo/Redo** tối đa 60 bước cho lời, timing, thiết kế và kết quả AI trong phiên mở dự án. Sửa nội dung một câu làm mất hiệu lực timing từ của câu đó; có thể Undo để khôi phục.
- Tự lưu dự án lên ổ đĩa, giữ thêm bản nháp trình duyệt; mở lại từ kho kể cả khi bộ nhớ trình duyệt đã bị xóa.
- Bản dự phòng có checksum và nút khôi phục; tránh ghi đè khi hai phiên sửa cùng dự án bằng cách giữ bản cục bộ thành dự án riêng.
- **Nhạc** và **âm thanh video nền** là hai track độc lập. Mỗi track có nút loa trên timeline để bật/tắt; preview và MP4 xuất dùng đúng các track đang bật. Nếu cả hai bật, hai track được mix; nếu tắt cả hai, export bị chặn với cảnh báo.
- Trong tab **Dự án**, mục **Âm lượng từng track** lưu mức 0–100% cho Nhạc và âm thanh video nền. Khi tổng mức vượt ngưỡng phối, app giảm cả hai track theo cùng tỷ lệ để chừa khoảng đệm chống vỡ tiếng. Mức âm lượng tổng trên trình phát chỉ áp dụng khi nghe thử.
- Tab **Hình nền** có nút **Lấy âm thanh từ video nền**. Khi dự án đã có nhạc, có thể chọn dùng âm thanh video làm nhạc chính hoặc thêm vào mix.
- Tab **Nền**: chọn một ảnh/video hoặc thêm slideshow ảnh; chỉnh fit/zoom/vị trí/màu, chọn Ken Burns/pan/float/drift, thời lượng từng ảnh và transition. Timeline hiển thị các segment ảnh; bấm segment để tua đến đầu ảnh.
- Tab **Lớp phủ**: bật/tắt tên bài & nghệ sĩ ở góc trên trái, bật/tắt và sửa chữ watermark góc dưới phải. Có thể thêm **một lớp phủ** văn bản hoặc ảnh/logo, chỉnh vị trí, kích thước, độ hiện, phông, cỡ/màu chữ, căn chữ, độ đậm, giãn chữ/dòng, hiệu ứng và khoảng thời gian.
- Lớp phủ có clip riêng trên timeline; kéo hai đầu để chỉnh thời gian, kéo giữa để di chuyển; kéo trực tiếp lớp phủ trên khung để đặt vị trí. Lớp phủ dùng chung preview và video xuất.
- Đóng gói/nhập lại `.luma.zip` kèm nhạc, ảnh/video nền, track âm thanh video và ảnh/logo lớp phủ nếu có, cùng timing; không kèm model hay cấu hình máy.

Bản mẫu dùng instrumental tổng hợp 64 giây do ứng dụng tạo, không có giọng hát và không khớp với lời minh họa. Chọn nhạc thật trước khi căn AI.

## Lưu trữ và chuyển máy

- `models/omni-300m/`: model công khai đang dùng trong Minh Âm Studio, tokenizer, manifest SHA-256 và giấy phép. Không đồng bộ tự động.
- `data/media/`: file nhạc/ảnh đã nhập và metadata. Reload trên cùng máy có thể phát lại mà không chọn lại file.
- `data/projects/<id>/current.json`: bản hiện tại có mã kiểm tra toàn vẹn. Ghi qua tệp tạm, đồng bộ nội dung rồi đổi tên để giảm nguy cơ tệp bị ghi dở.
- `data/sources/<id>/`: take gốc, version WAV và report của workspace Nguồn nhạc; không bị dọn bởi công cụ media/jobs.
- `data/references/<id>.json`: reference profile (bands/metrics), không lưu audio.
- `data/projects/<id>/backups/`: bản dự phòng; mặc định giữ tối đa 20 bản. Các đợt sửa tự động giữ bản cũ khoảng 15 giây/lần; lưu thủ công và khôi phục cũng giữ snapshot.
- `machine/settings.json`: cấu hình riêng của máy (bộ xử lý mặc định, số bản dự phòng). Không đưa vào gói dự án.
- `data/jobs/`: đầu ra video và kết quả công cụ âm thanh (WAV). Các file PCM trung gian được xóa sau tác vụ; MP4 và WAV hoàn tất được giữ lại cho tới khi bạn dọn trong **Máy này → Dung lượng & dọn dẹp**.
- Danh sách dự án được giữ trên ổ đĩa và cache trong trình duyệt. Thay đổi được giữ thêm vào bản nháp trình duyệt, sau đó ghi lên ổ đĩa theo đợt ngắn. Dòng trạng thái phân biệt đang chờ, đã lưu ổ đĩa và mất kết nối.
- **Lưu dự án** ghi thủ công và tải thêm JSON. JSON chứa tham chiếu media nên không đủ để chuyển máy độc lập. Dùng **Xuất → Đóng gói dự án + media** để tải `.luma.zip`, rồi **Mở file dự án** trên máy đích. Gói được kiểm tra CRC/SHA-256, nhập thành ID dự án và media mới để không đè bản cũ.
- Định dạng gói dự án .luma v1 dùng ZIP không nén (media thường đã nén): nhạc, tối đa 12 ảnh slideshow hoặc một ảnh/video nền, âm thanh video và ảnh/logo lớp phủ (tối đa 32 entry). Giới hạn mỗi media 512 MiB, metadata 4 MB; không hỗ trợ ZIP64, ZIP mật khẩu hoặc ZIP tùy ý do công cụ khác tạo. Chỉ nhận đúng các tệp khai báo trong manifest.
- Nút đồng hồ cạnh phần lưu mở **Bản lưu & khôi phục**. Khôi phục tạo bản hiện tại mới và giữ nội dung trước đó; có thể quay lại từ lịch sử. Nếu bản hiện tại lỗi, app tìm bản dự phòng hợp lệ để đọc. Nếu có bản nháp mới hơn trong trình duyệt, app giữ lại để phục hồi hoặc tạo bản riêng khi có xung đột.
- **Máy này** trên trang dự án quản lý lựa chọn CPU/GPU, số bản dự phòng và dung lượng. Mục **Dung lượng & dọn dẹp** liệt kê media không dùng, kết quả công cụ âm thanh và video đã xuất; chỉ xóa sau khi xác nhận. Media đang được bản hiện tại hoặc bất kỳ bản dự phòng còn giữ nào dùng, file mới hơn 10 phút và tác vụ đang chạy luôn được bảo vệ. Nếu có dự án/bản dự phòng không đọc được, dọn media sẽ bị chặn. Short MP4 được tính vào nhóm video (kể cả sau khi khởi động lại server), không bị xóa bởi nút dọn kết quả âm thanh. Số video trong mục dọn là số lượt xuất/thư mục kết quả, một lượt có thể gồm hai short. Các lựa chọn này giữ nguyên khi nhập dự án từ máy khác.
- Chưa có đồng bộ OneDrive tự động, bộ cài desktop hoặc quản lý dung lượng tự động; dùng **Máy này → Dung lượng & dọn dẹp** để dọn thủ công. Có thể lưu gói `.luma.zip` vào thư mục đồng bộ của bạn để chuyển thủ công; model cần cài riêng trên mỗi máy. Không di chuyển/xóa kho media trong khi đang dùng dự án.
- Có thể đặt `LUMA_DATA_DIR` và `LUMA_CONFIG_DIR` trước khi chạy để chọn kho dữ liệu và cấu hình riêng. Mặc định là thư mục `data` và `machine` trong LumaStudio. Không đổi các đường dẫn khi server đang chạy.

## Giới hạn hiện tại

- Lời nhập phải khớp nội dung và thứ tự trong bài; chưa tự chép lời bằng ASR. Tách vocal/beat dùng model HT-Demucs riêng, cài tùy chọn theo hướng dẫn ở trên.
- Căn bằng CTC là bản đầu: tiếng hát kéo dài, bè, nhạc nền lớn và lời thiếu/thừa có thể lệch. Mốc cuối từ hiện bám phần phát âm model nhận được, nên cần kiểm tra các nốt ngân trước khi xuất. Không bảo đảm ngang chất lượng của ứng dụng tham khảo trên mọi bài.
- Tối đa 10 phút cho một file xử lý; bài quá nhiều ký tự có thể cần chia nhỏ để giới hạn bộ nhớ. Bước căn lời giới hạn khoảng 512 MB cho ma trận căn + trace; bài vượt mức sẽ báo cần chia nhỏ.
- Hai track âm thanh chỉ có bật/tắt, chưa có volume/pan riêng. Khi bật cả hai, tín hiệu được cộng trực tiếp (normalize=0) nên có thể tăng đỉnh; hãy nghe thử trước khi xuất.
- **Kiểm tra chất lượng** là heuristic DSP reference-free, không phải model chất lượng đã huấn luyện. Các model phổ biến hiện nay (NISQA, DNSMOS, SQUIM) chỉ dành cho speech; ViSQOL/PEAQ cần bản gốc để so sánh; FAD cần một tập tham chiếu. Cảnh báo hiss/transient có thể nhầm với trống, cymbal hoặc hiệu ứng cố ý; luôn nghe kiểm tra. Công cụ chưa xác định được file có phải do AI tạo hay không. **Chuẩn hóa âm lượng** chỉ xử lý một file, không thay thế mix/EQ; khi phải hạ nhiều đỉnh, loudness thực tế có thể thấp hơn mục tiêu một chút. Export MP4 vẫn dùng AAC 192 kbps và chưa có limiter trên mix cuối.
- Lớp phủ hiện hỗ trợ một lớp (văn bản hoặc ảnh/logo) tại một thời điểm; đã có font, căn chữ và animation riêng nhưng chưa có nhiều lớp xếp chồng.
- Slideshow chỉ nhận ảnh tĩnh PNG/JPG/WebP/SVG, tối đa 12 ảnh; khung/màu/chuyển động dùng chung cho cả slideshow, chưa chỉnh riêng từng ảnh. GIF động và video không nằm trong slideshow. Ảnh cuối tự kéo dài đến hết bài nếu tổng thời lượng ngắn hơn; nếu tổng dài hơn, phần vượt thời lượng bài bị cắt.
- Video nền chỉ nhận khung/màu, không cắt đoạn hoặc đổi tốc độ để tránh lệch audio đã tách. Nếu cần cắt/tăng tốc video, hãy xử lý trước khi thêm vào dự án.
- Một tác vụ AI hoặc render tại một thời điểm. Hủy tác vụ để dừng xử lý và giải phóng lượt chạy.
- Nguồn nhạc chỉ là nơi phán đoán/duyệt; không phải DAW. Take gốc bất biến, version render lại từ take; report/spectrogram có thể khá lớn nhưng không nhúng vào `source.json`. Nguồn nhạc không bị dọn bởi công cụ dọn media/jobs.
- Section report hiện là kết quả trong phiên/job, chưa lưu thành report vĩnh viễn. Xóa reference profile đang được version Match EQ tham chiếu sẽ làm lần render lại version đó không tìm thấy profile; version đã render vẫn còn.
- GPU DirectML hiện dùng cho phần inference model trên Windows; một số toán tử và bước CTC vẫn chạy CPU. GPU không bảo đảm nhanh hơn trong mọi trường hợp, nhất là lượt khởi tạo đầu. Engine thực tế được ghi vào kết quả. Renderer MP4 vẫn dùng CPU.
- **Cắt short từ MP4** mã hóa lại video; crop 9:16 có thể cắt mất chữ/watermark ở mép. **Short từ dự án** chậm hơn và chưa cho kéo crop tự do; không có AI upscale, nhận diện chorus hay caption tự động.
- Video nền được tua theo từng khung hình khi xuất, nên render có thể chậm hơn ảnh nền. Lịch sử Undo/Redo không lưu qua reload hoặc đổi dự án; không hoàn tác file media. Chọn lại file nhạc sẽ bắt đầu lịch sử chỉnh sửa mới.
- Cửa sổ tác vụ có thể theo dõi/hủy trong phiên đang mở. Khởi động lại server sẽ mất danh sách tác vụ trong RAM; media và MP4 đã hoàn tất vẫn ở trên ổ đĩa.

## Cài lại trên máy khác

```powershell
$env:ONNXRUNTIME_NODE_INSTALL = 'skip'
npm ci
npm run setup:model
npm start
```

Lần cài cần mạng để tải npm dependencies và model khoảng 647 MiB. Script model ghim revision công khai và SHA-256/kích thước từng file rồi mới đổi tên file tải tạm. Sau khi cài xong, xử lý không cần API bên ngoài.

## Mã nguồn

- `src/app.js`: giao diện, dự án, media, hai track âm thanh, vị trí/kéo chữ, lớp phủ và điều phối tác vụ.
- `src/store.js`: schema v1 tương thích dự án cũ, xác thực và lưu metadata.
- `src/audio-engine.js`: instrumental mẫu, waveform, phân tích phổ, gain/mute hai track và vẽ sóng.
- `src/scene.js`, `src/render.js`, `render.html`: phần dựng cảnh dùng chung cho preview/video và video nền, gồm layout/animation lời, watermark và lớp phủ.
- `src/workflow.js`: giao tiếp API local và tiến độ/hủy tác vụ.
- `src/editing.js`: lịch sử hoàn tác, ràng buộc timing và tách/gộp câu.
- `src/timeline.js`, `src/editor-tools.css`: zoom, kéo timing từ, waveform theo vùng, điều khiển lặp và giao diện chỉnh sửa.
- `src/library.js`, `src/library.css`: thư viện dự án, hàng chờ tự lưu, bản nháp và bảo toàn hai bản khi xung đột.
- `backend/project-store.mjs`: ghi JSON qua tệp tạm, revision, bản dự phòng và cấu hình máy riêng.
- `backend/project-package.mjs`: đóng gói/nhập media theo luồng (nhạc, nền, âm thanh video, lớp phủ), checksum và kiểm tra cấu trúc gói.
- `backend/alignment.mjs`: tokenizer, ONNX inference theo đoạn và CTC forced alignment trong worker.
- `backend/audio-filters.mjs`: lọc nhiễu, nối file và crossfade bằng FFmpeg.
- `backend/audio-analysis.mjs`: phân tích DSP chất lượng âm thanh, cảnh báo nhiễu/clipping/phase và xuất spectrogram.
- `backend/audio-master.mjs`: chuẩn hóa loudness/true peak bằng FFmpeg `loudnorm` hai lượt, xuất WAV 16-bit, WAV 24-bit, WAV Float32 hoặc FLAC 24-bit.
- `backend/demucs.mjs`, `backend/separation-worker.mjs`: tách nguồn HT-Demucs với overlap-add và chọn CPU/DirectML.
- `backend/render.mjs`: renderer headless, FFT offline, mix track âm thanh và mã hóa MP4.
- `backend/source-store.mjs`: lưu bộ take/version/report trong `data/sources`, revision + atomic JSON.
- `backend/reference-store.mjs`: lưu reference profile trong `data/references`, không lưu audio.
- `backend/section-report.mjs`: phân tích năng lượng theo cửa sổ và flag heuristic.
- `backend/vocal-qc.mjs`: QC sibilance, jitter cao độ và hơi thở trên vocal stem.
- `backend/take-compare.mjs`: căn envelope take và tính bảng xếp hạng tham khảo.
- `backend/source-tools.mjs`: render chuỗi bước version, quickMetrics và adopt master sang media.
- `src/sources.js`, `src/sources.css`: workspace Nguồn nhạc.
- `src/ui-format.js`: icon/escape/time/storageSize dùng chung.
- `backend/shorts.mjs`: cắt 1–2 short từ MP4 bằng FFmpeg, crop 9:16/1:1/16:9 và giữ audio.
- `backend/storage.mjs`: thống kê dung lượng media/job và dọn media không dùng, kết quả công cụ âm thanh, video cũ theo xác nhận.
- `backend/api.mjs`, `server.mjs`: kho media, trích âm thanh video, hàng tác vụ, tải video và static server chỉ nghe loopback.

Chạy `npm run check` để kiểm tra cú pháp; `npm test` chạy kiểm thử hồi quy lưu trữ/khôi phục và lọc nhiễu bằng dữ liệu giả lập trong thư mục tạm, không dùng dữ liệu thật. Xem `THIRD_PARTY.md` cho nguồn model và thư viện.

## Phím tắt chỉnh sửa

| Phím | Tác dụng |
|---|---|
| Space | Phát / tạm dừng |
| Ctrl/⌘ + Z | Hoàn tác |
| Ctrl/⌘ + Shift + Z; Ctrl + Y | Làm lại |
| ← / → | Tua 0,1 giây; giữ Shift để tua 1 giây |
| Alt + ← / → | Dịch từ đang chọn 0,02 giây; giữ Shift để dịch 0,1 giây |
| + / − | Zoom timeline |
| F | Zoom vừa câu đang chọn |
| R | Bật/tắt lặp vùng đã chọn |
| I / O | Đặt điểm vào / ra tại vị trí phát |
| Escape | Hủy kéo từ nếu có, dừng phát, tắt lặp |
| ? | Mở bảng phím tắt |

Phím tắt không chặn thao tác nhập chữ/số trong ô nhập. Khi Tab vào clip từ hoặc đầu kéo, dùng mũi tên để chỉnh và Enter/Space để nghe từ. Vùng lặp, zoom và lựa chọn hiện tại là trạng thái giao diện, không ảnh hưởng khoảng xuất video.
