// craftsman-ignore: TS001,TS003
// 工作记录截图：服务期间每拍一张就后台上传（留本地直到成功），避免蓝屏/崩溃后整段证据丢失。
// 上传失败自动保留本地，下一张/结束时重试；服务结束后再补传剩余文件并生成合并长图。
import { desktopCapturer, app, screen } from 'electron';
import path from 'path';
import fs from 'fs';
import { store } from './store';
import { getServerUrl } from './config';

let sessionId: string | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let capturing = false;
let flushing = false;
let paused = false;

// 暂停期间加密截图间隔（分钟）：验证陪玩是否真的在等，而不是偷偷打单
const PAUSE_INTERVAL_MINUTES = 1;

const DEFAULT_CAPTURE_CONFIG = {
  intervalMinMinutes: 12,
  intervalMaxMinutes: 18,
  firstDelayMinMinutes: 1,
  firstDelayMaxMinutes: 3,
  blackJpegKb: 15,
};
let captureConfig = { ...DEFAULT_CAPTURE_CONFIG };

function localDir(sid: string): string {
  return path.join(app.getPath('userData'), 'captures', sid);
}

// capture.log 以前只增不减，装几个月能堆到几十兆。超过 512KB 就只留最后一段。
const CAPTURE_LOG_MAX_BYTES = 512 * 1024;

function captureLogPath(): string {
  return path.join(app.getPath('userData'), 'captures', 'capture.log');
}

function log(msg: string) {
  try {
    const file = captureLogPath();
    if (fs.existsSync(file) && fs.statSync(file).size > CAPTURE_LOG_MAX_BYTES) {
      const raw = fs.readFileSync(file, 'utf-8');
      fs.writeFileSync(file, raw.slice(-CAPTURE_LOG_MAX_BYTES / 2));
    }
    fs.appendFileSync(file, `${new Date().toISOString().slice(11, 23)} ${msg}\n`);
  } catch {}
}

/**
 * 黑屏 / 看不清的截图检测（不再只看压缩后大小）：
 * 锁屏、息屏、全屏独占游戏抓不到画面时，JPEG 可能仍有三五十 KB，但整张图又暗又平。
 * 这里用缩略图像素判断平均亮度和亮像素占比；正常较暗的游戏界面（有明显文字/场景对比）不会误判。
 */
function looksUnreadable(image: any, jpeg: Buffer): boolean {
  if (!jpeg.length) return true;
  try {
    if (typeof image.isEmpty === 'function' && image.isEmpty()) return true;
    const small = image.resize({ width: 64, height: 36 });
    const bmp: Buffer = small.toBitmap();
    if (!bmp || bmp.length < 4) return true;
    let sum = 0;
    let bright = 0;
    let count = 0;
    for (let i = 0; i + 2 < bmp.length; i += 4) {
      const b = bmp[i];
      const g = bmp[i + 1];
      const r = bmp[i + 2];
      const lum = 0.114 * b + 0.587 * g + 0.299 * r;
      sum += lum;
      if (lum >= 40) bright += 1;
      count += 1;
    }
    if (!count) return true;
    const mean = sum / count;
    const brightRatio = bright / count;
    // 整张图平均亮度低于 20（0-255），或者又暗（<36）又几乎没有亮像素（<3%），视为不可用
    return mean < 20 || (mean < 36 && brightRatio < 0.03);
  } catch {
    return jpeg.length < captureConfig.blackJpegKb * 1024;
  }
}

