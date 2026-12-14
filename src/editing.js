import { makeId } from './store.js';

const editableKeys = ['title', 'artist', 'mode', 'duration', 'template', 'aspectRatio', 'visualizer', 'style', 'lines', 'alignment', 'audioMuted', 'backgroundMuted', 'audioVolume', 'backgroundVolume', 'showSongInfo', 'showWatermark', 'watermarkText', 'overlay', 'backgroundSlides'];
const clone = value => JSON.parse(JSON.stringify(value));

export function editableSnapshot(project) {
  return Object.fromEntries(editableKeys.map(key => [key, clone(project[key] ?? null)]));
}

export class EditHistory {
  constructor(limit = 60) { this.limit = limit; this.entries = []; this.position = -1; this.group = null; this.lastChange = 0; }
  reset(project) { this.entries = [JSON.stringify(editableSnapshot(project))]; this.position = 0; this.group = null; this.lastChange = 0; }
  commit(project, group = null) {
    const value = JSON.stringify(editableSnapshot(project));
    if (this.entries[this.position] === value) return false;
    const now = Date.now();
    const combine = group && this.group === group && now - this.lastChange < 900 && this.position === this.entries.length - 1 && this.position > 0;
    this.entries.length = this.position + 1;
    if (combine) this.entries[this.position] = value;
    else { this.entries.push(value); this.position++; }
    if (this.entries.length > this.limit + 1) { this.entries.shift(); this.position--; }
    this.group = group; this.lastChange = now; return true;
  }
  get canUndo() { return this.position > 0; }
  get canRedo() { return this.position < this.entries.length - 1; }
  restore(project, direction) {
    if (direction === 'undo' ? !this.canUndo : !this.canRedo) return false;
    this.position += direction === 'undo' ? -1 : 1;
    Object.assign(project, JSON.parse(this.entries[this.position])); this.group = null; return true;
  }
}

export function refreshReviewCount(project) {
  if (project.alignment) project.alignment.reviewCount = project.lines.flatMap(line => line.words || []).filter(word => word.review).length;
}

export function wordContext(project, lineId, wordId) {
  const line = project.lines.find(item => item.id === lineId);
  const index = line?.words?.findIndex(word => word.id === wordId) ?? -1;
  if (!line || index < 0) throw new Error('Hãy chọn một từ có timing trước.');
  return { line, index, word: line.words[index], minimum: index ? line.words[index - 1].end : 0, maximum: index + 1 < line.words.length ? line.words[index + 1].start : project.duration };
}

export function adjustWord(project, lineId, wordId, change, clamp = false) {
  const { line, word, minimum, maximum } = wordContext(project, lineId, wordId);
  const minimumLength = Math.min(.02, word.end - word.start);
  let start = change.start ?? word.start; let end = change.end ?? word.end;
  if (change.delta !== undefined) {
    const delta = Math.max(minimum - word.start, Math.min(maximum - word.end, change.delta));
    start = word.start + delta; end = word.end + delta;
  } else if (clamp) {
    if (change.start !== undefined) start = Math.max(minimum, Math.min(end - minimumLength, start));
    if (change.end !== undefined) end = Math.min(maximum, Math.max(start + minimumLength, end));
  }
  if (![start, end].every(Number.isFinite) || start < minimum - .00001 || end > maximum + .00001 || end <= start) throw new Error('Timing từ cần đúng thứ tự, không chồng từ bên cạnh và nằm trong thời lượng nhạc.');
  start = +start.toFixed(4); end = +end.toFixed(4);
  if (end <= start) throw new Error('Khoảng thời gian từ quá ngắn.');
  if (word.start === start && word.end === end) return false;
  word.start = start; word.end = end; word.review = false; word.source = 'manual';
  line.start = line.words[0].start; line.end = line.words.at(-1).end; refreshReviewCount(project); return true;
}

export function splitSentence(project, lineId, boundary) {
  const index = project.lines.findIndex(line => line.id === lineId); const line = project.lines[index];
  if (!line) throw new Error('Không tìm thấy câu đã chọn.');
  const textWords = line.text.trim().split(/\s+/u).filter(Boolean);
  if (!Number.isInteger(boundary) || boundary < 1 || boundary >= textWords.length) throw new Error('Chọn một điểm tách nằm giữa hai từ.');
  const timed = Boolean(line.words?.length);
  if (timed && (line.words.length !== textWords.length || line.words.some((word, index) => word.text !== textWords[index]))) throw new Error('Lời và danh sách từ đang khác nhau. Hãy sửa hoặc chia lại timing trước khi tách câu.');
  const splitTime = line.start + (line.end - line.start) * boundary / textWords.length;
  const first = { ...line, text: textWords.slice(0, boundary).join(' '), end: timed ? line.words[boundary - 1].end : splitTime, words: timed ? line.words.slice(0, boundary) : [] };
  const second = { ...line, id: makeId(), text: textWords.slice(boundary).join(' '), start: timed ? line.words[boundary].start : splitTime, words: timed ? line.words.slice(boundary) : [] };
  project.lines.splice(index, 1, first, second); refreshReviewCount(project); return { first, second };
}

export function mergeSentence(project, lineId) {
  const index = project.lines.findIndex(line => line.id === lineId); const first = project.lines[index]; const second = project.lines[index + 1];
  if (!first || !second) throw new Error('Không có câu tiếp theo để gộp.');
  if (second.start < first.end - .001) throw new Error('Hai câu đang chồng thời gian. Chỉnh timing trước khi gộp để giữ đúng thứ tự từ.');
  const firstTimed = Boolean(first.words?.length); const secondTimed = Boolean(second.words?.length);
  if (firstTimed !== secondTimed) throw new Error('Một câu chưa có timing từng từ. Hãy căn hoặc chia timing cho câu đó trước khi gộp.');
  const merged = { ...first, text: `${first.text.trim()} ${second.text.trim()}`.trim(), end: second.end, words: firstTimed ? [...first.words, ...second.words] : [] };
  project.lines.splice(index, 2, merged); refreshReviewCount(project); return merged;
}
