# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

> **Maintenance rule:** Whenever behaviour, logic, or architecture changes, update this file before closing the session.

## Task Tracking

All implementation tasks are tracked in `TASK.md` with checkboxes. Mark each task `[x]` as soon as it is completed — do not batch updates.

## Project

**Screen Recorder** is a 100% client-side SPA for capturing the screen, then cropping, trimming, and saving the recording as WebM or MP4. No files are sent to any server — all processing happens in the browser.

**Stack:** Vite + React + Tailwind CSS v4 + shadcn/ui (base-nova style, @base-ui/react primitives) + Lucide Icons + webm-muxer + mp4-muxer

**Browser targets:** Latest Chrome and latest Firefox. Both must work for all features.

**Reference project:** `/home/ykw/StickerCreator` — project structure, Tailwind/shadcn setup, and the crop/trim/encode logic all originate there. Port patterns directly; do not deviate without reason.

## Commands

```bash
npm run dev      # start dev server
npm run build    # production build (tsc -b && vite build)
npm run preview  # preview production build
npm run lint     # ESLint
```

## Repository

Local git repo on `main` branch. Commit after each meaningful change. Git identity is set repo-locally (`fypcheung@gmail.com`).

## Critical Infrastructure

Tailwind v4 is configured via `postcss.config.js` using `@tailwindcss/postcss` (not the Vite plugin). Theme tokens are mapped in `src/index.css` via `@theme inline { --color-* }`. Do **not** add a `tailwind.config.js`.

## Architecture

The app is a 2-tab UI (shadcn/ui `Tabs`): Record · About. Max width `max-w-2xl`.

---

### Tab 1 — Record

#### Steps / state machine

| Step | Description |
|------|-------------|
| `capture` | Landing UI — screen capture button only (no upload, no drag-and-drop). Button disabled with "Desktop browsers only" if `getDisplayMedia` is unavailable. |
| `recording` | Live indicator: elapsed timer (MM:SS), pulsing red dot, and a "Stop Recording" button. **No auto-stop** — recording runs until the user stops it manually. |
| `edit` | `CropEditor` — crop mask + trim filmstrip. **No speed field.** Trim window spans the full recording duration. Below the editor: audio toggle and format/quality selectors. An "Encode" button starts processing. |
| `processing` | Full-screen spinner ("Encoding…") while `transcodeVideo()` runs. No retry loop. |
| `save` | Full-width `<video>` preview of the encoded file + file size display. "Save video" button triggers a browser download. "Record again" resets to `capture`. |

#### Screen capture

```ts
navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 30 }, audio: true })
```

- `MediaRecorder` with `mimeType: 'video/webm'` collects chunks.
- **No auto-stop.** Recording continues until the user clicks "Stop Recording".
- On stop: concatenate chunks → `new Blob(chunks, { type: 'video/webm' })` → advance to `edit`.
- If `getDisplayMedia` throws (user cancelled, permission denied) show an inline error and stay on `capture`.

#### CropEditor (ported from StickerCreator)

Copy `CropEditor.tsx` from StickerCreator with these changes:

- **Remove** `trimSpeed` / `setTrimSpeed` / `handleSpeedInput` state and the Speed `<input>`. Remove all references to `speed` parameter in `applyTrim` and the `onTrimChange` callback.
- **Remove** the 3-second trim cap: replace `Math.min(3 * speed, videoDuration - start)` with `videoDuration - start`.
- `onTrimChange` callback signature becomes `(start: number, duration: number) => void` (no speed).
- Arrow-key nudge, filmstrip (10 frames), draggable trim box, and Start/Length numeric inputs carry over unchanged.
- The container aspect ratio remains `aspect-square` (square preview area, letterboxed).

#### Edit step controls (below CropEditor)

Rendered below the `CropEditor` in the `edit` step:

1. **Audio toggle** — labelled "Include audio". Default: **on**. Hidden if the captured stream has no audio track. When off, audio is dropped during transcode.

2. **Format selector** — segmented toggle: `WebM` | `MP4`. Default: `WebM`.

