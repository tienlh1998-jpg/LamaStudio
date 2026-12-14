import path from 'node:path';

const ASPECTS = {
  '9:16': { width: 1080, height: 1920, ratio: 9 / 16 },
  '1:1': { width: 1080, height: 1080, ratio: 1 },
  '16:9': { width: 1920, height: 1080, ratio: 16 / 9 }
};
const MAX_SHORT_SECONDS = 120;

function clamp(value, min, max) { return Math.max(min, Math.min(max, value)); }

export async function cutShorts({ inputPath, outputDir, segments, runFFmpeg, signal, onProgress = () => {} }) {
  if (typeof inputPath !== 'string' || !inputPath) throw new Error('File video nguồn không hợp lệ.');
  if (typeof outputDir !== 'string' || !outputDir) throw new Error('Thư mục kết quả không hợp lệ.');
  if (typeof runFFmpeg !== 'function') throw new Error('Bộ xử lý video chưa sẵn sàng.');
  if (!Array.isArray(segments) || segments.length < 1 || segments.length > 2) throw new Error('Chỉ hỗ trợ 1–2 short mỗi lượt.');

  const files = [];
  for (const [index, segment] of segments.entries()) {
    if (!segment || typeof segment !== 'object') throw new Error('Thông tin short không hợp lệ.');
    const start = Number(segment.start); const end = Number(segment.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) throw new Error('Thời gian short không hợp lệ.');
    const duration = end - start;
    if (duration < .5 || duration > MAX_SHORT_SECONDS) throw new Error(`Mỗi short cần dài từ 0,5 đến ${MAX_SHORT_SECONDS} giây.`);
    const aspect = ASPECTS[segment.aspect] ? segment.aspect : '9:16';
    const settings = ASPECTS[aspect];
    const cropX = clamp(Number(segment.cropX) || 0, 0, 1);
    const cropY = clamp(Number(segment.cropY) || 0, 0, 1);
    let filter;
    if (aspect === '16:9') {
      filter = `scale=${settings.width}:${settings.height}:force_original_aspect_ratio=decrease,pad=${settings.width}:${settings.height}:(ow-iw)/2:(oh-ih)/2:color=black`;
    } else {
      filter = `crop=w=min(iw\\,ih*${settings.ratio}):h=min(ih\\,iw/${settings.ratio}):x=(iw-ow)*${cropX}:y=(ih-oh)*${cropY},scale=${settings.width}:${settings.height}`;
    }
    const outputPath = path.join(outputDir, `short-${index + 1}.mp4`);
    const progressStart = 4 + (index / segments.length) * 92;
    const progressEnd = 4 + ((index + 1) / segments.length) * 92;
    await runFFmpeg([
      '-y', '-ss', String(start), '-i', inputPath, '-t', String(duration),
      '-map', '0:v:0', '-map', '0:a:0?',
      '-vf', filter, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', outputPath
    ], signal, { duration, progressStart, progressEnd, message: `Đang cắt short ${index + 1}/${segments.length}`, onProgress });
    files.push({
      key: `short-${index + 1}`,
      filename: `short-${index + 1}.mp4`,
      mime: 'video/mp4',
      format: `MP4 · ${settings.width}×${settings.height}`,
      duration,
      width: settings.width,
      height: settings.height
    });
  }
  return files;
}
