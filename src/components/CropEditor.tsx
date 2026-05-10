import { useRef, useState, useEffect, useCallback } from 'react'
import { Loader2 } from 'lucide-react'
import type { CropParams } from '@/types'

interface DisplayRect { x: number; y: number; w: number; h: number }
interface CropBox { x: number; y: number; w: number; h: number }

type DragAction = 'move' | 'resize-nw' | 'resize-ne' | 'resize-sw' | 'resize-se'
interface DragState {
  action: DragAction
  startX: number
  startY: number
  origBox: CropBox
}

const HANDLE_HIT = 18
const MIN_DIM = 40

function getContainRect(cw: number, ch: number, mw: number, mh: number): DisplayRect {
  const ca = cw / ch
  const ma = mw / mh
  if (ma > ca) {
    const w = cw; const h = cw / ma
    return { x: 0, y: (ch - h) / 2, w, h }
  } else {
    const h = ch; const w = ch * ma
    return { x: (cw - w) / 2, y: 0, w, h }
  }
}

function toCropParams(box: CropBox, display: DisplayRect, mw: number): CropParams {
  const scale = display.w / mw
  return {
    x: Math.round((box.x - display.x) / scale),
    y: Math.round((box.y - display.y) / scale),
    w: Math.round(box.w / scale),
    h: Math.round(box.h / scale),
  }
}

function fromCropParams(crop: CropParams, display: DisplayRect, mw: number): CropBox {
  const scale = display.w / mw
  return {
    x: crop.x * scale + display.x,
    y: crop.y * scale + display.y,
    w: crop.w * scale,
    h: crop.h * scale,
  }
}

function hitTest(px: number, py: number, box: CropBox): DragAction | null {
  const { x, y, w, h } = box
  if (px <= x + HANDLE_HIT && py <= y + HANDLE_HIT) return 'resize-nw'
  if (px >= x + w - HANDLE_HIT && py <= y + HANDLE_HIT) return 'resize-ne'
  if (px <= x + HANDLE_HIT && py >= y + h - HANDLE_HIT) return 'resize-sw'
  if (px >= x + w - HANDLE_HIT && py >= y + h - HANDLE_HIT) return 'resize-se'
  if (px >= x && px <= x + w && py >= y && py <= y + h) return 'move'
  return null
}

function applyDrag(action: DragAction, px: number, py: number, drag: DragState, dr: DisplayRect): CropBox {
  const o = drag.origBox

  if (action === 'move') {
    const dx = px - drag.startX
    const dy = py - drag.startY
    return {
      ...o,
      x: Math.max(dr.x, Math.min(dr.x + dr.w - o.w, o.x + dx)),
      y: Math.max(dr.y, Math.min(dr.y + dr.h - o.h, o.y + dy)),
    }
  }

  if (action === 'resize-se') {
    const fx = o.x, fy = o.y
    return {
      x: fx, y: fy,
      w: Math.max(MIN_DIM, Math.min(px - fx, dr.x + dr.w - fx)),
      h: Math.max(MIN_DIM, Math.min(py - fy, dr.y + dr.h - fy)),
    }
  }
  if (action === 'resize-nw') {
    const fx = o.x + o.w, fy = o.y + o.h
    const nx = Math.max(dr.x, Math.min(px, fx - MIN_DIM))
    const ny = Math.max(dr.y, Math.min(py, fy - MIN_DIM))
    return { x: nx, y: ny, w: fx - nx, h: fy - ny }
  }
  if (action === 'resize-ne') {
    const fx = o.x, fy = o.y + o.h
    const ny = Math.max(dr.y, Math.min(py, fy - MIN_DIM))
    return {
      x: fx, y: ny,
      w: Math.max(MIN_DIM, Math.min(px - fx, dr.x + dr.w - fx)),
      h: fy - ny,
    }
  }
  // resize-sw
  const fx = o.x + o.w, fy = o.y
  const nx = Math.max(dr.x, Math.min(px, fx - MIN_DIM))
  return {
    x: nx, y: fy,
    w: fx - nx,
    h: Math.max(MIN_DIM, Math.min(py - fy, dr.y + dr.h - fy)),
  }
}

