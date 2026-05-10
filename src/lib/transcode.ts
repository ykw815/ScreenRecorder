import { Muxer as WebmMuxer, ArrayBufferTarget as WebmTarget } from 'webm-muxer'
import { Muxer as Mp4Muxer, ArrayBufferTarget as Mp4Target } from 'mp4-muxer'
import type { CropParams, OutputFormat, Quality } from '@/types'

function roundToEven(n: number): number {
  return Math.floor(n / 2) * 2
}

function toError(e: unknown): Error {
  return e instanceof Error ? e : new Error(String(e))
}

// Base bitrate in bits/s estimated from pixel count.
// Low=1x, Medium=2x, High=4x this base.
const BASE_BITS_PER_PIXEL = 0.02

export const QUALITY_PRESETS: Record<Quality, { fps: number; bitrateMultiplier: number }> = {
  low:    { fps: 12, bitrateMultiplier: 1 },
  medium: { fps: 24, bitrateMultiplier: 4 },
  high:   { fps: 60, bitrateMultiplier: 16 },
}

export function computeBitrate(outW: number, outH: number, quality: Quality): number {
  const { bitrateMultiplier } = QUALITY_PRESETS[quality]
  return outW * outH * BASE_BITS_PER_PIXEL * bitrateMultiplier
}

function loadVideo(url: string, muted: boolean): Promise<HTMLVideoElement> {
  return new Promise<HTMLVideoElement>((resolve, reject) => {
    const v = document.createElement('video')
    v.muted = muted
    v.playsInline = true
    v.src = url
    v.addEventListener('loadedmetadata', () => resolve(v), { once: true })
    v.addEventListener('error', () => reject(new Error('Failed to load video')), { once: true })
  })
}

interface AudioTap {
  encoder: AudioEncoder
  audioCtx: AudioContext
  teardown: () => void
}

function createAudioTap(
  video: HTMLVideoElement,
  onChunk: (chunk: EncodedAudioChunk, meta: EncodedAudioChunkMetadata) => void,
  onError: (e: Error) => void,
): AudioTap {
  const audioCtx = new AudioContext({ sampleRate: 48000 })

  const encoder = new AudioEncoder({
    output: (chunk, meta) => onChunk(chunk, meta!),
    error: (e) => onError(toError(e)),
  })

  encoder.configure({
    codec: 'opus',
    sampleRate: 48000,
    numberOfChannels: 2,
    bitrate: 128_000,
  })

  const source = audioCtx.createMediaElementSource(video)

  // Silence speakers; route through a zero-gain node
  const silencer = audioCtx.createGain()
  silencer.gain.value = 0
  source.connect(silencer)
  silencer.connect(audioCtx.destination)

  // ScriptProcessorNode captures PCM samples (deprecated but universally supported)
  const processor = audioCtx.createScriptProcessor(4096, 2, 2)
  source.connect(processor)
  processor.connect(audioCtx.destination)

  let audioTimestamp = 0

  processor.onaudioprocess = (e) => {
    const ch0 = e.inputBuffer.getChannelData(0)
    const ch1 = e.inputBuffer.numberOfChannels > 1
      ? e.inputBuffer.getChannelData(1)
      : ch0 // duplicate mono → stereo

    const frameCount = ch0.length
    const planar = new Float32Array(frameCount * 2)
    planar.set(ch0, 0)
    planar.set(ch1, frameCount)

    const frame = new AudioData({
      format: 'f32-planar',
      sampleRate: 48000,
      numberOfFrames: frameCount,
      numberOfChannels: 2,
      timestamp: audioTimestamp,
      data: planar,
    })
    encoder.encode(frame)
    frame.close()
    audioTimestamp += Math.round(frameCount * (1_000_000 / 48000))
  }

  const teardown = () => {
    processor.onaudioprocess = null
    processor.disconnect()
    source.disconnect()
    silencer.disconnect()
  }

  return { encoder, audioCtx, teardown }
}

async function encodeFrames(
  video: HTMLVideoElement,
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  crop: CropParams,
  outW: number,
  outH: number,
  trimStart: number,
  trimDuration: number,
  fps: number,
  bitrate: number,
  videoCodec: string,
  bitrateMode: VideoEncoderBitrateMode,
  addVideoChunk: (chunk: EncodedVideoChunk, meta: EncodedVideoChunkMetadata) => void,
  audioEncoder: AudioEncoder | null,
): Promise<void> {
  const srcW = roundToEven(crop.w)
  const srcH = roundToEven(crop.h)

  let encodeError: Error | null = null

  const videoEncoder = new VideoEncoder({
    output: (chunk, meta) => addVideoChunk(chunk, meta!),
    error: (e) => { encodeError = toError(e) },
  })

  videoEncoder.configure({
    codec: videoCodec,
    width: outW,
    height: outH,
    bitrate,
    bitrateMode,
    framerate: fps,
  })

  // Fast-forward playback when there's no audio tap — audio stays in sync at 1×
  video.playbackRate = audioEncoder ? 1 : 8

  // Seek to trim start before playing
  await new Promise<void>(resolve => {
    video.addEventListener('seeked', () => resolve(), { once: true })
    video.currentTime = trimStart
  })

  const deadline = trimStart + trimDuration
  let frameCount = 0

  await new Promise<void>((resolve, reject) => {
    let rafId: number
    let backpressured = false

    // Resume encoding after the encoder queue drains below the low watermark.
    function onDequeue() {
      if (!backpressured || videoEncoder.encodeQueueSize > 2) return
      backpressured = false
      video.play().then(() => { rafId = requestAnimationFrame(draw) }).catch(reject)
    }
    videoEncoder.addEventListener('dequeue', onDequeue)

    function draw() {
      if (encodeError) { cancelAnimationFrame(rafId); reject(encodeError); return }
      if (video.currentTime >= deadline || video.ended) {
        cancelAnimationFrame(rafId)
        video.pause()
        videoEncoder.removeEventListener('dequeue', onDequeue)
        resolve()
        return
      }
      const nextFrameSourceTime = trimStart + (frameCount / fps)
      if (video.currentTime >= nextFrameSourceTime) {
        ctx.drawImage(video, crop.x, crop.y, srcW, srcH, 0, 0, outW, outH)
        const vf = new VideoFrame(canvas, {
          timestamp: Math.round(frameCount * (1_000_000 / fps)),
          duration: Math.round(1_000_000 / fps),
        })
        // Key frame every 2 seconds
        videoEncoder.encode(vf, { keyFrame: frameCount % (fps * 2) === 0 })
        vf.close()
        frameCount++

        // Backpressure: pause video when encoder queue is too deep to cap
        // the number of large raw VideoFrames held in memory at once.
        if (videoEncoder.encodeQueueSize > 5) {
          backpressured = true
          video.pause()
          return  // onDequeue will restart the rAF loop
        }
      }
      rafId = requestAnimationFrame(draw)
    }

    video.play().then(() => { rafId = requestAnimationFrame(draw) }).catch(reject)
  })

  if (encodeError) throw encodeError
  await videoEncoder.flush()
  videoEncoder.close()

  if (audioEncoder) {
    await audioEncoder.flush()
    audioEncoder.close()
  }
}