3. **Quality selector** — segmented toggle: `Low` | `Medium` | `High`. Default: `Medium`. Maps to:

   | Preset | FPS | Bitrate multiplier |
   |--------|-----|-------------------|
   | Low    | 12  | 1×                |
   | Medium | 24  | 4×                |
   | High   | 60  | 16×               |

   Base bitrate (bits/s) is estimated from the crop dimensions:

   ```ts
   const BASE_BITS_PER_PIXEL = 0.02     // empirically chosen (aggressive)
   const baseBitrate = outW * outH * BASE_BITS_PER_PIXEL
   // e.g. 1080p: 1920×1080×0.02 ≈ 41 kbps base
   // Low≈41 kbps @12fps, Medium≈166 kbps @24fps, High≈664 kbps @60fps
   ```

   Final bitrate = `baseBitrate * multiplier`. Both FPS and bitrate are passed to `transcodeVideo()`.

4. **Encode button** — full-width, advances to `processing`.

---

### Transcoding (`src/lib/transcode.ts`)

No Telegram size constraints → single-pass encode, no retry loop.

#### Output dimensions

Preserve the crop region at full source resolution. Round width and height to even numbers. No max-resolution cap.

```ts
function outputDims(cropW: number, cropH: number): { outW: number; outH: number } {
  return {
    outW: Math.floor(cropW / 2) * 2,
    outH: Math.floor(cropH / 2) * 2,
  }
}
```

#### Video encoding

Both WebM and MP4 paths share a common `encodeFrames()` helper:

```ts
async function encodeFrames(
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  crop: CropParams,
  outW: number, outH: number,
  trimStart: number, trimDuration: number,
  fps: number, bitrate: number,
  muxer: WebmMuxer | Mp4Muxer,
  encoder: VideoEncoder,
): Promise<void>
```

Frame capture loop uses `requestAnimationFrame`. **Backpressure**: after each `encode()` call, if `videoEncoder.encodeQueueSize > 5` the video is paused and a `dequeue` event listener resumes it when `encodeQueueSize <= 2`. This caps the number of large raw `VideoFrame` objects held in memory at once (~5 frames × frame size).

**WebM path:**
- Video codec: `vp09.00.41.08` (VP9)
- Muxer: `webm-muxer` `ArrayBufferTarget`
- Audio codec: `opus` (if audio enabled) — muxer audio codec `A_OPUS`
- Output MIME: `video/webm`

