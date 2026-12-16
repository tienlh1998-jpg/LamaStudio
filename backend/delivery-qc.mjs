import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execute = promisify(execFile);

export async function checkAlbumVideo(file, duration, sampleRate, signal) {
  try {
    const { stdout } = await execute(process.env.FFPROBE_BIN || 'ffprobe', ['-v', 'error',
      '-show_entries', 'stream=codec_type,codec_name,width,height,avg_frame_rate,start_time,duration,sample_rate,channels',
      '-of', 'json', file], { signal, windowsHide: true, timeout: 15000 });
    const { streams } = JSON.parse(stdout);
    const video = streams.find(stream => stream.codec_type === 'video');
    const audio = streams.find(stream => stream.codec_type === 'audio');
    const near = (actual, expected, tolerance) => actual !== undefined && Math.abs(Number(actual) - expected) <= tolerance;
    const withinTarget = video?.codec_name === 'h264' && video.width === 1920 && video.height === 1080
      && video.avg_frame_rate === '24/1' && audio?.codec_name === 'aac' && Number(audio.sample_rate) === sampleRate
      && audio.channels === 2 && near(video.start_time, 0, .04) && near(audio.start_time, 0, .04)
      && near(video.duration, duration, .08) && near(audio.duration, duration, .08)
      && near(video.duration, Number(audio.duration), .08);
    return { validation: withinTarget ? 'TECHNICAL_PASS' : 'TECHNICAL_BLOCK', streams,
      reason: withinTarget ? null : 'Video or audio stream format/timing fails delivery QC.' };
  } catch (error) {
    signal?.throwIfAborted();
    return { validation: 'NOT_VERIFIED', reason: 'FFprobe could not verify the encoded video.', diagnostic: error.code ?? 'PROBE_FAILED' };
  }
}
