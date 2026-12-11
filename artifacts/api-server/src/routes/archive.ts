import { Router, type IRouter } from "express";
import { spawn } from "child_process";
import fs from "fs";
import path from "path";
import os from "os";
import crypto from "crypto";
import AdmZip from "adm-zip";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { resolveApiAssetPath } from "../lib/paths";

const LINKS_FILE = resolveApiAssetPath("assets", "links.txt");

const router: IRouter = Router();
const PASSWORD = process.env.BTG_SECRET;

if (!PASSWORD) {
  throw new Error("BTG_SECRET is not configured.");
}
const MAX_ARCHIVE_CACHE_ENTRIES = 8;
const WAYBACK_REQUEST_INTERVAL_MS = 5_000;
const GITHUB_API = "https://api.github.com";
const MAX_RELAY_ARTIFACT_BYTES = 500 * 1024 * 1024;
const RELAY_TIMEOUT_MS = 20 * 60 * 1000;

let allowedUrlsCache: Set<string> | null = null;
let waybackQueue: Promise<void> = Promise.resolve();
let nextWaybackRequestAt = 0;

type FetchInfoResult = {
  url: string;
  firstLine: string;
  sideALines: string[];
  imageBase64: string | null;
  audioFiles: { name: string; ext: string; bitDepth: number }[];
};

type FetchInfoJob = {
  jobId: string;
  status: "processing" | "completed" | "failed";
  result?: FetchInfoResult;
  error?: string;
};

let fetchInfoJob: FetchInfoJob | null = null;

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

type GitHubWorkflowRun = {
  id: number;
  status: string;
  conclusion: string | null;
  display_title: string;
  html_url: string;
};

type GitHubArtifact = {
  id: number;
  name: string;
  expired: boolean;
  size_in_bytes: number;
};

function findGitDirectory(): string | undefined {
  // The API process commonly starts in artifacts/api-server, not the repo root.
  // Walk upward so repository detection works from any workspace subdirectory.
  let directory = process.cwd();
  while (true) {
    const marker = path.join(directory, ".git");
    if (fs.existsSync(marker)) {
      const stat = fs.statSync(marker);
      if (stat.isDirectory()) return marker;
      if (stat.isFile()) {
        const pointer = fs.readFileSync(marker, "utf-8").match(/^gitdir:\s*(.+)$/im)?.[1];
        if (pointer) return path.resolve(directory, pointer.trim());
      }
    }
    const parent = path.dirname(directory);
    if (parent === directory) return undefined;
    directory = parent;
  }
}

function getGitHubRepository(): string {
  const configured = process.env.BTG_GITHUB_REPOSITORY?.trim();
  if (configured) return configured;

  // Codespaces may start the API from a nested package directory, so locate
  // the checkout's .git metadata by walking up from process.cwd().
  const gitDir = findGitDirectory();
  const gitConfigPath = gitDir ? path.join(gitDir, "config") : undefined;
  if (!gitConfigPath || !fs.existsSync(gitConfigPath)) {
    throw new Error(
      "GitHub Actions fallback could not find the repository's Git metadata. Set BTG_GITHUB_REPOSITORY to owner/repo in Codespaces secrets and restart the Codespace.",
    );
  }
  const gitConfig = fs.readFileSync(gitConfigPath, "utf-8");
  const originSection = gitConfig.match(/\[remote "origin"\]([\s\S]*?)(?=\n\[|$)/i)?.[1];
  const remoteUrl = originSection?.match(/^\s*url\s*=\s*(.+)$/im)?.[1]?.trim();
  if (!remoteUrl) {
    throw new Error(
      "GitHub Actions fallback could not detect the GitHub origin URL. Set BTG_GITHUB_REPOSITORY to owner/repo in Codespaces secrets.",
    );
  }

  const match = remoteUrl.match(/github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/i);
  if (!match?.[1]) {
    throw new Error(
      "GitHub Actions fallback could not parse the GitHub origin URL. Set BTG_GITHUB_REPOSITORY to owner/repo.",
    );
  }
  return match[1];
}

function getGitHubRef(): string {
  if (process.env.BTG_GITHUB_REF?.trim()) return process.env.BTG_GITHUB_REF.trim();
  const gitDir = findGitDirectory();
  const headPath = gitDir ? path.join(gitDir, "HEAD") : undefined;
  if (headPath && fs.existsSync(headPath)) {
    const head = fs.readFileSync(headPath, "utf-8").trim();
    const branch = head.match(/^ref:\s+refs\/heads\/(.+)$/)?.[1];
    if (branch) return branch;
  }
  return "main";
}

function githubHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "BTG-Codespaces",
  };
}


