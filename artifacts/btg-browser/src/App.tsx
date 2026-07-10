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

  return (
    <div className="flex h-screen bg-stone-100 text-stone-800 font-mono overflow-hidden">
      {/* Left panel */}
      <div className="flex flex-col w-72 min-w-[240px] border-r border-stone-200 bg-white shadow-sm">
        <div className="p-3 border-b border-stone-200">
          <h1 className="text-sm font-bold text-orange-500 mb-2 uppercase tracking-widest">
            BTG Archive Browser
          </h1>
          <input
            type="search"
            placeholder="Search links…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full bg-stone-50 border border-stone-300 rounded px-2 py-1.5 text-xs text-stone-700 placeholder-stone-400 focus:outline-none focus:border-orange-400 focus:ring-1 focus:ring-orange-300"
          />
          <div className="mt-1.5 text-xs text-stone-400">
            {loadingLinks ? "Loading…" : linksError ? (
              <span className="text-red-500">{linksError}</span>
            ) : `${total.toLocaleString()} links`}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto">
          {links.map((url) => (
            <button
              key={url}
              onClick={() => !isBusy && fetchInfo(url)}
              disabled={isBusy}
              className={`w-full text-left px-3 py-2 text-xs border-b border-stone-100 truncate transition-colors ${
                selectedUrl === url
                  ? "bg-orange-50 text-orange-600 font-semibold border-l-2 border-l-orange-400"
                  : "text-stone-600 hover:bg-stone-50"
              } ${isBusy ? "opacity-40 cursor-not-allowed" : "cursor-pointer"}`}
              title={url}
            >
              {getLinkLabel(url)}
            </button>
          ))}
          {!loadingLinks && links.length === 0 && (
            <div className="p-4 text-xs text-stone-400">No results</div>
          )}
        </div>

        <div className="p-2 border-t border-stone-200 flex items-center justify-between text-xs text-stone-500">
          <button
            disabled={page <= 1 || isBusy}
            onClick={() => setPage((p) => p - 1)}
            className="px-2 py-1 rounded bg-stone-100 hover:bg-stone-200 disabled:opacity-40 transition-colors"
          >
            ← Prev
          </button>
          <span className="text-stone-400">{page} / {totalPages || 1}</span>
          <button
            disabled={page >= totalPages || isBusy}
            onClick={() => setPage((p) => p + 1)}
            className="px-2 py-1 rounded bg-stone-100 hover:bg-stone-200 disabled:opacity-40 transition-colors"
          >
            Next →
          </button>
        </div>
      </div>

      {/* Right panel */}
      <div className="flex-1 flex flex-col overflow-hidden">
        <div className="px-4 py-2 border-b border-stone-200 bg-white flex items-center gap-2 text-xs shadow-sm">
          <span className={`inline-block w-2 h-2 rounded-full ${
            status === "ready" ? "bg-emerald-400"
            : status === "error" ? "bg-red-400"
            : status === "idle" ? "bg-stone-300"
            : "bg-amber-400 animate-pulse"
          }`} />
          <span className={statusColor[status]}>{statusLabel[status]}</span>
        </div>

        <div className="flex-1 overflow-y-auto p-6">
          {!selectedUrl && (
            <div className="flex items-center justify-center h-full text-stone-400 text-sm">
              Select a link from the left to load its info
            </div>
          )}

          {selectedUrl && (
            <div className="max-w-2xl space-y-5">
              {/* URL */}
              <div>
                <div className="text-xs text-stone-400 uppercase tracking-widest mb-1">Archive URL</div>
                <a href={selectedUrl} target="_blank" rel="noreferrer"
                  className="text-xs text-blue-500 hover:text-blue-600 break-all">
                  {selectedUrl}
                </a>
              </div>

              {isBusy && (
                <div className="flex items-center gap-3 text-sm text-stone-500">
                  <div className="w-4 h-4 border-2 border-stone-300 border-t-orange-400 rounded-full animate-spin" />
                  {statusLabel[status]}
                </div>
              )}

              {status === "error" && error && (
                <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-xs text-red-600">
                  {error}
                </div>
              )}

              {info && (
                <>
                  {/* Image + Title row */}
                  <div className="flex gap-5 items-start bg-white rounded-xl border border-stone-200 p-4 shadow-sm">
                    {info.imageBase64 && (
                      <img
                        src={`data:image/jpeg;base64,${info.imageBase64}`}
                        alt="Cover"
                        className="w-36 h-36 object-cover rounded-lg border border-stone-200 flex-shrink-0 shadow"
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
                          <div key={i} className="text-xs text-stone-700">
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
                      <div className="text-xs text-stone-400 bg-stone-50 border border-stone-200 rounded-lg p-3">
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
                              className="flex items-center justify-between bg-stone-50 border border-stone-200 rounded-lg px-3 py-2 gap-3">
                              <div className="min-w-0">
                                <div className="text-xs text-stone-800 truncate" title={af.name}>{label}</div>
                                <div className="text-xs text-stone-400 mt-0.5">{typeLabel}</div>
                              </div>
                              <button
                                onClick={() => isFlac ? downloadOpus(af.name) : downloadMp3(af.name)}
                                disabled={isDownloading || !!downloadingFile}
                                className="flex-shrink-0 flex items-center gap-1.5 px-3 py-1.5 bg-orange-500 hover:bg-orange-400 active:bg-orange-600 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-bold rounded-lg transition-colors shadow-sm"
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
                      <div className="mt-2 bg-red-50 border border-red-200 rounded-lg p-2 text-xs text-red-600">
                        {downloadError}
                      </div>
                    )}
                    <div className="mt-2 text-xs text-stone-400">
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
