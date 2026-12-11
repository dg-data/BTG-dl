import { useState, useEffect, useCallback } from "react";
import "./index.css";

const API_BASE = "/api";
const LIMIT = 20;

type Status = "idle" | "downloading" | "extracting" | "ready" | "error";

interface AudioFile {
  name: string;
  ext: string;
  bitDepth: number;
}

interface InfoResult {
  url: string;
  firstLine: string;
  sideALines: string[];
  imageBase64: string | null;
  audioFiles: AudioFile[];
}

interface LinksResponse {
  items: string[];
  total: number;
  page: number;
  limit: number;
}

function getLinkLabel(url: string): string {
  try {
    const match = url.match(/\/([^/]+\.rar)$/i);
    if (match) return match[1];
    const u = new URL(url);
    return u.pathname.split("/").filter(Boolean).pop() ?? url;
  } catch {
    return url;
  }
}

export default function App() {
  const [links, setLinks] = useState<string[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [selectedUrl, setSelectedUrl] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>("idle");
  const [info, setInfo] = useState<InfoResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingLinks, setLoadingLinks] = useState(false);
  const [linksError, setLinksError] = useState<string | null>(null);
  const [downloadingFile, setDownloadingFile] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  // Mobile: track whether detail panel is open
  const [mobileView, setMobileView] = useState<"list" | "detail">("list");

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [search]);

  useEffect(() => {
    setLoadingLinks(true);
    setLinksError(null);
    const params = new URLSearchParams({ page: String(page), limit: String(LIMIT) });
    if (debouncedSearch) params.set("q", debouncedSearch);
    fetch(`${API_BASE}/links?${params}`)
      .then((r) => { if (!r.ok) throw new Error(`Server error: ${r.status}`); return r.json(); })
      .then((data: LinksResponse) => { setLinks(data.items); setTotal(data.total); })
      .catch((e: unknown) => setLinksError(e instanceof Error ? e.message : "Failed to load links"))
      .finally(() => setLoadingLinks(false));
  }, [page, debouncedSearch]);

  const fetchInfo = useCallback(async (url: string) => {
    setSelectedUrl(url);
    setInfo(null);
    setError(null);
    setDownloadError(null);
    setStatus("downloading");
    setMobileView("detail");
    
    try {
      const res = await fetch(`${API_BASE}/fetch-info`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
      });

      const startData = await res.json();

      if (!res.ok) {
        throw new Error(startData.error ?? "Request failed");
      }

      if (!startData.jobId) {
        throw new Error("Server did not return a job ID.");
      }

      setStatus("extracting");

      while (true) {
        await new Promise((resolve) => setTimeout(resolve, 2000));

        const statusRes = await fetch(
          `${API_BASE}/fetch-info/status/${encodeURIComponent(startData.jobId)}`
        );

        const job = await statusRes.json();

        if (!statusRes.ok) {
          throw new Error(job.error ?? "Could not check processing status.");
        }

        if (job.status === "failed") {
          throw new Error(job.error ?? "Archive processing failed.");
        }

        if (job.status === "completed") {
          setInfo(job.data as InfoResult);
          setStatus("ready");
          return;
        }
      }
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
      setStatus("error");
    }
  }, []);

  const downloadOpus = useCallback(async (file: string) => {
    if (!selectedUrl) return;
    setDownloadingFile(file);
    setDownloadError(null);
    try {
      const res = await fetch(`${API_BASE}/download-opus`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: selectedUrl, file }),
      });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error ?? "Conversion failed");
      }
      const blob = await res.blob();
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      const disposition = res.headers.get("Content-Disposition") ?? "";
      const nameMatch = disposition.match(/filename="([^"]+)"/);
      a.download = nameMatch?.[1] ?? file.replace(/\.flac$/i, ".ogg");
      a.href = blobUrl;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(blobUrl);
    } catch (e: unknown) {
      setDownloadError(e instanceof Error ? e.message : String(e));
    } finally {
      setDownloadingFile(null);
    }
  }, [selectedUrl]);

  const downloadMp3 = useCallback(async (file: string) => {
    if (!selectedUrl) return;
    setDownloadingFile(file);
    setDownloadError(null);
    try {
      const res = await fetch(`${API_BASE}/download-mp3`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: selectedUrl, file }),
      });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error ?? "Download failed");
      }
      const blob = await res.blob();
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      const disposition = res.headers.get("Content-Disposition") ?? "";
      const nameMatch = disposition.match(/filename="([^"]+)"/);
      a.download = nameMatch?.[1] ?? file.split(/[\\/]/).pop() ?? file;
      a.href = blobUrl;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(blobUrl);
    } catch (e: unknown) {
      setDownloadError(e instanceof Error ? e.message : String(e));
    } finally {
      setDownloadingFile(null);
    }
  }, [selectedUrl]);

  const totalPages = Math.ceil(total / LIMIT);
  const isBusy = status === "downloading" || status === "extracting";

  const statusColor: Record<Status, string> = {
    idle: "text-stone-400",
    downloading: "text-blue-500",
    extracting: "text-amber-500",
    ready: "text-emerald-600",
    error: "text-red-500",
  };

  const statusLabel: Record<Status, string> = {
    idle: "Idle — select a link",
    downloading: "Downloading archive…",
    extracting: "Extracting & parsing…",
    ready: "Ready",
    error: "Error",
  };

  // ── List panel ──────────────────────────────────────────────────────────────
  const listPanel = (
    <div className="flex flex-col h-full bg-white">
      {/* Header */}
      <div className="px-4 py-3 border-b border-stone-200 bg-white">
        <h1 className="text-sm font-bold text-orange-500 mb-2 uppercase tracking-widest">
          BTG Archive Browser
        </h1>
        <input
          type="search"
          placeholder="Search links…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="w-full bg-stone-50 border border-stone-300 rounded-lg px-3 py-2 text-sm text-stone-700 placeholder-stone-400 focus:outline-none focus:border-orange-400 focus:ring-1 focus:ring-orange-300"
        />
        <div className="mt-1.5 text-xs text-stone-400">
          {loadingLinks ? "Loading…" : linksError ? (
            <span className="text-red-500">{linksError}</span>
          ) : `${total.toLocaleString()} links`}
        </div>
      </div>

      {/* Link list */}
      <div className="flex-1 overflow-y-auto">
        {links.map((url) => (
          <button
            key={url}
            onClick={() => !isBusy && fetchInfo(url)}
            disabled={isBusy}
            className={`w-full text-left px-4 py-3 text-sm border-b border-stone-100 transition-colors ${
              selectedUrl === url
                ? "bg-orange-50 text-orange-600 font-semibold border-l-4 border-l-orange-400"
                : "text-stone-700 hover:bg-stone-50 active:bg-stone-100"
            } ${isBusy ? "opacity-40 cursor-not-allowed" : "cursor-pointer"}`}
            title={url}
          >
            {getLinkLabel(url)}
          </button>
        ))}
        {!loadingLinks && links.length === 0 && (
          <div className="p-6 text-sm text-stone-400 text-center">No results</div>
        )}
      </div>

      {/* Pagination */}
      <div className="px-4 py-3 border-t border-stone-200 bg-white flex items-center justify-between text-sm text-stone-500">
        <button
          disabled={page <= 1 || isBusy}
          onClick={() => setPage((p) => p - 1)}
          className="px-4 py-2 rounded-lg bg-stone-100 hover:bg-stone-200 active:bg-stone-300 disabled:opacity-40 transition-colors font-medium"
        >
          ← Prev
        </button>
        <span className="text-stone-400 text-xs">{page} / {totalPages || 1}</span>
        <button
          disabled={page >= totalPages || isBusy}
          onClick={() => setPage((p) => p + 1)}
          className="px-4 py-2 rounded-lg bg-stone-100 hover:bg-stone-200 active:bg-stone-300 disabled:opacity-40 transition-colors font-medium"
        >
          Next →
        </button>
      </div>
    </div>
  );

  // ── Detail panel ─────────────────────────────────────────────────────────────
  const detailPanel = (
    <div className="flex flex-col h-full bg-stone-100">
      {/* Status bar + back button (mobile only) */}
      <div className="px-4 py-2 border-b border-stone-200 bg-white flex items-center gap-3 shadow-sm shrink-0">
        {/* Back button — only on mobile */}
        <button
          onClick={() => setMobileView("list")}
          className="md:hidden text-orange-500 font-bold text-sm mr-1 py-1 px-2 rounded-lg hover:bg-orange-50 active:bg-orange-100 transition-colors"
          aria-label="Back to list"
        >
          ← Back
        </button>
        <span className={`inline-block w-2 h-2 rounded-full shrink-0 ${
          status === "ready" ? "bg-emerald-400"
          : status === "error" ? "bg-red-400"
          : status === "idle" ? "bg-stone-300"
          : "bg-amber-400 animate-pulse"
        }`} />
        <span className={`text-xs ${statusColor[status]}`}>{statusLabel[status]}</span>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto p-4">
        {!selectedUrl && (
          <div className="flex items-center justify-center h-full text-stone-400 text-sm text-center px-6">
            Select a link from the list to load its info
          </div>
        )}

        {selectedUrl && (
          <div className="space-y-4 max-w-2xl mx-auto">
            {/* URL */}
            <div className="bg-white rounded-xl border border-stone-200 px-4 py-3 shadow-sm">
              <div className="text-xs text-stone-400 uppercase tracking-widest mb-1">Archive URL</div>
              <a href={selectedUrl} target="_blank" rel="noreferrer"
                className="text-xs text-blue-500 hover:text-blue-600 break-all leading-relaxed">
                {selectedUrl}
              </a>
            </div>

            {isBusy && (
              <div className="flex items-center gap-3 text-sm text-stone-500 px-1">
                <div className="w-5 h-5 border-2 border-stone-300 border-t-orange-400 rounded-full animate-spin shrink-0" />
                {statusLabel[status]}
              </div>
            )}

            {status === "error" && error && (
              <div className="bg-red-50 border border-red-200 rounded-xl p-4 text-sm text-red-600">
                {error}
              </div>
            )}

            {info && (
              <>
                {/* Image + Title */}
                <div className="flex gap-4 items-start bg-white rounded-xl border border-stone-200 p-4 shadow-sm">
                  {info.imageBase64 && (
                    <img
                      src={`data:image/jpeg;base64,${info.imageBase64}`}
                      alt="Cover"
                      className="w-24 h-24 sm:w-32 sm:h-32 object-cover rounded-lg border border-stone-200 shrink-0 shadow"
                    />
                  )}
                  <div className="flex-1 min-w-0 pt-1">
                    <div className="text-xs text-stone-400 uppercase tracking-widest mb-1">Title</div>
                    <div className="text-base font-bold text-stone-900 leading-snug">{info.firstLine}</div>
                  </div>
                </div>

                {/* Side A */}
                {info.sideALines.length > 0 && (
                  <div className="bg-white rounded-xl border border-stone-200 p-4 shadow-sm">
                    <div className="text-xs text-stone-400 uppercase tracking-widest mb-2">
                      Side A — Track Listing
                    </div>
                    <div className="space-y-1">
                      {info.sideALines.map((line, i) => (
                        <div key={i} className="text-sm text-stone-700">
                          {line || <span className="text-stone-300">—</span>}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Audio files */}
                <div className="bg-white rounded-xl border border-stone-200 p-4 shadow-sm">
                  <div className="text-xs text-stone-400 uppercase tracking-widest mb-3">
                    Audio Files
                  </div>
                  {info.audioFiles.length === 0 ? (
                    <div className="text-sm text-stone-400 bg-stone-50 border border-stone-200 rounded-lg p-4 text-center">
                      No audio files found in this archive.
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {info.audioFiles.map((af) => {
                        const isDownloading = downloadingFile === af.name;
                        const isFlac = af.ext === "flac";
                        const isMp3 = af.ext === "mp3";
                        const label = af.name.split(/[\\/]/).pop() ?? af.name;
                        const typeLabel = isMp3 ? "MP3" : af.bitDepth > 0 ? `${af.bitDepth}-bit FLAC` : "FLAC";
                        const btnLabel = isMp3 ? "↓ MP3" : "↓ Ogg";
                        const busyLabel = isMp3 ? "Downloading…" : "Converting…";
                        return (
                          <div key={af.name}
                            className="flex items-center gap-3 bg-stone-50 border border-stone-200 rounded-xl px-4 py-3">
                            <div className="flex-1 min-w-0">
                              <div className="text-sm text-stone-800 truncate" title={af.name}>{label}</div>
                              <div className="text-xs text-stone-400 mt-0.5">{typeLabel}</div>
                            </div>
                            <button
                              onClick={() => isFlac ? downloadOpus(af.name) : downloadMp3(af.name)}
                              disabled={isDownloading || !!downloadingFile}
                              className="shrink-0 flex items-center gap-2 px-4 py-2 bg-orange-500 hover:bg-orange-400 active:bg-orange-600 disabled:opacity-40 disabled:cursor-not-allowed text-white text-sm font-bold rounded-xl transition-colors shadow-sm min-w-[90px] justify-center"
                            >
                              {isDownloading ? (
                                <>
                                  <div className="w-3.5 h-3.5 border-2 border-white/40 border-t-white rounded-full animate-spin" />
                                  {busyLabel}
                                </>
                              ) : btnLabel}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                  {downloadError && (
                    <div className="mt-3 bg-red-50 border border-red-200 rounded-xl p-3 text-sm text-red-600">
                      {downloadError}
                    </div>
                  )}
                  <div className="mt-3 text-xs text-stone-400">
                    FLAC → Ogg Vorbis 192 kbps · MP3 → direct download
                  </div>
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );

  // ── Layout: mobile = stacked single panel, md+ = side-by-side ───────────────
  return (
    <div className="h-dvh bg-stone-100 font-mono overflow-hidden flex flex-col">
      {/* Mobile: show either list or detail */}
      <div className="md:hidden flex-1 overflow-hidden">
        {mobileView === "list" ? listPanel : detailPanel}
      </div>

      {/* Desktop: side-by-side */}
      <div className="hidden md:flex flex-1 overflow-hidden">
        <div className="w-72 border-r border-stone-200 shrink-0">
          {listPanel}
        </div>
        <div className="flex-1">
          {detailPanel}
        </div>
      </div>
    </div>
  );
}