const CURSORS: Record<DragAction, string> = {
  move: 'move',
  'resize-nw': 'nw-resize',
  'resize-ne': 'ne-resize',
  'resize-sw': 'sw-resize',
  'resize-se': 'se-resize',
}

interface Props {
  file: File | Blob
  onCropChange: (crop: CropParams) => void
  onTrimChange?: (start: number, duration: number) => void
  initialCrop?: CropParams
  initialTrim?: { start: number; duration: number }
}

export function CropEditor({ file, onCropChange, onTrimChange, initialCrop, initialTrim }: Props) {
  const containerRef = useRef<HTMLDivElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const [url, setUrl] = useState('')

  const [mediaSize, setMediaSize] = useState<{ w: number; h: number } | null>(null)
  const [containerSize, setContainerSize] = useState<{ w: number; h: number } | null>(null)
  const [cropBox, setCropBox] = useState<CropBox | null>(null)
  const [cursor, setCursor] = useState('default')

  const [videoDuration, setVideoDuration] = useState(0)
  const [trimStart, setTrimStart] = useState(0)
  const [trimDuration, setTrimDuration] = useState(0)
  const [frames, setFrames] = useState<string[]>([])
  const [framesLoading, setFramesLoading] = useState(false)
  const [playheadTime, setPlayheadTime] = useState(0)

  const dragRef = useRef<DragState | null>(null)
  const trimlineRef = useRef<HTMLDivElement>(null)
  const trimDragRef = useRef<{ startX: number; origStart: number; origDuration: number; action: 'move' | 'left' | 'right' } | null>(null)
  const currentTrimRef = useRef({ start: 0, duration: 0 })
  const extractGenRef = useRef(0)

  useEffect(() => {
    const u = URL.createObjectURL(file)
    setUrl(u)
    return () => { URL.revokeObjectURL(u) }
  }, [file])

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const ro = new ResizeObserver(entries => {
      const { width, height } = entries[0]!.contentRect
      setContainerSize({ w: width, h: height })
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const initCropBox = useCallback((ms: { w: number; h: number }, cs: { w: number; h: number }) => {
    const dr = getContainRect(cs.w, cs.h, ms.w, ms.h)
    let box: CropBox
    if (initialCrop) {
      const raw = fromCropParams(initialCrop, dr, ms.w)
      const w = Math.max(MIN_DIM, Math.min(raw.w, dr.w))
      const h = Math.max(MIN_DIM, Math.min(raw.h, dr.h))
      const x = Math.max(dr.x, Math.min(raw.x, dr.x + dr.w - w))
      const y = Math.max(dr.y, Math.min(raw.y, dr.y + dr.h - h))
      box = { x, y, w, h }
    } else {
      box = { x: dr.x, y: dr.y, w: dr.w, h: dr.h }
    }
    setCropBox(box)
    onCropChange(toCropParams(box, dr, ms.w))
  }, [onCropChange, initialCrop])

  useEffect(() => {
    if (mediaSize && containerSize && !cropBox) {
      initCropBox(mediaSize, containerSize)
    }
  }, [mediaSize, containerSize, cropBox, initCropBox])

  async function extractFrames(video: HTMLVideoElement) {
    const gen = ++extractGenRef.current
    setFramesLoading(true)
    setFrames([])
    const count = 10
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')!
    const h = 56
    const w = video.videoWidth > 0 ? Math.round(h * video.videoWidth / video.videoHeight) : h
    canvas.width = w
    canvas.height = h
    const result: string[] = []

    for (let i = 0; i < count; i++) {
      if (extractGenRef.current !== gen) return
      const t = (i / (count - 1)) * video.duration * 0.999
      video.currentTime = t
      await new Promise<void>(res => {
        video.addEventListener('seeked', () => res(), { once: true })
      })
      if (extractGenRef.current !== gen) return
      ctx.drawImage(video, 0, 0, w, h)
      result.push(canvas.toDataURL('image/jpeg', 0.6))
    }

    setFrames(result)
    setFramesLoading(false)
    video.currentTime = currentTrimRef.current.start
    void video.play()
  }

  function handleVideoLoad() {
    const v = videoRef.current!
    if (!v.videoWidth || !v.videoHeight) return
    const ms = { w: v.videoWidth, h: v.videoHeight }
    setMediaSize(ms)
    setVideoDuration(v.duration)
    const start = Math.min(initialTrim?.start ?? 0, v.duration)
    const dur = Math.min(initialTrim?.duration || v.duration, v.duration - start)
    setTrimStart(start)
    setTrimDuration(dur)
    currentTrimRef.current = { start, duration: dur }
    v.currentTime = start
    if (containerSize) initCropBox(ms, containerSize)
    if (onTrimChange) onTrimChange(start, dur)
    void extractFrames(v)
  }

  function handleTimeUpdate() {
    const v = videoRef.current
    if (!v) return
    setPlayheadTime(v.currentTime)
    if (v.currentTime >= trimStart + trimDuration) {
      v.currentTime = trimStart
    }
  }

  function handleEnded() {
    const v = videoRef.current
    if (!v) return
    v.currentTime = trimStart
    void v.play()
  }

  function getDisplayRect() {
    if (!mediaSize || !containerSize) return null
    return getContainRect(containerSize.w, containerSize.h, mediaSize.w, mediaSize.h)
  }

  function notifyCrop(box: CropBox) {
    const dr = getDisplayRect()
    if (!dr || !mediaSize) return
    onCropChange(toCropParams(box, dr, mediaSize.w))
  }

  function pointerCoords(e: React.PointerEvent<HTMLDivElement>) {
    const rect = containerRef.current!.getBoundingClientRect()
    return { px: e.clientX - rect.left, py: e.clientY - rect.top }
  }

  function handlePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (!cropBox) return
    e.preventDefault()
    const { px, py } = pointerCoords(e)
    const action = hitTest(px, py, cropBox)
    if (!action) return
    e.currentTarget.setPointerCapture(e.pointerId)
    dragRef.current = { action, startX: px, startY: py, origBox: { ...cropBox } }
    setCursor(CURSORS[action])
  }

  function handlePointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const { px, py } = pointerCoords(e)

    if (dragRef.current && cropBox) {
      const dr = getDisplayRect()
      if (!dr) return
      const newBox = applyDrag(dragRef.current.action, px, py, dragRef.current, dr)
      setCropBox(newBox)
      notifyCrop(newBox)
    } else if (cropBox) {
      const action = hitTest(px, py, cropBox)
      setCursor(action ? CURSORS[action] : 'default')
    }
  }

  function handlePointerUp() {
    dragRef.current = null
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (!cropBox) return
    const arrows = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']
    if (!arrows.includes(e.key)) return
    e.preventDefault()
    const dr = getDisplayRect()
    if (!dr) return
    const step = e.shiftKey ? 10 : 1
    const { w, h } = cropBox
    let { x, y } = cropBox
    if (e.key === 'ArrowLeft')  x = Math.max(dr.x, x - step)
    if (e.key === 'ArrowRight') x = Math.min(dr.x + dr.w - w, x + step)
    if (e.key === 'ArrowUp')    y = Math.max(dr.y, y - step)
    if (e.key === 'ArrowDown')  y = Math.min(dr.y + dr.h - h, y + step)
    const newBox = { x, y, w, h }
    setCropBox(newBox)
    notifyCrop(newBox)
  }

  // ── Trim drag ──

  function applyTrim(newStart: number, newDur: number) {
    currentTrimRef.current = { start: newStart, duration: newDur }
    setTrimStart(newStart)
    setTrimDuration(newDur)
    if (onTrimChange) onTrimChange(newStart, newDur)
  }

  function handleTrimBoxPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    e.stopPropagation()
    const timeline = trimlineRef.current
    if (timeline) timeline.setPointerCapture(e.pointerId)
    videoRef.current?.pause()
    trimDragRef.current = { startX: e.clientX, origStart: currentTrimRef.current.start, origDuration: currentTrimRef.current.duration, action: 'move' }
  }

  function handleTrimHandlePointerDown(e: React.PointerEvent<HTMLDivElement>, action: 'left' | 'right') {
    e.stopPropagation()
    const timeline = trimlineRef.current
    if (timeline) timeline.setPointerCapture(e.pointerId)
    videoRef.current?.pause()
    trimDragRef.current = { startX: e.clientX, origStart: currentTrimRef.current.start, origDuration: currentTrimRef.current.duration, action }
  }

  function handleTrimPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    if (!trimDragRef.current) return
    const timeline = trimlineRef.current
    if (!timeline) return
    const rect = timeline.getBoundingClientRect()
    const dTime = ((e.clientX - trimDragRef.current.startX) / rect.width) * videoDuration
    const { origStart, origDuration, action } = trimDragRef.current

    if (action === 'move') {
      const newStart = Math.max(0, Math.min(videoDuration - origDuration, origStart + dTime))
      currentTrimRef.current = { start: newStart, duration: origDuration }
      setTrimStart(newStart)
      if (videoRef.current) videoRef.current.currentTime = newStart
      if (onTrimChange) onTrimChange(newStart, origDuration)
    } else if (action === 'left') {
      const endTime = origStart + origDuration
      const newStart = Math.max(0, Math.min(endTime - 0.1, origStart + dTime))
      const newDur = endTime - newStart
      currentTrimRef.current = { start: newStart, duration: newDur }
      setTrimStart(newStart)
      setTrimDuration(newDur)
      if (videoRef.current) videoRef.current.currentTime = newStart
      if (onTrimChange) onTrimChange(newStart, newDur)
    } else {
      const newDur = Math.max(0.1, Math.min(videoDuration - origStart, origDuration + dTime))
      currentTrimRef.current = { start: origStart, duration: newDur }
      setTrimDuration(newDur)
      if (onTrimChange) onTrimChange(origStart, newDur)
    }
  }

  function handleTrimPointerUp() {
    if (!trimDragRef.current) return
    trimDragRef.current = null
    const v = videoRef.current
    if (v) {
      v.currentTime = currentTrimRef.current.start
      void v.play()
    }
  }

  function handleStartInput(val: string) {
    const v = parseFloat(val)
    if (isNaN(v)) return
    const dur = currentTrimRef.current.duration
    const newStart = Math.max(0, Math.min(videoDuration - dur, v))
    applyTrim(newStart, dur)
    if (videoRef.current) {
      videoRef.current.currentTime = newStart
      void videoRef.current.play()
    }
  }

  function handleDurationInput(val: string) {
    const v = parseFloat(val)
    if (isNaN(v)) return
    const { start } = currentTrimRef.current
    const maxDur = videoDuration - start
    const newDur = Math.max(0.1, Math.min(maxDur, v))
    applyTrim(start, newDur)
  }

  return (
    <div className="space-y-3">
      <div
        ref={containerRef}
        tabIndex={0}
        className="relative w-full aspect-square bg-black overflow-hidden rounded-lg select-none focus:outline-none"
        style={{ cursor }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={handlePointerUp}
        onKeyDown={handleKeyDown}
      >
        {url && (
          <video
            ref={videoRef}
            src={url}
            className="absolute inset-0 w-full h-full object-contain pointer-events-none"
            onLoadedMetadata={handleVideoLoad}
            onTimeUpdate={handleTimeUpdate}
            onEnded={handleEnded}
            autoPlay
            muted
            playsInline
          />
        )}

        {cropBox && (
          <>
            <div className="absolute pointer-events-none bg-black/60" style={{ left: 0, top: 0, width: '100%', height: cropBox.y }} />
            <div className="absolute pointer-events-none bg-black/60" style={{ left: 0, top: cropBox.y + cropBox.h, width: '100%', height: `calc(100% - ${cropBox.y + cropBox.h}px)` }} />
            <div className="absolute pointer-events-none bg-black/60" style={{ left: 0, top: cropBox.y, width: cropBox.x, height: cropBox.h }} />
            <div className="absolute pointer-events-none bg-black/60" style={{ left: cropBox.x + cropBox.w, top: cropBox.y, right: 0, height: cropBox.h }} />

            <div
              className="absolute border-2 border-white pointer-events-none"
              style={{ left: cropBox.x, top: cropBox.y, width: cropBox.w, height: cropBox.h }}
            >
              <div className="absolute inset-0 grid grid-cols-3 grid-rows-3">
                {Array.from({ length: 9 }).map((_, i) => (
                  <div key={i} className="border border-white/20" />
                ))}
              </div>
              <div className="absolute top-0 left-0 w-4 h-4 border-t-4 border-l-4 border-white -translate-x-0.5 -translate-y-0.5" />
              <div className="absolute top-0 right-0 w-4 h-4 border-t-4 border-r-4 border-white translate-x-0.5 -translate-y-0.5" />
              <div className="absolute bottom-0 left-0 w-4 h-4 border-b-4 border-l-4 border-white -translate-x-0.5 translate-y-0.5" />
              <div className="absolute bottom-0 right-0 w-4 h-4 border-b-4 border-r-4 border-white translate-x-0.5 translate-y-0.5" />
            </div>
          </>
        )}
      </div>

      {/* Trim timeline */}
      {videoDuration > 0 && (
        <div className="space-y-2">
          <div
            ref={trimlineRef}
            className="relative h-14 rounded overflow-hidden select-none touch-none"
            onPointerMove={handleTrimPointerMove}
            onPointerUp={handleTrimPointerUp}
            onPointerLeave={handleTrimPointerUp}
          >
            <div className="absolute inset-0 flex bg-muted">
              {framesLoading && frames.length === 0 && (
                <div className="absolute inset-0 flex items-center justify-center">
                  <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
                </div>
              )}
              {frames.map((src, i) => (
                <img key={i} src={src} className="h-full object-cover flex-1 min-w-0" draggable={false} alt="" />
              ))}
            </div>

            <div
              className="absolute inset-y-0 left-0 bg-black/60 pointer-events-none"
              style={{ width: `${(trimStart / videoDuration) * 100}%` }}
            />
            <div
              className="absolute inset-y-0 right-0 bg-black/60 pointer-events-none"
              style={{ width: `${Math.max(0, (videoDuration - trimStart - trimDuration) / videoDuration) * 100}%` }}
            />

            <div
              className="absolute inset-y-0 border-2 border-teal-400 cursor-grab active:cursor-grabbing"
              style={{
                left: `${(trimStart / videoDuration) * 100}%`,
                width: `${(trimDuration / videoDuration) * 100}%`,
              }}
              onPointerDown={handleTrimBoxPointerDown}
            >
              <div
                className="absolute inset-y-0 left-0 w-3 cursor-ew-resize flex items-center justify-center bg-teal-400"
                onPointerDown={e => handleTrimHandlePointerDown(e, 'left')}
              >
                <div className="w-0.5 h-4 bg-white/70 rounded-full" />
              </div>
              <div
                className="absolute inset-y-0 right-0 w-3 cursor-ew-resize flex items-center justify-center bg-teal-400"
                onPointerDown={e => handleTrimHandlePointerDown(e, 'right')}
              >
                <div className="w-0.5 h-4 bg-white/70 rounded-full" />
              </div>
            </div>

            <div
              className="absolute inset-y-0 w-0.5 bg-white/80 pointer-events-none z-10"
              style={{ left: `${(playheadTime / videoDuration) * 100}%` }}
            />
          </div>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-sm">
            <label className="flex items-center gap-1.5 text-muted-foreground">
              Start
              <input
                type="number"
                min={0}
                max={parseFloat((Math.max(0, videoDuration - trimDuration)).toFixed(1))}
                step={0.1}
                value={trimStart.toFixed(1)}
                onChange={e => handleStartInput(e.target.value)}
                className="w-20 rounded-md border bg-background px-2 py-1 text-sm text-foreground tabular-nums focus:outline-none focus:ring-1 focus:ring-ring"
              />
              s
            </label>
            <label className="flex items-center gap-1.5 text-muted-foreground">
              Length
              <input
                type="number"
                min={0.1}
                max={parseFloat((videoDuration - trimStart).toFixed(1))}
                step={0.1}
                value={trimDuration.toFixed(1)}
                onChange={e => handleDurationInput(e.target.value)}
                className="w-20 rounded-md border bg-background px-2 py-1 text-sm text-foreground tabular-nums focus:outline-none focus:ring-1 focus:ring-ring"
              />
              s
            </label>
            <span className="text-xs text-muted-foreground tabular-nums ml-auto">
              {trimDuration.toFixed(1)}s
            </span>
          </div>
        </div>
      )}
    </div>
  )
}
