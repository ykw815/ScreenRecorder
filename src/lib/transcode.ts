import {
  Input, Output, BlobSource, ALL_FORMATS,
  CanvasSource, AudioBufferSource, AudioBufferSink, CanvasSink,
  WebMOutputFormat, Mp4OutputFormat, BufferTarget,
} from 'mediabunny'
import type { CropParams, OutputFormat, Quality } from '@/types'

function roundToEven(n: number): number {
  return Math.floor(n / 2) * 2
}

// Base bitrate in bits/s estimated from pixel count.
// Low=1x, Medium=4x, High=16x this base.
const BASE_BITS_PER_PIXEL = 0.02

const QUALITY_PRESETS: Record<Quality, { fps: number; bitrateMultiplier: number }> = {
  low:    { fps: 12, bitrateMultiplier: 1 },
  medium: { fps: 24, bitrateMultiplier: 4 },
  high:   { fps: 60, bitrateMultiplier: 16 },
}

function computeBitrate(outW: number, outH: number, quality: Quality): number {
  const { bitrateMultiplier } = QUALITY_PRESETS[quality]
  return Math.max(1, Math.round(outW * outH * BASE_BITS_PER_PIXEL * bitrateMultiplier))
}

export async function transcodeVideo(
  file: Blob,
  crop: CropParams,
  trimStart: number,
  trimDuration: number,
  quality: Quality,
  format: OutputFormat,
  includeAudio: boolean,
  onProgress?: (pct: number) => void,
  signal?: AbortSignal,
): Promise<Blob> {
  if (typeof VideoEncoder === 'undefined') {
    throw new Error('Video encoding requires WebCodecs support (Chrome 94+ or Edge 94+).')
  }

  const outW = roundToEven(crop.w)
  const outH = roundToEven(crop.h)
  const { fps } = QUALITY_PRESETS[quality]
  const bitrate = computeBitrate(outW, outH, quality)
  const trimEnd = trimStart + trimDuration

  // Output canvas — CanvasSource reads its dimensions and pixel data from here
  const canvas = document.createElement('canvas')
  canvas.width = outW
  canvas.height = outH
  const ctx = canvas.getContext('2d')!

  const input = new Input({
    source: new BlobSource(file),
    formats: ALL_FORMATS,
  })

  try {
    const videoTrack = await input.getPrimaryVideoTrack()
    if (!videoTrack) throw new Error('No video track found in recording')

    const audioTrack = includeAudio
      ? await input.getPrimaryAudioTrack().catch(() => null)
      : null

    const target = new BufferTarget()
    const output = new Output({
      format: format === 'webm' ? new WebMOutputFormat() : new Mp4OutputFormat(),
      target,
    })

    // Canvas dimensions and per-frame timestamps implicitly define the framerate
    const videoSource = new CanvasSource(canvas, { codec: 'vp9', bitrate })
    await output.addVideoTrack(videoSource)

    let audioSource: AudioBufferSource | null = null
    if (audioTrack) {
      audioSource = new AudioBufferSource({ codec: 'opus', bitrate: 128_000 })
      await output.addAudioTrack(audioSource)
    }

    await output.start()

    // Build target timestamps at our output fps, decode, crop, and re-encode
    const frameCount = Math.ceil(trimDuration * fps)
    const sourceTimestamps = Array.from({ length: frameCount }, (_, i) => trimStart + i / fps)
    const videoSink = new CanvasSink(videoTrack)
    let outFrameIdx = 0
    for await (const wrapped of videoSink.canvasesAtTimestamps(sourceTimestamps)) {
      if (!wrapped) { outFrameIdx++; continue }
      ctx.drawImage(wrapped.canvas, crop.x, crop.y, outW, outH, 0, 0, outW, outH)
      await videoSource.add(outFrameIdx / fps, 1 / fps)
      outFrameIdx++
      onProgress?.(Math.round((outFrameIdx / frameCount) * 90))
      if (signal?.aborted) throw new DOMException('Encoding cancelled', 'AbortError')
    }

    // Decode audio over the trim range and re-encode as Opus
    if (audioSource && audioTrack) {
      const audioSink = new AudioBufferSink(audioTrack)
      for await (const wrapped of audioSink.buffers(trimStart, trimEnd)) {
        await audioSource.add(wrapped.buffer)
      }
    }

    await output.finalize()
    onProgress?.(100)

    const mimeType = format === 'webm' ? 'video/webm' : 'video/mp4'
    return new Blob([target.buffer!], { type: mimeType })
  } finally {
    await input.dispose()
  }
}