function fmtName(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}.jpg`;
}

async function takeShot(): Promise<void> {
  if (!sessionId || capturing || flushing) return;
  capturing = true;
  try {
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: 1280, height: 720 },
    });
    // 多屏时固定优先抓 Windows 主显示器；desktopCapturer 的 sources 顺序不保证第一个就是主屏，
    // 之前抓到的副屏如果息屏/关闭，整张截图就是黑的。
    let primaryDisplayId = '';
    try {
      primaryDisplayId = String(screen.getPrimaryDisplay().id);
    } catch { /* 非图形环境兜底 */ }
    const primary =
      sources.find((s: any) => String(s.display_id || '') === primaryDisplayId && primaryDisplayId) ||
      sources[0];
    if (!primary || !primary.thumbnail) {
      log('no screen source');
      return;
    }
    const jpeg = primary.thumbnail.toJPEG(60);
    if (!jpeg.length) {
      // 空 buffer 不能再写成本地 0 字节 .jpg（旧逻辑会把它当正常截图上传）
      log('empty thumbnail, skip');
      return;
    }
    const black = looksUnreadable(primary.thumbnail, jpeg);

    // 本地保存：文件名 = 实际截图时间；黑屏/看不清加 _black 后缀
    const dir = localDir(sessionId);
    fs.mkdirSync(dir, { recursive: true });
    const name = fmtName(new Date()).replace('.jpg', black ? '_black.jpg' : '.jpg');
    fs.writeFileSync(path.join(dir, name), jpeg);
    log(`saved ${name} size=${jpeg.length} black=${black}`);
    // 立即后台上传这一张（成功后删除本地）。原先攒到服务结束才传，蓝屏/断电就全丢。
    const sid = sessionId;
    if (sid) void flushUploadFor(sid);
  } catch (err: any) {
    log('shot error: ' + (err.message || err));
  } finally {
    capturing = false;
    scheduleNext();
  }
}

async function fetchCaptureConfig(): Promise<void> {
  try {
    const token = store.get('token') as string;
    if (!token) return;
    const keys = 'capture.interval_min_minutes,capture.interval_max_minutes,capture.first_delay_min_minutes,capture.first_delay_max_minutes,capture.black_jpeg_kb';
    const res = await fetch(`${getServerUrl()}/api/config?keys=${encodeURIComponent(keys)}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return;
    const json: any = await res.json();
    const d = json?.data || {};
    const num = (v: any, def: number) => (typeof v === 'number' && Number.isFinite(v) ? v : def);
    captureConfig = {
      intervalMinMinutes: num(d['capture.interval_min_minutes'], DEFAULT_CAPTURE_CONFIG.intervalMinMinutes),
      intervalMaxMinutes: num(d['capture.interval_max_minutes'], DEFAULT_CAPTURE_CONFIG.intervalMaxMinutes),
      firstDelayMinMinutes: num(d['capture.first_delay_min_minutes'], DEFAULT_CAPTURE_CONFIG.firstDelayMinMinutes),
      firstDelayMaxMinutes: num(d['capture.first_delay_max_minutes'], DEFAULT_CAPTURE_CONFIG.firstDelayMaxMinutes),
      blackJpegKb: num(d['capture.black_jpeg_kb'], DEFAULT_CAPTURE_CONFIG.blackJpegKb),
    };
  } catch {
    // keep local defaults
  }
}

function scheduleNext(): void {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  if (!sessionId) return;
  const min = paused ? PAUSE_INTERVAL_MINUTES : captureConfig.intervalMinMinutes;
  const max = paused ? PAUSE_INTERVAL_MINUTES + 1 : captureConfig.intervalMaxMinutes;
  const delay = (min + Math.random() * (max - min)) * 60 * 1000;
  timer = setTimeout(takeShot, delay);
}

export async function startCapture(sid: string): Promise<void> {
  // 先清理定时器但保留旧 session 本地文件（不触发上传，新 session 开始）
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  sessionId = sid;
  paused = false;
  log(`START session=${sid}`);
  // 拉取后台截图配置（失败则用本地默认值）
  await fetchCaptureConfig();
  // 首张延迟（默认 1-3 分钟，刚开局截图无意义）
  const firstDelay = (captureConfig.firstDelayMinMinutes + Math.random() * (captureConfig.firstDelayMaxMinutes - captureConfig.firstDelayMinMinutes)) * 60 * 1000;
  timer = setTimeout(takeShot, firstDelay);
}

/** 到点后由服务端提醒：立即补拍一张，专门抓超时继续打单。 */
export function captureNow(): void {
  if (!sessionId) return;
  void takeShot();
}

/** 点暂停：立即截一张 + 之后按加密间隔继续截，用于核对是否真在等待 */
export function pauseCapture(): void {
  paused = true;
  void takeShot();
}

/** 点继续：恢复正常服务截图间隔 */
export function resumeCapture(): void {
  paused = false;
  scheduleNext();
}

/** 启动时清理 7 天前的残留截图目录（未上传成功的历史文件） */
export function cleanupStaleCaptures(): void {
  try {
    const base = path.join(app.getPath('userData'), 'captures');
    if (!fs.existsSync(base)) return;
    const now = Date.now();
    for (const d of fs.readdirSync(base)) {
      const p = path.join(base, d);
      const st = fs.statSync(p);
      if (st.isDirectory() && now - st.mtimeMs > 7 * 24 * 3600 * 1000) {
        fs.rmSync(p, { recursive: true, force: true });
        log(`cleaned stale dir ${d}`);
      }
    }
  } catch {
    /* ignore */
  }
}