export async function transcodeVideo(
  file: Blob,
  crop: CropParams,
  trimStart: number,
  trimDuration: number,
  quality: Quality,
  format: OutputFormat,
  includeAudio: boolean,
): Promise<Blob> {
  if (typeof VideoEncoder === 'undefined') {
    throw new Error('Video encoding requires WebCodecs support (Chrome 94+ or Edge 94+).')
  }

  const outW = roundToEven(crop.w)
  const outH = roundToEven(crop.h)
  const { fps } = QUALITY_PRESETS[quality]
  const bitrate = computeBitrate(outW, outH, quality)

  const canvas = document.createElement('canvas')
  canvas.width = outW
  canvas.height = outH
  const ctx = canvas.getContext('2d')!

  const url = URL.createObjectURL(file)
  try {
    // Unmuted video so Web Audio API can tap the audio stream
    const video = await loadVideo(url, !includeAudio)

    let audioTap: AudioTap | null = null
    let audioEncoder: AudioEncoder | null = null
    let audioError: Error | null = null

    if (format === 'webm') {
      const target = new WebmTarget()
      const muxer = new WebmMuxer({
        target,
        video: { codec: 'V_VP9', width: outW, height: outH, frameRate: fps },
        ...(includeAudio ? { audio: { codec: 'A_OPUS', numberOfChannels: 2, sampleRate: 48000 } } : {}),
        firstTimestampBehavior: 'offset',
      })

      if (includeAudio) {
        audioTap = createAudioTap(
          video,
          (chunk, meta) => muxer.addAudioChunk(chunk, meta),
          (e) => { audioError = e },
        )
        audioEncoder = audioTap.encoder
        await audioTap.audioCtx.resume()
      }

      await encodeFrames(
        video, canvas, ctx, crop, outW, outH,
        trimStart, trimDuration, fps, bitrate,
        'vp09.00.41.08', 'constant',
        (chunk, meta) => muxer.addVideoChunk(chunk, meta),
        audioEncoder,
      )

      if (audioError) throw audioError
      audioTap?.teardown()
      await audioTap?.audioCtx.close()

      muxer.finalize()
      return new Blob([target.buffer], { type: 'video/webm' })

    } else {
      const target = new Mp4Target()
      const muxer = new Mp4Muxer({
        target,
        video: { codec: 'vp9', width: outW, height: outH },
        ...(includeAudio ? { audio: { codec: 'opus', numberOfChannels: 2, sampleRate: 48000 } } : {}),
        fastStart: 'in-memory',
      })

      if (includeAudio) {
        audioTap = createAudioTap(
          video,
          (chunk, meta) => muxer.addAudioChunk(chunk, meta),
          (e) => { audioError = e },
        )
        audioEncoder = audioTap.encoder
        await audioTap.audioCtx.resume()
      }

      // mp4-muxer requires meta.decoderConfig.colorSpace on the first chunk to
      // build the vpcC box, but browsers don't include colorSpace for VP9.
      // Inject a synthetic decoderConfig on the first chunk only.
      const vp9Meta = {
        decoderConfig: {
          codec: 'vp09.00.41.08',
          colorSpace: { primaries: 'bt709' as const, transfer: 'bt709' as const, matrix: 'bt709' as const, fullRange: false },
        },
      }
      let firstMp4Chunk = true
      const addMp4VideoChunk = (chunk: EncodedVideoChunk, chunkMeta: EncodedVideoChunkMetadata) => {
        if (firstMp4Chunk) {
          firstMp4Chunk = false
          muxer.addVideoChunk(chunk, vp9Meta)
        } else {
          muxer.addVideoChunk(chunk, chunkMeta)
        }
      }

      await encodeFrames(
        video, canvas, ctx, crop, outW, outH,
        trimStart, trimDuration, fps, bitrate,
        'vp09.00.41.08', 'constant',
        addMp4VideoChunk,
        audioEncoder,
      )

      if (audioError) throw audioError
      audioTap?.teardown()
      await audioTap?.audioCtx.close()

      muxer.finalize()
      return new Blob([target.buffer], { type: 'video/mp4' })
    }
  } finally {
    URL.revokeObjectURL(url)
  }
}
