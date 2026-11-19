import { Router, type IRouter } from "express";
import { spawn } from "child_process";
import fs from "fs";
import path from "path";
import os from "os";
import crypto from "crypto";
import { resolveApiAssetPath } from "../lib/paths";

const LINKS_FILE = resolveApiAssetPath("assets", "links.txt");

const router: IRouter = Router();
const PASSWORD = "burningtheground";
const MAX_ARCHIVE_CACHE_ENTRIES = 8;
const WAYBACK_REQUEST_INTERVAL_MS = 5_000;

let allowedUrlsCache: Set<string> | null = null;
let waybackQueue: Promise<void> = Promise.resolve();
let nextWaybackRequestAt = 0;

function getAllowedUrls(): Set<string> {
  if (allowedUrlsCache) return allowedUrlsCache;
  const content = fs.readFileSync(LINKS_FILE, "utf-8");
  allowedUrlsCache = new Set(
    content
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.length > 0),
  );
  return allowedUrlsCache;
}

function isAllowedUrl(url: string): boolean {
  return getAllowedUrls().has(url);
}

function urlToTempDir(url: string): string {
  const hash = crypto.createHash("md5").update(url).digest("hex");
  return path.join(os.tmpdir(), `btg-${hash}`);
}

function cleanupArchiveCache(excludeDir?: string): void {
  const cacheEntries = fs.readdirSync(os.tmpdir(), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith("btg-"))
    .map((entry) => {
      const fullPath = path.join(os.tmpdir(), entry.name);
      try {
        return { fullPath, modifiedAt: fs.statSync(fullPath).mtimeMs };
      } catch {
        return null;
      }
    })
    .filter((entry): entry is { fullPath: string; modifiedAt: number } => entry !== null)
    .sort((a, b) => b.modifiedAt - a.modifiedAt);

  const keep = new Set(
    cacheEntries.slice(0, MAX_ARCHIVE_CACHE_ENTRIES).map((entry) => entry.fullPath),
  );

  for (const entry of cacheEntries) {
    if (entry.fullPath === excludeDir || keep.has(entry.fullPath)) continue;
    try {
      fs.rmSync(entry.fullPath, { recursive: true, force: true });
    } catch {
      // Another request may be using or removing this cache entry.
    }
  }
}

async function downloadFile(url: string, destPath: string): Promise<void> {
  // Wayback reports connection refusals when its per-IP limits are exceeded.
  // Serialize archive downloads and keep comfortably below 15 requests/minute.
  const previousRequest = waybackQueue;
  let releaseQueue!: () => void;
  waybackQueue = new Promise<void>((resolve) => {
    releaseQueue = resolve;
  });

  await previousRequest;
  try {
    const waitMs = Math.max(0, nextWaybackRequestAt - Date.now());
    if (waitMs > 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, waitMs));
    }
    nextWaybackRequestAt = Date.now() + WAYBACK_REQUEST_INTERVAL_MS;

    const secureUrl = url.replace(/^http:/i, "https:");
    let response: Response;
    try {
      response = await fetch(secureUrl, {
        headers: {
          "User-Agent": "Mozilla/5.0 (compatible; BTG-Browser/1.0)",
          Accept: "*/*",
        },
        redirect: "follow",
      });
    } catch (err: unknown) {
      const cause = err instanceof Error && "cause" in err ? err.cause : undefined;
      const causeMessage = cause instanceof Error
        ? `${cause.message}${"code" in cause ? ` (${String(cause.code)})` : ""}`
        : err instanceof Error
          ? err.message
          : String(err);
      throw new Error(`Could not connect to web.archive.org over HTTPS. ${causeMessage}`);
    }

    if (!response.ok) {
      const retryAfter = response.headers.get("Retry-After");
      const retryMessage = response.status === 429 && retryAfter
        ? ` Retry after ${retryAfter} seconds.`
        : "";
      throw new Error(
        `Wayback download failed: ${response.status} ${response.statusText}.${retryMessage}`,
      );
    }
    const buffer = await response.arrayBuffer();
    fs.writeFileSync(destPath, Buffer.from(buffer));
  } finally {
    releaseQueue();
  }
}