async function githubApi<T>(
  token: string,
  endpoint: string,
  init: RequestInit = {},
): Promise<T> {
  const headers = new Headers(githubHeaders(token));
  new Headers(init.headers).forEach((value, key) => headers.set(key, value));

  const response = await fetch(`${GITHUB_API}${endpoint}`, {
    ...init,
    headers,
  });

  if (!response.ok) {
    const detail = (await response.text()).slice(0, 700);
    throw new Error(
      `GitHub API returned ${response.status} for ${endpoint}: ${detail || response.statusText}`
    );
  }

  if (response.status === 204) return undefined as T;

  const body = await response.text();

  if (!body.trim()) {
    throw new Error(
      `GitHub API returned an empty response. Status: ${response.status}, endpoint: ${endpoint}`
    );
  }

  try {
    return JSON.parse(body) as T;
  } catch {
    throw new Error(
      `GitHub API returned invalid JSON. Status: ${response.status}, endpoint: ${endpoint}, response: ${body.slice(0, 500)}`
    );
  }
}


async function sleep(ms: number): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, ms));
}

async function downloadGitHubArtifact(
  token: string,
  repository: string,
  artifact: GitHubArtifact,
  zipPath: string,
): Promise<void> {
  if (artifact.size_in_bytes > MAX_RELAY_ARTIFACT_BYTES) {
    throw new Error(
      `GitHub relay artifact is too large (${Math.round(artifact.size_in_bytes / 1024 / 1024)} MB). The limit is 500 MB.`,
    );
  }

  const response = await fetch(
    `${GITHUB_API}/repos/${repository}/actions/artifacts/${artifact.id}/zip`,
    { headers: githubHeaders(token), redirect: "follow" },
  );
  if (!response.ok || !response.body) {
    throw new Error(`Could not download the GitHub Actions artifact: ${response.status} ${response.statusText}`);
  }

  let receivedBytes = 0;
  const source = Readable.fromWeb(response.body as NodeReadableStream<Uint8Array>);
  const limiter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      receivedBytes += chunk.length;
      if (receivedBytes > MAX_RELAY_ARTIFACT_BYTES) {
        callback(new Error("GitHub relay artifact exceeded the 500 MB download limit."));
      } else {
        callback(null, chunk);
      }
    },
  });
  await pipeline(source, limiter, fs.createWriteStream(zipPath));
}

