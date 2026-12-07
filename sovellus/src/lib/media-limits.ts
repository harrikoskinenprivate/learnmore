export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 10 * 1024 * 1024 * 1024;
export const MAX_AUDIO_BYTES = 10 * 1024 * 1024 * 1024;
export const MAX_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_VIDEO_SECONDS = 10 * 60;
export const MAX_AUDIO_SECONDS = 10 * 60;

/** Kuvaus pysähtyy ennen kovaa rajaa, jotta viimeinen pala mahtuu 10 gigatavuun. */
export const VIDEO_RECORD_STOP_BYTES = MAX_VIDEO_BYTES - 256 * 1024 * 1024;
export const VIDEO_AUDIO_BITRATE = 128_000;
/** Kiinteä laatu. 10 minuuttia on noin 300 megatavua, ei 10 gigatavua. */
export const VIDEO_BITRATE = 4_000_000;

const AUDIO_EXTENSIONS: Record<string, string> = {
  webm: "audio/webm",
  mp4: "audio/mp4",
  m4a: "audio/mp4",
  mp3: "audio/mpeg",
  aac: "audio/aac",
  wav: "audio/wav",
};

const VIDEO_EXTENSIONS: Record<string, string> = {
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  "3gp": "video/3gpp",
  "3gpp": "video/3gpp",
};

export function isVideoMime(mime: string): boolean {
  return mime.split(";")[0]?.trim().toLowerCase().startsWith("video/") ?? false;
}

export function isAudioMime(mime: string): boolean {
  return mime.split(";")[0]?.trim().toLowerCase().startsWith("audio/") ?? false;
}

export function videoMimeOf(file: { type: string; name: string }): string {
  const raw = file.type.split(";")[0]?.trim().toLowerCase() ?? "";
  if (raw.startsWith("video/")) {
    return raw;
  }
  const extension = file.name.toLowerCase().split(".").pop() ?? "";
  return VIDEO_EXTENSIONS[extension] ?? "";
}

export function audioMimeOf(file: { type: string; name: string }): string {
  const raw = file.type.split(";")[0]?.trim().toLowerCase() ?? "";
  if (raw.startsWith("audio/")) {
    return raw === "audio/x-m4a" || raw === "audio/m4a"
      ? "audio/mp4"
      : raw === "audio/x-wav" || raw === "audio/wave"
        ? "audio/wav"
        : raw;
  }
  const extension = file.name.toLowerCase().split(".").pop() ?? "";
  return AUDIO_EXTENSIONS[extension] ?? "";
}

export function withAudioMime(file: File): File {
  if (videoMimeOf(file)) {
    return file;
  }
  const mime = audioMimeOf(file);
  if (!mime) {
    return file;
  }
  const current = file.type.split(";")[0]?.trim().toLowerCase() ?? "";
  if (current === mime) {
    return file;
  }
  return new File([file], file.name || "aanite", { type: mime });
}

export function withVideoMime(file: File): File {
  const mime = videoMimeOf(file);
  if (!mime) {
    return file;
  }
  const current = file.type.split(";")[0]?.trim().toLowerCase() ?? "";
  if (current === mime) {
    return file;
  }
  return new File([file], file.name || "video", { type: mime });
}

export function formatMegabytes(bytes: number): string {
  return (bytes / (1024 * 1024)).toLocaleString("fi-FI", {
    maximumFractionDigits: 1,
    minimumFractionDigits: 1,
  });
}

export function formatBytes(bytes: number): string {
  const gigabytes = bytes / (1024 * 1024 * 1024);
  if (gigabytes >= 1) {
    return `${gigabytes.toLocaleString("fi-FI", {
      maximumFractionDigits: 1,
      minimumFractionDigits: 1,
    })} Gt`;
  }
  return `${formatMegabytes(bytes)} Mt`;
}

export function formatByteLimit(bytes: number): string {
  const gigabytes = bytes / (1024 * 1024 * 1024);
  if (gigabytes >= 1) {
    return `${gigabytes.toLocaleString("fi-FI", { maximumFractionDigits: 0 })} Gt`;
  }
  return `${(bytes / (1024 * 1024)).toLocaleString("fi-FI", { maximumFractionDigits: 0 })} Mt`;
}

export function formatMinutes(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  return minutes === 1 ? "1 minuutti" : `${minutes} minuuttia`;
}

export function formatClock(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return `${minutes}:${String(rest).padStart(2, "0")}`;
}

export function oversizedVideoMessage(file: File): string {
  return `Video on liian suuri (${formatBytes(file.size)}). Raja on ${formatByteLimit(MAX_VIDEO_BYTES)}. Tallenna se puhelimeen, jotta se ei katoa.`;
}