async function extractRar(rarPath: string, destDir: string): Promise<void> {
  const tryExtract = (withPassword: boolean) =>
    new Promise<void>((resolve, reject) => {
      fs.mkdirSync(destDir, { recursive: true });
      const args = ["-force-overwrite", "-output-directory", destDir];
      if (withPassword) args.push("-password", PASSWORD);
      args.push(rarPath);
      const proc = spawn("unar", args);
      let stderr = "";
      proc.stderr.on("data", (d: Buffer) => { stderr += d.toString(); });
      proc.stdout.on("data", () => {});
      proc.on("close", (code) => {
        const extracted = fs.existsSync(destDir) && fs.readdirSync(destDir).length > 0;
        if (code === 0 || extracted) {
          resolve();
        } else {
          reject(new Error(`unar exited ${code}: ${stderr.slice(-300)}`));
        }
      });
      proc.on("error", reject);
    });

  try {
    await tryExtract(true);
  } catch {
    await tryExtract(false);
  }
}

function findFile(dir: string, filename: string): string | null {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = findFile(full, filename);
      if (found) return found;
    } else if (entry.name.toLowerCase() === filename.toLowerCase()) {
      return full;
    }
  }
  return null;
}

function findAllByExt(dir: string, ext: string): string[] {
  const results: string[] = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...findAllByExt(full, ext));
    } else if (entry.name.toLowerCase().endsWith(ext.toLowerCase())) {
      results.push(full);
    }
  }
  return results;
}

function parseInfoTxt(content: string): { firstLine: string; sideALines: string[] } {
  const lines = content.split(/\r?\n/);
  const firstLine = lines[0]?.trim() ?? "";
  const sideALines: string[] = [];
  let inSideA = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^SIDE\s+A\b/i.test(trimmed)) { inSideA = true; continue; }
    if (inSideA) {
      if (/^VINYL\s+GRADE\b/i.test(trimmed)) break;
      sideALines.push(trimmed);
    }
  }
  return { firstLine, sideALines };
}

async function downloadAndExtract(url: string): Promise<{ tempDir: string }> {
  const tempDir = urlToTempDir(url);
  const rarPath = path.join(tempDir, "archive.rar");
  const extractDir = path.join(tempDir, "extracted");
  cleanupArchiveCache(tempDir);
  const extractedExists = fs.existsSync(extractDir) && fs.readdirSync(extractDir).length > 0;
  if (!extractedExists) {
    fs.mkdirSync(tempDir, { recursive: true });
    await downloadFile(url, rarPath);
    await extractRar(rarPath, extractDir);
  }
  return { tempDir };
}

async function getFlacBitDepth(flacPath: string): Promise<number> {
  return new Promise((resolve) => {
    const proc = spawn("ffprobe", [
      "-v", "quiet",
      "-select_streams", "a:0",
      "-show_entries", "stream=bits_per_raw_sample",
      "-of", "default=noprint_wrappers=1:nokey=1",
      flacPath,
    ]);
    let out = "";
    proc.stdout.on("data", (d: Buffer) => { out += d.toString(); });
    proc.on("close", () => {
      const depth = parseInt(out.trim(), 10);
      resolve(isNaN(depth) ? 0 : depth);
    });
    proc.on("error", () => resolve(0));
  });
}

