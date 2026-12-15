import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';
import bundled from 'ffmpeg-static';

const execute = promisify(execFile);
const ffmpeg = process.env.FFMPEG_BIN || (bundled && existsSync(bundled) ? bundled : 'ffmpeg');
export default ffmpeg;

let inventory;
export function ffmpegCapabilities() {
  inventory ??= Promise.all(['-version', '-filters', '-encoders'].map(option =>
    execute(ffmpeg, ['-hide_banner', option], { windowsHide: true, timeout: 5000 })
  )).then(([version, filters, encoders]) => ({
    available: true,
    version: version.stdout.split(/\r?\n/, 1)[0],
    filters: [...filters.stdout.matchAll(/^\s*[TSC.]{2,3}\s+(\w+)\s+/gm)].map(match => match[1]),
    encoders: [...encoders.stdout.matchAll(/^\s*[VAS][FSDX.B]{5}\s+(\w+)\s+/gm)].map(match => match[1])
  })).catch(() => ({ available: false, version: null, filters: [], encoders: [] }));
  return inventory;
}
