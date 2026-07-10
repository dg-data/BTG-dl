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
    try {
      const res = await fetch(`${API_BASE}/fetch-info`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
      });
      setStatus("extracting");
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error ?? "Request failed");
      }
      const data: InfoResult = await res.json();
      setInfo(data);
      setStatus("ready");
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
    idle: "text-gray-400",
    downloading: "text-blue-400",
    extracting: "text-yellow-400",
    ready: "text-green-400",
    error: "text-red-400",
  };

  const statusLabel: Record<Status, string> = {
    idle: "Idle — select a link",
    downloading: "Downloading archive…",
    extracting: "Extracting & parsing…",
    ready: "Ready",
    error: "Error",
  };

  return (
    <div className="flex h-screen bg-[#0f1117] text-gray-100 font-mono overflow-hidden">
      {/* Left panel */}
      <div className="flex flex-col w-72 min-w-[240px] border-r border-gray-700 bg-[#161b22]">
        <div className="p-3 border-b border-gray-700">
          <h1 className="text-sm font-bold text-orange-400 mb-2 uppercase tracking-widest">
            BTG Archive Browser
          </h1>
          <input
            type="search"
            placeholder="Search links…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full bg-[#0f1117] border border-gray-600 rounded px-2 py-1.5 text-xs text-gray-200 placeholder-gray-500 focus:outline-none focus:border-orange-500"
          />
          <div className="mt-1.5 text-xs text-gray-500">
            {loadingLinks ? "Loading…" : linksError ? (
              <span className="text-red-400">{linksError}</span>
            ) : `${total.toLocaleString()} links`}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto">
          {links.map((url) => (
            <button
              key={url}
              onClick={() => !isBusy && fetchInfo(url)}
              disabled={isBusy}
              className={`w-full text-left px-3 py-2 text-xs border-b border-gray-700/50 truncate transition-colors ${
                selectedUrl === url
                  ? "bg-orange-500/20 text-orange-300"
                  : "text-gray-300 hover:bg-white/5"
              } ${isBusy ? "opacity-50 cursor-not-allowed" : "cursor-pointer"}`}
              title={url}
            >
              {getLinkLabel(url)}
            </button>
          ))}
          {!loadingLinks && links.length === 0 && (
            <div className="p-4 text-xs text-gray-500">No results</div>
          )}
        </div>

        <div className="p-2 border-t border-gray-700 flex items-center justify-between text-xs text-gray-500">
          <button
            disabled={page <= 1 || isBusy}
            onClick={() => setPage((p) => p - 1)}
            className="px-2 py-1 rounded bg-gray-700 disabled:opacity-40 hover:bg-gray-600"
          >
            ← Prev
          </button>
          <span>{page} / {totalPages || 1}</span>
          <button
            disabled={page >= totalPages || isBusy}
            onClick={() => setPage((p) => p + 1)}
            className="px-2 py-1 rounded bg-gray-700 disabled:opacity-40 hover:bg-gray-600"
          >
            Next →
          </button>
        </div>
      </div>

      {/* Right panel */}
      <div className="flex-1 flex flex-col overflow-hidden">
        <div className="px-4 py-2 border-b border-gray-700 bg-[#161b22] flex items-center gap-2 text-xs">
          <span className={`inline-block w-2 h-2 rounded-full ${
            status === "ready" ? "bg-green-400"
            : status === "error" ? "bg-red-400"
            : status === "idle" ? "bg-gray-500"
            : "bg-yellow-400 animate-pulse"
          }`} />
          <span className={statusColor[status]}>{statusLabel[status]}</span>
        </div>

        <div className="flex-1 overflow-y-auto p-6">
          {!selectedUrl && (
            <div className="flex items-center justify-center h-full text-gray-600 text-sm">
              Select a link from the left to load its info
            </div>
          )}

          {selectedUrl && (
            <div className="max-w-2xl space-y-6">
              {/* URL */}
              <div>
                <div className="text-xs text-gray-500 uppercase tracking-widest mb-1">Archive URL</div>
                <a href={selectedUrl} target="_blank" rel="noreferrer"
                  className="text-xs text-blue-400 hover:text-blue-300 break-all">
                  {selectedUrl}
                </a>
              </div>

              {isBusy && (
                <div className="flex items-center gap-3 text-sm text-gray-400">
                  <div className="w-4 h-4 border-2 border-gray-500 border-t-orange-400 rounded-full animate-spin" />
                  {statusLabel[status]}
                </div>
              )}

              {status === "error" && error && (
                <div className="bg-red-900/30 border border-red-700 rounded p-3 text-xs text-red-300">
                  {error}
                </div>
              )}

              {info && (
                <>
                  {/* Image + Title row */}
                  <div className="flex gap-5 items-start">
                    {info.imageBase64 && (
                      <img
                        src={`data:image/jpeg;base64,${info.imageBase64}`}
                        alt="Cover"
                        className="w-40 h-40 object-cover rounded border border-gray-700 flex-shrink-0"
                      />
                    )}
                    <div className="flex-1 min-w-0">
                      <div className="text-xs text-gray-500 uppercase tracking-widest mb-1">Title</div>
                      <div className="text-lg font-bold text-white leading-snug">{info.firstLine}</div>
                    </div>
                  </div>

                  {/* Side A */}
                  {info.sideALines.length > 0 && (
                    <div>
                      <div className="text-xs text-gray-500 uppercase tracking-widest mb-2">
                        Side A — Track Listing
                      </div>
                      <div className="bg-[#161b22] border border-gray-700 rounded p-3 space-y-1">
                        {info.sideALines.map((line, i) => (
                          <div key={i} className="text-xs text-gray-200">
                            {line || <span className="text-gray-700">—</span>}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Audio files */}
                  <div>
                    <div className="text-xs text-gray-500 uppercase tracking-widest mb-2">
                      Audio Files
                    </div>
                    {info.audioFiles.length === 0 ? (
                      <div className="text-xs text-gray-500 bg-[#161b22] border border-gray-700 rounded p-3">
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
                          const btnLabel = isMp3 ? "↓ MP3" : "↓ Opus";
                          const busyLabel = isMp3 ? "Downloading…" : "Converting…";
                          return (
                            <div key={af.name}
                              className="flex items-center justify-between bg-[#161b22] border border-gray-700 rounded px-3 py-2 gap-3">
                              <div className="min-w-0">
                                <div className="text-xs text-gray-200 truncate" title={af.name}>{label}</div>
                                <div className="text-xs text-gray-500 mt-0.5">{typeLabel}</div>
                              </div>
                              <button
                                onClick={() => isFlac ? downloadOpus(af.name) : downloadMp3(af.name)}
                                disabled={isDownloading || !!downloadingFile}
                                className="flex-shrink-0 flex items-center gap-1.5 px-3 py-1.5 bg-orange-500 hover:bg-orange-400 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-bold rounded transition-colors"
                              >
                                {isDownloading ? (
                                  <>
                                    <div className="w-3 h-3 border-2 border-white/40 border-t-white rounded-full animate-spin" />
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
                      <div className="mt-2 bg-red-900/30 border border-red-700 rounded p-2 text-xs text-red-300">
                        {downloadError}
                      </div>
                    )}
                    <div className="mt-1.5 text-xs text-gray-600">
                      FLAC → Opus 192 kbps .ogg · MP3 → direct download
                    </div>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