async function convertFlacToVorbis(inputPath: string, outputPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    const proc = spawn("ffmpeg", [
      "-y", "-i", inputPath,
      "-map_metadata", "0",
      "-vn",
      "-c:a", "libvorbis",
      "-b:a", "192k",
      "-ar", "44100",
      outputPath,
    ]);
    let stderr = "";
    proc.stderr.on("data", (d: Buffer) => { stderr += d.toString(); });
    proc.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exited ${code}: ${stderr.slice(-500)}`));
    });
    proc.on("error", reject);
  });
}

router.post("/fetch-info", async (req, res) => {
  const { url } = req.body as { url?: string };
  if (!url) { res.status(400).json({ error: "url is required" }); return; }
  if (!isAllowedUrl(url)) { res.status(403).json({ error: "URL not in the allowed links list" }); return; }

  try {
    const { tempDir } = await downloadAndExtract(url);
    const extractDir = path.join(tempDir, "extracted");

    const infoPath = findFile(extractDir, "info.txt");
    if (!infoPath) { res.status(404).json({ error: "info.txt not found in archive" }); return; }

    const content = fs.readFileSync(infoPath, "utf-8");
    const { firstLine, sideALines } = parseInfoTxt(content);

    let imageBase64: string | null = null;
    const imgPath = findFile(extractDir, "folder.jpg") ?? findFile(extractDir, "Folder.jpg") ?? findFile(extractDir, "cover.jpg");
    if (imgPath) {
      imageBase64 = fs.readFileSync(imgPath).toString("base64");
    }

    const flacFiles = findAllByExt(extractDir, ".flac");
    const mp3Files = findAllByExt(extractDir, ".mp3");

    const audioFiles: { name: string; ext: string; bitDepth: number }[] = [];
    for (const f of flacFiles) {
      const bitDepth = await getFlacBitDepth(f);
      audioFiles.push({ name: path.relative(extractDir, f), ext: "flac", bitDepth });
    }
    for (const f of mp3Files) {
      audioFiles.push({ name: path.relative(extractDir, f), ext: "mp3", bitDepth: 0 });
    }

    res.json({ url, firstLine, sideALines, imageBase64, audioFiles });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: message });
  }
});

router.post("/download-opus", async (req, res) => {
  const { url, file } = req.body as { url?: string; file?: string };
  if (!url || !file) { res.status(400).json({ error: "url and file are required" }); return; }
  if (!isAllowedUrl(url)) { res.status(403).json({ error: "URL not in the allowed links list" }); return; }

  const normalizedFile = path.normalize(file);
  if (normalizedFile.startsWith("..") || path.isAbsolute(normalizedFile)) {
    res.status(400).json({ error: "Invalid file path" }); return;
  }

  try {
    const { tempDir } = await downloadAndExtract(url);
    const extractDir = path.join(tempDir, "extracted");
    const flacPath = path.join(extractDir, normalizedFile);

    if (!flacPath.startsWith(extractDir) || !fs.existsSync(flacPath)) {
      res.status(404).json({ error: "File not found" }); return;
    }

    // Keep this separate from the old Opus-in-Ogg cache. The file extension is
    // the same, but the codec is intentionally Vorbis for wider set-top-box
    // compatibility.
    const convertDir = path.join(tempDir, "converted-vorbis");
    const relOgg = normalizedFile.replace(/\.flac$/i, ".ogg");
    const outputPath = path.join(convertDir, relOgg);

    if (!fs.existsSync(outputPath)) {
      await convertFlacToVorbis(flacPath, outputPath);
    }

    const outputName = path.basename(relOgg);
    res.set({
      "Content-Type": "audio/ogg",
      "Content-Disposition": `attachment; filename="${outputName}"`,
      "Content-Length": fs.statSync(outputPath).size,
    });
    fs.createReadStream(outputPath).pipe(res);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: message });
  }
});

router.post("/download-mp3", async (req, res) => {
  const { url, file } = req.body as { url?: string; file?: string };
  if (!url || !file) { res.status(400).json({ error: "url and file are required" }); return; }
  if (!isAllowedUrl(url)) { res.status(403).json({ error: "URL not in the allowed links list" }); return; }

  const normalizedFile = path.normalize(file);
  if (normalizedFile.startsWith("..") || path.isAbsolute(normalizedFile)) {
    res.status(400).json({ error: "Invalid file path" }); return;
  }

  try {
    const { tempDir } = await downloadAndExtract(url);
    const extractDir = path.join(tempDir, "extracted");
    const mp3Path = path.join(extractDir, normalizedFile);

    if (!mp3Path.startsWith(extractDir) || !fs.existsSync(mp3Path)) {
      res.status(404).json({ error: "File not found" }); return;
    }

    const outputName = path.basename(mp3Path);
    res.set({
      "Content-Type": "audio/mpeg",
      "Content-Disposition": `attachment; filename="${outputName}"`,
      "Content-Length": fs.statSync(mp3Path).size,
    });
    fs.createReadStream(mp3Path).pipe(res);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: message });
  }
});

export default router;