**MP4 path:**
- Video codec: `vp09.00.41.08` (VP9) — same encoder as WebM path
- Muxer: `mp4-muxer` `ArrayBufferTarget` with `codec: 'vp09'`
- Audio codec: `opus` (if audio enabled) — muxer audio codec `opus`
- Output MIME: `video/mp4`
- VP9-in-MP4 chosen over H.264 because Firefox's H.264 encoder (OpenH264) outputs Annex B bitstream without `decoderConfig.description`, which mp4-muxer requires to build the `avcC` box.
- **VP9 decoderConfig injection**: browsers never emit `meta.decoderConfig` for VP9 (it's self-describing), but mp4-muxer requires `decoderConfig.colorSpace` to build the `vpcC`/`colr` boxes. The first chunk is sent with a synthetic `{ codec: 'vp09.00.41.08', colorSpace: { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false } }`.

#### Audio pipeline (when Include Audio is on)

The raw recording blob already contains a WebM audio/video stream. Audio is re-encoded alongside video using the Web Audio API + `AudioEncoder`:

1. Create an `AudioContext`.
2. `createMediaElementSource(videoElement)` — tap the hidden playback `<video>`.
3. Connect to an `AudioWorkletNode` (or `ScriptProcessorNode` as fallback) that forwards raw PCM samples to an `AudioEncoder` instance.
4. `AudioEncoder` config:
   - Both WebM and MP4: `{ codec: 'opus', sampleRate: 48000, numberOfChannels: 2, bitrate: 128000 }`
5. Encoded audio chunks → `muxer.addAudioChunk(chunk, meta)`.
6. Audio and video encode concurrently during the frame loop.

If the source blob has no audio track (user denied system audio) the toggle is hidden and audio encoding is skipped regardless.

Requires Chrome 94+ / Edge 94+ (WebCodecs). Show an inline error if `typeof VideoEncoder === 'undefined'`.

#### Save

```ts
const url = URL.createObjectURL(blob)
const a = document.createElement('a')
a.href = url
a.download = `recording.${format === 'mp4' ? 'mp4' : 'webm'}`
a.click()
// Revoke after a short delay to allow the download to start
setTimeout(() => URL.revokeObjectURL(url), 10_000)
```

---

### Tab 2 — About

App name, one-paragraph description ("record your screen, crop, trim, and save as WebM or MP4 — entirely in your browser"), privacy note (nothing leaves the browser), and author credit. Same layout as StickerCreator's `AboutTab`.

---

## File Layout

```
src/
  App.tsx                        # 2-tab shell (Record, About)
  main.tsx
  index.css                      # Tailwind v4 theme tokens
  vite-env.d.ts
  components/
    RecordTab.tsx                 # step machine: capture → recording → edit → processing → save
    CropEditor.tsx                # ported from StickerCreator (speed removed, trim cap removed)
    AboutTab.tsx
    ui/                           # shadcn/ui primitives (button, tabs, separator, …)
  lib/
    transcode.ts                  # encodeFrames(), transcodeVideo() for both WebM and MP4
    utils.ts
  types.ts                        # CropParams, OutputFormat ('webm'|'mp4'), Quality ('low'|'medium'|'high')
```

## Known Constraints / Design Decisions

- **Browser targets** — latest Chrome and latest Firefox. Both must fully work. Firefox 130+ ships WebCodecs (`VideoEncoder`, `AudioEncoder`).
- **No recording duration limit** — memory may eventually be exhausted on very long recordings. An explicit limit will be added once a reasonable threshold is determined through testing.
- **Re-encode always** — the crop/trim step always re-encodes; there is no passthrough fast path.
- **WebCodecs required** — Chrome 94+ / Firefox 130+. Show a clear inline error if `typeof VideoEncoder === 'undefined'`.
- **H.264 / Firefox** — Firefox's H.264 VideoEncoder (OpenH264) outputs Annex B bitstream without `decoderConfig.description`. mp4-muxer requires `decoderConfig` to build the `avcC` box, so H.264 MP4 fails in Firefox. Evaluated mp4box.js as well — same fundamental problem. **Decision: use VP9 codec for the MP4 path.** VP9 works in both Chrome and Firefox (proven by the WebM path) and mp4-muxer supports `codec: 'vp09'`.
- **MP4 muxer** — using `mp4-muxer` with `codec: 'vp09'`. `mp4box` is installed but not used. mp4-muxer is deprecated upstream (successor: Mediabunny) but still functional.
- **Audio encoding complexity** — using the Web Audio API tap (`createMediaElementSource`) approach. Simpler than demuxing the raw WebM. Known risk: audio/video drift if the playback position is not perfectly in sync. Will switch to WebM demux + `AudioDecoder` approach only if drift is noticeable after testing. If `AudioWorklet` registration fails, fall back to `ScriptProcessorNode` with a deprecation note in console.
- **Encoding memory usage** — `ArrayBufferTarget` accumulates all encoded output in RAM. Peak = encoder queue (~5 frames × frame size, capped by backpressure) + full encoded file size. For 3-min 1080p medium: ~200 MB total. For 3-min 4K high: ~1.5 GB — unavoidable without streaming.
- **Future: streaming to disk** — File System Access API (`showSaveFilePicker()` → `FileSystemWritableFileStreamTarget` for webm-muxer) would eliminate the muxer's in-memory buffer. Not yet implemented; UX tradeoff is save dialog before encoding rather than after. Both Chrome and Firefox (136+) support File System Access API. Deferred — implement if memory usage proves problematic for long/4K recordings.
- **Trim defaults** — `CropEditor.handleVideoLoad` initialises trim duration with `initialTrim?.duration || v.duration` (uses `||` not `??`) so that RecordTab's initial `trimDuration = 0` correctly falls back to the full video duration. Minimum trim length is 0.1 s, enforced in `handleDurationInput` and the numeric input's `min` attribute.