/**
 * 补传所有未上传的截图（断网/被杀进程后，下次联网或开机时调用）。
 * 跳过当前正在服务的 session（避免服务中上传占用网络）。
 */
export async function flushAllPending(): Promise<void> {
  if (flushing) return;
  try {
    const base = path.join(app.getPath('userData'), 'captures');
    if (!fs.existsSync(base)) return;
    for (const d of fs.readdirSync(base)) {
      if (d === sessionId) continue; // 正在服务的 session 不传
      const p = path.join(base, d);
      if (!fs.statSync(p).isDirectory()) continue;
      const files = fs.readdirSync(p).filter((f) => f.endsWith('.jpg'));
      if (files.length === 0) {
        fs.rmSync(p, { recursive: true, force: true }); // 空目录清理
        continue;
      }
      log(`retry flush session=${d} files=${files.length}`);
      await flushUploadFor(d);
    }
  } catch (err: any) {
    log('flushAll error: ' + (err.message || err));
  }
}

/** 停止截图并等待批量上传完成（返回后服务端已收到全部截图） */
export async function stopCaptureAndFlush(): Promise<void> {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  const sid = sessionId;
  sessionId = null;
  if (!sid) return;
  log(`STOP session=${sid} — flushing...`);
  await flushUploadFor(sid);
  log('flush done');
}

/** 对指定 session 批量上传本地截图，成功后删除。串行排队，避免上一轮未传完就并发。 */
let uploadQueue: Promise<void> | null = null;
async function flushUploadFor(sid: string): Promise<void> {
  while (uploadQueue) {
    try { await uploadQueue; } catch { /* ignore */ }
  }
  const task = flushUploadForOnce(sid);
  const tracked = task.catch(() => {});
  uploadQueue = tracked;
  try {
    await task;
  } finally {
    if (uploadQueue === tracked) uploadQueue = null;
  }
}

async function flushUploadForOnce(sid: string): Promise<void> {
  const dir = localDir(sid);
  try {
    const token = store.get('token') as string;
    if (!token) {
      log('flush: no token');
      return;
    }
    const files = fs.existsSync(dir)
      ? fs
          .readdirSync(dir)
          .filter((f) => /^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}(_black)?\.jpg$/.test(f))
          .sort()
      : [];
    log(`flush: ${files.length} files`);

    for (const f of files) {
      const buf = fs.readFileSync(path.join(dir, f));
      if (!buf.length) {
        fs.unlinkSync(path.join(dir, f)); // 空文件直接清理，重试也没用
        continue;
      }
      const form = new FormData();
      // 文本字段必须在 file 之前 append：multer 只有在文件流之前才能拿到 req.body；
      // 以前 file 先 append，captureTime/blackScreen 根本传不到文件名回调，黑屏标记和真实拍摄时间都被丢了。
      const baseName = f.replace(/_black\.jpg$/, '.jpg').replace(/\.jpg$/, '');
      const sep = baseName.indexOf('_');
      const localDate = sep > 0 ? baseName.slice(0, sep) : baseName;
      const localTime = sep > 0 ? baseName.slice(sep + 1).replace(/-/g, ':') : '00:00:00';
      form.append('captureTime', `${localDate} ${localTime}`);
      form.append('blackScreen', f.includes('_black') ? 'true' : 'false');
      form.append('file', new Blob([buf], { type: 'image/jpeg' }), f);
      try {
        const res = await fetch(`${getServerUrl()}/api/sessions/${sid}/screenshots`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
          body: form,
        });
        if (res.ok) {
          fs.unlinkSync(path.join(dir, f)); // 上传成功即删除本地
        } else if (res.status === 410 || res.status === 403) {
          // 服务端明确说会话已结束 / 已无权限：停止这台机器上的旧截图定时器，
          // 否则陪玩关机/换单后还会每 10 分钟一直截、一直传（老板 2026-10-23）。
          log(`session closed/rejected status=${res.status}, stop capture`);
          if (sessionId === sid) {
            if (timer) clearTimeout(timer);
            timer = null;
            sessionId = null;
          }
          try {
            fs.rmSync(dir, { recursive: true, force: true });
          } catch {
            /* ignore */
          }
          break;
        } else {
          log(`upload ${f} failed status=${res.status}`);
          break; // 网络问题，保留剩余本地文件下次再传
        }
      } catch (err: any) {
        log(`upload ${f} error: ${err.message}`);
        break;
      }
    }
  } catch (err: any) {
    log('flush error: ' + (err.message || err));
  }
}
