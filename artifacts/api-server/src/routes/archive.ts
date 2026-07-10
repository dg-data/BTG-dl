import { Router, type IRouter } from "express";
import { spawn } from "child_process";
import fs from "fs";
import path from "path";
import os from "os";
import crypto from "crypto";
import { fileURLToPath } from "url";
import AdmZip from "adm-zip";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LINKS_FILE = path.resolve(__dirname, "../../assets/links.txt");

const router: IRouter = Router();
const PASSWORD = "burningtheground";

let allowedUrlsCache: Set<string> | null = null;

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

async function downloadFile(url: string, destPath: string): Promise<void> {
  const response = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0 (compatible; BTG-Browser/1.0)" },
    redirect: "follow",
  });
  if (!response.ok) {
    throw new Error(`Download failed: ${response.status} ${response.statusText}`);
  }
  const buffer = await response.arrayBuffer();
  fs.writeFileSync(destPath, Buffer.from(buffer));
}

async function extractRar(rarPath: string, destDir: string): Promise<void> {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(destDir, { recursive: true });
    const proc = spawn("unar", [
      "-force-overwrite",
      "-password", PASSWORD,
      "-output-directory", destDir,
      rarPath,
    ]);
    let stderr = "";
    proc.stderr.on("data", (d: Buffer) => { stderr += d.toString(); });
    proc.stdout.on("data", () => {});
    proc.on("close", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`unar exited with code ${code}: ${stderr}`));
      }
    });
    proc.on("error", reject);
  });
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

function findAllFiles(dir: string, ext: string): string[] {
  const results: string[] = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...findAllFiles(full, ext));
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
    if (/^SIDE\s+A\b/i.test(trimmed)) {
      inSideA = true;
      continue;
    }
    if (inSideA) {
      if (/^VINYL\s+GRADE\b/i.test(trimmed)) {
        break;
      }
      sideALines.push(trimmed);
    }
  }

  return { firstLine, sideALines };
}

async function downloadAndExtract(url: string): Promise<{ tempDir: string; rarPath: string }> {
  const tempDir = urlToTempDir(url);
  const rarPath = path.join(tempDir, "archive.rar");
  const extractDir = path.join(tempDir, "extracted");

  const extractedExists = fs.existsSync(extractDir) && fs.readdirSync(extractDir).length > 0;
  if (!extractedExists) {
    fs.mkdirSync(tempDir, { recursive: true });
    await downloadFile(url, rarPath);
    await extractRar(rarPath, extractDir);
  }

  return { tempDir, rarPath };
}

router.post("/fetch-info", async (req, res) => {
  const { url } = req.body as { url?: string };
  if (!url) {
    res.status(400).json({ error: "url is required" });
    return;
  }

  if (!isAllowedUrl(url)) {
    res.status(403).json({ error: "URL not in the allowed links list" });
    return;
  }

  try {
    const { tempDir } = await downloadAndExtract(url);
    const extractDir = path.join(tempDir, "extracted");

    const infoPath = findFile(extractDir, "info.txt");
    if (!infoPath) {
      res.status(404).json({ error: "info.txt not found in archive" });
      return;
    }

    const content = fs.readFileSync(infoPath, "utf-8");
    const { firstLine, sideALines } = parseInfoTxt(content);

    res.json({ url, firstLine, sideALines });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: message });
  }
});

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

async function convertFlacToOpus(inputPath: string, outputPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    const proc = spawn("ffmpeg", [
      "-y",
      "-i", inputPath,
      "-c:a", "libopus",
      "-b:a", "192k",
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

router.post("/convert", async (req, res) => {
  const { url } = req.body as { url?: string };
  if (!url) {
    res.status(400).json({ error: "url is required" });
    return;
  }

  if (!isAllowedUrl(url)) {
    res.status(403).json({ error: "URL not in the allowed links list" });
    return;
  }

  try {
    const { tempDir } = await downloadAndExtract(url);
    const extractDir = path.join(tempDir, "extracted");
    const convertDir = path.join(tempDir, "converted");
    fs.mkdirSync(convertDir, { recursive: true });

    const flacFiles = findAllFiles(extractDir, ".flac");
    if (flacFiles.length === 0) {
      res.status(404).json({ error: "No FLAC files found in archive" });
      return;
    }

    const zip = new AdmZip();
    let convertedCount = 0;

    for (const flacPath of flacFiles) {
      const bitDepth = await getFlacBitDepth(flacPath);
      if (bitDepth === 16) {
        const relPath = path.relative(extractDir, flacPath);
        const relOgg = relPath.replace(/\.flac$/i, ".ogg");
        const outputPath = path.join(convertDir, relOgg);
        await convertFlacToOpus(flacPath, outputPath);
        const zipDir = path.dirname(relOgg);
        zip.addLocalFile(outputPath, zipDir === "." ? "" : zipDir);
        convertedCount++;
      }
    }

    if (convertedCount === 0) {
      res.status(404).json({ error: "No 16-bit FLAC files found in archive" });
      return;
    }

    const zipBuffer = zip.toBuffer();
    const archiveName = path.basename(url, ".rar");
    res.set({
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${archiveName}-opus.zip"`,
      "Content-Length": zipBuffer.length,
    });
    res.send(zipBuffer);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    res.status(500).json({ error: message });
  }
});

export default router;