async function downloadViaGitHubActions(url: string, destPath: string): Promise<void> {
  const token = process.env.BTG_GITHUB_TOKEN?.trim();
  if (!token) {
    throw new Error(
      "Wayback returned 429. Automatic GitHub fallback is not configured yet: create a fine-grained GitHub token with Actions read/write permission and add it to Codespaces secrets as BTG_GITHUB_TOKEN, then restart the Codespace.",
    );
  }

  const repository = getGitHubRepository();
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) {
    throw new Error("BTG_GITHUB_REPOSITORY must use the owner/repo format.");
  }
  const ref = getGitHubRef();
  const requestId = crypto.randomUUID();
  const workflowName = `BTG Wayback relay ${requestId}`;
  const artifactName = `btg-wayback-${requestId}`;
  const encodedRepo = repository.split("/").map(encodeURIComponent).join("/");

  console.log(`Wayback returned 429; starting GitHub Actions relay for ${repository}.`);
  await githubApi<void>(
    token,
    `/repos/${encodedRepo}/actions/workflows/wayback-relay.yml/dispatches`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ref, inputs: { archive_url: url, request_id: requestId } }),
    },
  );

  const deadline = Date.now() + RELAY_TIMEOUT_MS;
  let run: GitHubWorkflowRun | undefined;
  while (Date.now() < deadline) {
    if (!run) {
      const query = new URLSearchParams({ event: "workflow_dispatch", branch: ref, per_page: "50" });
      const result = await githubApi<{ workflow_runs: GitHubWorkflowRun[] }>(
        token,
        `/repos/${encodedRepo}/actions/workflows/wayback-relay.yml/runs?${query.toString()}`,
      );
      run = result.workflow_runs.find((candidate) => candidate.display_title === workflowName);
    } else {
      run = await githubApi<GitHubWorkflowRun>(
        token,
        `/repos/${encodedRepo}/actions/runs/${run.id}`,
      );
    }

    if (run?.status === "completed") break;
    await sleep(5_000);
  }

  if (!run) {
    throw new Error("GitHub Actions did not start the Wayback download within 20 minutes.");
  }
  if (run.status !== "completed") {
    throw new Error(`GitHub Actions Wayback download timed out. Check this run: ${run.html_url}`);
  }

  const artifactList = await githubApi<{ artifacts: GitHubArtifact[] }>(
    token,
    `/repos/${encodedRepo}/actions/runs/${run.id}/artifacts`,
  );
  const artifact = artifactList.artifacts.find((item) => item.name === artifactName && !item.expired);
  if (!artifact) {
    throw new Error(
      `GitHub Actions finished (${run.conclusion ?? "unknown"}) but did not produce its download artifact. Check: ${run.html_url}`,
    );
  }

  const zipPath = path.join(path.dirname(destPath), `${requestId}.artifact.zip`);
  try {
    await downloadGitHubArtifact(token, repository, artifact, zipPath);
    const zip = new AdmZip(zipPath);

    if (run.conclusion !== "success") {
      const errorEntry = zip.getEntry("relay-error.txt");
      const detail = errorEntry?.getData().toString("utf-8").trim();
      throw new Error(
        `GitHub Actions could not download this archive${detail ? `: ${detail}` : ` (${run.conclusion ?? "failed"})`}. Check: ${run.html_url}`,
      );
    }

    const archiveEntry = zip.getEntry("archive.rar");
    if (!archiveEntry || archiveEntry.header.size <= 0) {
      throw new Error(`GitHub Actions succeeded but its artifact did not contain archive.rar. Check: ${run.html_url}`);
    }
    if (archiveEntry.header.size > MAX_RELAY_ARTIFACT_BYTES) {
      throw new Error("The downloaded RAR is larger than the 500 MB BTG relay limit.");
    }
    zip.extractEntryTo(archiveEntry, path.dirname(destPath), false, true);
    if (!fs.existsSync(destPath) || fs.statSync(destPath).size === 0) {
      throw new Error("The GitHub Actions artifact was downloaded, but archive.rar could not be extracted.");
    }
    console.log(`GitHub Actions relay downloaded ${Math.round(fs.statSync(destPath).size / 1024 / 1024)} MB.`);
    const checksumEntry = zip.getEntry("archive.rar.sha256");

    if (!checksumEntry) {
      throw new Error("GitHub relay artifact is missing its SHA-256 checksum.");
    }

    const expectedHash = checksumEntry
      .getData()
      .toString("utf8")
      .trim()
      .split(/\s+/)[0];

    const actualHash = crypto
      .createHash("sha256")
      .update(fs.readFileSync(destPath))
      .digest("hex");

    if (actualHash !== expectedHash) {
      throw new Error(
        `GitHub relay archive checksum mismatch. Expected ${expectedHash}, received ${actualHash}.`
      );
    }

    console.log(`GitHub relay SHA-256 verified: ${actualHash}`);
  } finally {
    fs.rmSync(zipPath, { force: true });
    // Artifacts are temporary; delete them immediately instead of consuming
    // the repository's artifact-storage allowance until their expiry.
    await githubApi<void>(
      token,
      `/repos/${encodedRepo}/actions/artifacts/${artifact.id}`,
      { method: "DELETE" },
    ).catch((error: unknown) => {
      console.warn("Could not delete temporary GitHub relay artifact:", error);
    });
  }
}

async function downloadFile(url: string, destPath: string): Promise<void> {
  // Serialize direct Wayback requests. A 429 triggers a one-time network
  // fallback through a GitHub-hosted runner; extraction stays in Codespaces.
  const previousRequest = waybackQueue;
  let releaseQueue!: () => void;
  waybackQueue = new Promise<void>((resolve) => {
    releaseQueue = resolve;
  });

  await previousRequest;
  try {
    const waitMs = Math.max(0, nextWaybackRequestAt - Date.now());
    if (waitMs > 0) await sleep(waitMs);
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

      console.warn(
        `[BTG] Direct Wayback connection failed; trying GitHub Actions relay: ${causeMessage}`
      );

      await downloadViaGitHubActions(url, destPath);
      return;
    }


    if (response.status === 429) {
      await downloadViaGitHubActions(url, destPath);
      return;
    }
    if (!response.ok) {
      const retryAfter = response.headers.get("Retry-After");
      const retryMessage = retryAfter ? ` Retry after ${retryAfter} seconds.` : "";
      throw new Error(`Wayback download failed: ${response.status} ${response.statusText}.${retryMessage}`);
    }

    if (!response.body) throw new Error("Wayback returned an empty response body.");
    await pipeline(
      Readable.fromWeb(response.body as NodeReadableStream<Uint8Array>),
      fs.createWriteStream(destPath),
    );
  } finally {
    releaseQueue();
  }
}



