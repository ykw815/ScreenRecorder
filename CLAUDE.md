# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

> **Maintenance rule:** Whenever behaviour, logic, or architecture changes, update this file before closing the session.

## Project

**Screen Recorder** is a 100% client-side SPA for capturing the screen, then cropping, trimming, and saving the recording as WebM or MP4. No files are sent to any server — all processing happens in the browser.

**Stack:** Vite + React + Tailwind CSS v4 + shadcn/ui (base-nova style, @base-ui/react primitives) + Lucide Icons + mediabunny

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

Vite is aliased to load mediabunny's pre-built ESM bundle (`mediabunny/dist/bundles/mediabunny.mjs`) instead of the CJS bundle that Vite would otherwise resolve. Do **not** remove this alias — Firefox rejects the CJS build with a MIME-type error.

## Architecture

The app is a 2-tab UI (shadcn/ui `Tabs`): Record · About. Max width `max-w-4xl`.

---

### Tab 1 — Record

#### Steps / state machine

| Step | Description |
|------|-------------|
| `capture` | Landing UI — screen capture button only. Button disabled with "Desktop browsers only" if `getDisplayMedia` is unavailable. Firefox users see a hint recommending Chrome for faster encoding. |
| `recording` | Live indicator: elapsed timer (MM:SS), pulsing red dot, and a "Stop Recording" button. **No auto-stop** — recording runs until the user stops it manually. |
| `edit` | `CropEditor` — crop mask + trim filmstrip. **No speed field.** Trim window spans the full recording duration. Below the editor: audio toggle and format/quality selectors. An "Encode" button starts processing. |
| `processing` | Spinner + progress bar. Video encoding reports 0–90%; "Finalizing…" shows at 90–100% while audio is muxed and the container is written. A **Cancel** button aborts encoding via `AbortSignal` and returns to `edit`. |
| `save` | Full-width `<video>` preview of the encoded file + file size display. "Save video" triggers a browser download using the existing `resultUrl`. "Record again" resets to `capture`. |

#### Screen capture

```ts
navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 30 }, audio: true })
```

- `MediaRecorder` with `mimeType: 'video/webm'` collects chunks.
- **No auto-stop.** Recording continues until the user clicks "Stop Recording".
- On stop: concatenate chunks → `new Blob(chunks, { type: 'video/webm' })` → advance to `edit`.
- If `getDisplayMedia` throws (user cancelled, permission denied) show an inline error and stay on `capture`.

#### CropEditor (ported from StickerCreator)

Ported from StickerCreator with these changes applied:

- **Removed** `trimSpeed` / `setTrimSpeed` / `handleSpeedInput` state and the Speed `<input>`.
- **Removed** the 3-second trim cap.
- `onTrimChange` callback signature: `(start: number, duration: number) => void` (no speed).
- **Trim handles**: left and right teal handles on the trim bar independently move the start/end. Middle drag moves the whole range. Three `action` values: `'move' | 'left' | 'right'`.
- Arrow-key nudge, filmstrip (10 frames), draggable trim box, and Start/Length numeric inputs carry over unchanged.
- Container aspect ratio is `aspect-video` (16:9) to match typical screen recording dimensions.

#### Edit step controls (below CropEditor)

1. **Audio toggle** — labelled "Include audio". Default: **on**. Hidden if the captured stream has no audio track.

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

   Final bitrate = `baseBitrate * multiplier`.

4. **Encode button** — full-width, advances to `processing`.

---

### Transcoding (`src/lib/transcode.ts`)

Uses **mediabunny** for both demuxing the raw recording and muxing the output. Encoding is fully decoupled from real-time playback — no `<video>` element, no `requestAnimationFrame` loop.

`QUALITY_PRESETS` and `computeBitrate` are module-private (not exported).

#### Signature

```ts
transcodeVideo(
  file: Blob,
  crop: CropParams,
  trimStart: number,
  trimDuration: number,
  quality: Quality,
  format: OutputFormat,
  includeAudio: boolean,
  onProgress?: (pct: number) => void,  // 0–90 video, 100 after finalize
  signal?: AbortSignal,                // checked after each frame; throws AbortError if aborted
): Promise<Blob>
```

#### Output dimensions

Preserve the crop region at full source resolution. Round width and height to even numbers. No max-resolution cap.

