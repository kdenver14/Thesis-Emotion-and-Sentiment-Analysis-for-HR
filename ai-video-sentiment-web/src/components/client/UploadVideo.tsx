"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { FiFilm, FiUpload } from "react-icons/fi";
import type { SessionMetadataInput } from "~/types/analysis";
import { SESSION_TYPE_LABELS } from "~/types/analysis";
import { createUpload, reportUploadFailed, triggerInference } from "~/actions/upload";
import { trackUpload, untrackUpload } from "./uploadRegistry";
import { clearDraft, useDraft } from "./uploadDraft";

interface UploadVideoProps {
  metadata: SessionMetadataInput;
  disabled?: boolean;
}

type Picked = { file: File; url: string };

const INPUT_ID = "video-upload";
const BYTES_PER_MB = 1024 * 1024;
const SECONDS_PER_MINUTE = 60;

// Straight to R2, the video never goes through Next.
function putVideo(url: string, file: File, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error("Upload cancelled"));
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    // Must match the Content-Type the URL was signed with.
    xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
    xhr.onload = () =>
      xhr.status >= 200 && xhr.status < 300
        ? resolve()
        : reject(new Error(`Upload failed (${xhr.status})`));
    xhr.onerror = () => reject(new Error("Upload failed"));
    xhr.onabort = () => reject(new Error("Upload cancelled"));
    signal.addEventListener("abort", () => xhr.abort(), { once: true });
    xhr.send(file);
  });
}

async function sendInBackground(sessionId: string, uploadUrl: string, file: File): Promise<void> {
  const controller = new AbortController();
  trackUpload(sessionId, controller);
  try {
    await putVideo(uploadUrl, file, controller.signal);
    const started = await triggerInference(sessionId);
    if ("error" in started) throw new Error(started.error);
  } catch (err) {
    if (controller.signal.aborted) return; // cancelled from the session page
    console.error(`Upload for ${sessionId} failed`, err);
    await reportUploadFailed(sessionId).catch((e: unknown) =>
      console.error(`Could not report the failed upload for ${sessionId}`, e),
    );
  } finally {
    untrackUpload(sessionId);
  }
}

function formatDuration(seconds: number): string {
  const total = Math.round(seconds);
  const s = String(total % SECONDS_PER_MINUTE).padStart(2, "0");
  return `${Math.floor(total / SECONDS_PER_MINUTE)}:${s}`;
}

function VideoConfirmCard({
  picked,
  metadata,
  disabled,
  starting,
  onUpload,
}: {
  picked: Picked;
  metadata: SessionMetadataInput;
  disabled: boolean;
  starting: boolean;
  onUpload: () => void;
}) {
  const [duration, setDuration] = useState<number | null>(null);
  // Browsers can't play .avi and some .mov codecs, the upload still works.
  const [unplayable, setUnplayable] = useState(false);
  const length = unplayable ? "Unknown" : duration === null ? "..." : formatDuration(duration);
  const details: [string, string][] = [
    ["File", picked.file.name],
    ["Size", `${(picked.file.size / BYTES_PER_MB).toFixed(1)} MB`],
    ["Length", length],
    ["Session", metadata.title],
    ["Type", SESSION_TYPE_LABELS[metadata.sessionType] ?? metadata.sessionType],
  ];

  return (
    <div className="flex flex-col gap-5 rounded-xl border border-gray-200 p-4 sm:flex-row">
      <div className="aspect-video w-full flex-shrink-0 self-start overflow-hidden rounded-lg bg-black sm:w-72">
        {unplayable ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 bg-gray-50 text-gray-400">
            <FiFilm className="h-6 w-6" aria-hidden />
            <span className="text-xs">No preview for this format</span>
          </div>
        ) : (
          <video
            // Makes the browser draw a real first frame instead of black.
            src={`${picked.url}#t=0.1`}
            controls
            preload="metadata"
            onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
            onError={() => setUnplayable(true)}
            className="h-full w-full object-contain"
          />
        )}
      </div>

      <div className="flex min-w-0 flex-1 flex-col gap-4">
        <dl className="grid grid-cols-[4.5rem_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
          {details.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-gray-500">{label}</dt>
              <dd className="truncate text-gray-900" title={value}>
                {value}
              </dd>
            </div>
          ))}
        </dl>
        <div className="mt-auto flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onUpload}
            disabled={disabled || starting}
            className="rounded-md bg-gray-800 px-3 py-1.5 text-sm text-white hover:bg-gray-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {starting ? "Starting..." : "Upload and analyze"}
          </button>
          <label
            htmlFor={INPUT_ID}
            className={`cursor-pointer rounded-md border border-gray-200 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50 ${starting ? "pointer-events-none opacity-50" : ""}`}
          >
            Change video
          </label>
          {disabled && !starting && (
            <span className="text-xs text-gray-500">
              Complete the required fields above to upload.
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

function UploadVideo({ metadata, disabled = false }: UploadVideoProps) {
  const router = useRouter();
  const [file, setFile] = useDraft<File | null>("upload.file", null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The upload sends the File itself, so revoking the URL doesn't stop it.
  const url = useMemo(() => (file ? URL.createObjectURL(file) : null), [file]);
  useEffect(() => () => {
    if (url) URL.revokeObjectURL(url);
  }, [url]);
  const picked: Picked | null = file && url ? { file, url } : null;

  const choose = (next: File) => {
    setError(null);
    setFile(next);
  };

  const handleUpload = async () => {
    if (!file) return;
    setError(null);
    setStarting(true);
    const created = await createUpload(metadata, { name: file.name, type: file.type, size: file.size })
      .catch(() => ({ error: "Could not start the upload. Check your connection." }));
    if ("error" in created) {
      setError(created.error);
      setStarting(false);
      return;
    }
    clearDraft();
    router.push(`/dashboard/${created.sessionId}`);
    await sendInBackground(created.sessionId, created.uploadUrl, file);
  };

  return (
    <div className="flex w-full flex-col gap-2">
      <input
        type="file"
        // Extensions first: video/mov and video/avi aren't real MIME types.
        accept=".mp4,.mov,.avi,video/mp4,video/quicktime,video/x-msvideo"
        className="hidden"
        disabled={starting}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = ""; // so picking the same file again still fires onChange
          if (file) choose(file);
        }}
        id={INPUT_ID}
      />
      {picked ? (
        <VideoConfirmCard
          key={picked.url}
          picked={picked}
          metadata={metadata}
          disabled={disabled}
          starting={starting}
          onUpload={() => void handleUpload()}
        />
      ) : (
        <label
          htmlFor={INPUT_ID}
          className="flex w-full cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-gray-300 p-10"
        >
          <FiUpload className="min-h-8 min-w-8 text-gray-400" />
          <h3 className="text-md mt-2 text-slate-800">Choose a video</h3>
          <p className="text-center text-xs text-gray-500">
            You can check it before it uploads.
          </p>
        </label>
      )}
      {disabled && !picked && (
        <p className="text-center text-xs text-gray-400">
          Complete required fields above to upload.
        </p>
      )}
      {error && <div className="text-sm text-red-500">{error}</div>}
    </div>
  );
}

export default UploadVideo;