async function extractRar(rarPath: string, destDir: string): Promise<void> {
  fs.rmSync(destDir, { recursive: true, force: true });
  fs.mkdirSync(destDir, { recursive: true });

  await new Promise<void>((resolve, reject) => {
    console.log("[BTG] Extractor: unrar");
    console.log("[BTG] Password configured:", Boolean(PASSWORD));
    console.log("[BTG] Archive exists:", fs.existsSync(rarPath));
    console.log("[BTG] Archive size:", fs.statSync(rarPath).size);
    console.log("[BTG] Destination:", destDir);
    const proc = spawn("unrar", [
      "x",
      "-o+",
      `-p${PASSWORD}`,
      rarPath,
      `${destDir}${path.sep}`,
    ]);

    let stdout = "";
    let stderr = "";

    proc.stdout.on("data", (data: Buffer) => {
      stdout += data.toString();
    });

    proc.stderr.on("data", (data: Buffer) => {
      stderr += data.toString();
    });

    proc.on("error", reject);

    proc.on("close", (code) => {
      console.log("[BTG] UnRAR exit code:", code);
      console.log("[BTG] UnRAR stdout:", stdout);
      console.log("[BTG] UnRAR stderr:", stderr);
      if (code === 0) {
        console.log("[BTG] RAR extraction completed successfully.");
        resolve();
      } else {
        reject(
          new Error(
            `UnRAR extraction failed (exit ${code}). ` +
            `${stderr.slice(-1500)} ${stdout.slice(-1500)}`
          )
        );
      }
    });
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


router.post("/fetch-info", (req, res) => {
  const { url } = req.body as { url?: string };

  if (!url) {
    res.status(400).json({ error: "url is required" });
    return;
  }

  if (!isAllowedUrl(url)) {
    res.status(403).json({ error: "URL not in the allowed links list" });
    return;
  }

  if (fetchInfoJob?.status === "processing") {
    res.status(409).json({ error: "Another archive is currently processing." });
    return;
  }

  const jobId = crypto.randomUUID();

  fetchInfoJob = {
    jobId,
    status: "processing",
  };

  // Respond immediately, before downloading or extracting.
  res.status(202).json({ jobId });

  setImmediate(() => {
    void (async () => {
      try {
        const { tempDir } = await downloadAndExtract(url);
        const extractDir = path.join(tempDir, "extracted");

        const infoPath = findFile(extractDir, "info.txt");

        if (!infoPath) {
          throw new Error("info.txt not found in archive");
        }

        const content = fs.readFileSync(infoPath, "utf-8");
        const { firstLine, sideALines } = parseInfoTxt(content);

        let imageBase64: string | null = null;

        const imgPath =
          findFile(extractDir, "folder.jpg") ??
          findFile(extractDir, "Folder.jpg") ??
          findFile(extractDir, "cover.jpg");

        if (imgPath) {
          imageBase64 = fs.readFileSync(imgPath).toString("base64");
        }

        const flacFiles = findAllByExt(extractDir, ".flac");
        const mp3Files = findAllByExt(extractDir, ".mp3");

        const audioFiles: { name: string; ext: string; bitDepth: number }[] = [];

        for (const f of flacFiles) {
          const bitDepth = await getFlacBitDepth(f);
          audioFiles.push({
            name: path.relative(extractDir, f),
            ext: "flac",
            bitDepth,
          });
        }

        for (const f of mp3Files) {
          audioFiles.push({
            name: path.relative(extractDir, f),
            ext: "mp3",
            bitDepth: 0,
          });
        }

        const result: FetchInfoResult = {
          url,
          firstLine,
          sideALines,
          imageBase64,
          audioFiles,
        };

        if (fetchInfoJob?.jobId === jobId) {
          fetchInfoJob = {
            jobId,
            status: "completed",
            result,
          };
        }

        console.log("[BTG] Background fetch-info job completed:", jobId);
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);

        console.error("[BTG] Background fetch-info job failed:", message);

        if (fetchInfoJob?.jobId === jobId) {
          fetchInfoJob = {
            jobId,
            status: "failed",
            error: message,
          };
        }
      }
    })();
  });
});

router.get("/fetch-info/status/:jobId", (req, res) => {
  if (!fetchInfoJob || fetchInfoJob.jobId !== req.params.jobId) {
    res.status(404).json({ error: "Job not found." });
    return;
  }

  if (fetchInfoJob.status === "processing") {
    res.json({ status: "processing" });
    return;
  }

  if (fetchInfoJob.status === "failed") {
    res.status(500).json({
      status: "failed",
      error: fetchInfoJob.error ?? "Archive processing failed.",
    });
    return;
  }

  res.json({
    status: "completed",
    data: fetchInfoJob.result,
  });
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