```ts
outW = Math.floor(cropW / 2) * 2
outH = Math.floor(cropH / 2) * 2
```

#### Pipeline

1. Open the recording blob with `new Input({ source: new BlobSource(file), formats: ALL_FORMATS })`
2. Get the primary video track (and audio track if audio is enabled)
3. Create `Output` with `WebMOutputFormat` or `Mp4OutputFormat` and a `BufferTarget`
4. Add a `CanvasSource(canvas, { codec: 'vp9', bitrate })` video track — canvas dimensions set outW×outH
5. Add an `AudioBufferSource({ codec: 'opus', bitrate: 128_000 })` audio track (if audio)
6. Call `output.start()`
7. **Video**: build target-fps timestamps over `[trimStart, trimEnd)` → `CanvasSink.canvasesAtTimestamps()` decodes faster than real-time → `ctx.drawImage` crops → `videoSource.add(outFrameIdx/fps, 1/fps)` encodes to VP9. Progress: `Math.round((outFrameIdx / frameCount) * 90)`. Checks `signal.aborted` after each frame.
8. **Audio**: `AudioBufferSink.buffers(trimStart, trimEnd)` decodes → `audioSource.add(wrapped.buffer)` re-encodes as Opus
9. `output.finalize()` → `onProgress?.(100)` → `new Blob([target.buffer!], { type: mimeType })`

#### Save

`handleSave` in RecordTab reuses the existing `resultUrl` object URL (managed by a `useEffect` tied to `resultBlob`). No second `createObjectURL` call is needed.

```ts
const a = document.createElement('a')
a.href = resultUrl
a.download = `recording.${format === 'mp4' ? 'mp4' : 'webm'}`
a.click()
```

---

### Tab 2 — About

App name, one-paragraph description, how-it-works bullet list, requirements (Chrome 94+ / Edge 94+ / Firefox 130+), and privacy note.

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
    CropEditor.tsx                # ported from StickerCreator (speed removed, trim cap removed, aspect-video)
    AboutTab.tsx
    ui/                           # shadcn/ui primitives (button, tabs, separator, …)
  lib/
    transcode.ts                  # transcodeVideo() — mediabunny decode + VP9/Opus encode for WebM and MP4
    utils.ts
  types.ts                        # CropParams, OutputFormat ('webm'|'mp4'), Quality ('low'|'medium'|'high')
```

## Known Constraints / Design Decisions

- **Browser targets** — latest Chrome and latest Firefox. Both must fully work. Firefox 130+ ships WebCodecs (`VideoEncoder`, `AudioEncoder`). Firefox encoding is slower and produces larger files than Chrome (VP9 encoder difference); an informational hint to use Chrome is shown on the capture screen.
- **No recording duration limit** — memory may eventually be exhausted on very long recordings. Deferred until a reasonable threshold is established through testing.
- **Re-encode always** — crop/trim always re-encodes; there is no passthrough fast path.
- **WebCodecs required** — Chrome 94+ / Firefox 130+. Shows a clear inline error if `typeof VideoEncoder === 'undefined'`.
- **VP9 for both formats** — H.264 was rejected because Firefox's OpenH264 encoder outputs Annex B without `decoderConfig.description`. VP9 works in Chrome and Firefox for both WebM and MP4 via mediabunny.
- **mediabunny** — single package handling demux (recording blob → decoded frames) + mux (VP9/Opus → WebM or MP4). Replaces webm-muxer and mp4-muxer. Vite alias forces ESM bundle to avoid Firefox MIME-type error with the CJS bundle.
- **Encoding memory usage** — `BufferTarget` accumulates all encoded output in RAM. For 3-min 1080p medium: ~50–100 MB typical. Streaming to disk via File System Access API deferred.
- **Cancel encoding** — `AbortController` created in `handleEncode`, signal passed to `transcodeVideo`. Checked after each video frame; throws `DOMException('AbortError')`, caught silently in `handleEncode` (returns to `edit` with no error message).
- **Trim defaults** — `CropEditor.handleVideoLoad` initialises trim duration with `initialTrim?.duration || v.duration` (uses `||` not `??`) so that RecordTab's initial `trimDuration = 0` correctly falls back to the full video duration. Minimum trim length is 0.1 s.
