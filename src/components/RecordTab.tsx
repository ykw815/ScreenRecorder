import { useRef, useState, useEffect } from 'react'
import { Button } from '@/components/ui/button'
import { CropEditor } from '@/components/CropEditor'
import { transcodeVideo } from '@/lib/transcode'
import { formatTime, formatFileSize } from '@/lib/utils'
import type { CropParams, OutputFormat, Quality } from '@/types'
import {
  Monitor, Square, ArrowLeft, Loader2, AlertCircle,
  Download, RotateCcw, Volume2, VolumeX,
} from 'lucide-react'

type Step = 'capture' | 'recording' | 'edit' | 'processing' | 'save'

const supportsScreenCapture = typeof navigator.mediaDevices?.getDisplayMedia === 'function'
const isFirefox = navigator.userAgent.includes('Firefox')

export function RecordTab() {
  const recorderRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  const [step, setStep] = useState<Step>('capture')
  const [sourceBlob, setSourceBlob] = useState<Blob | null>(null)
  const [hasAudioTrack, setHasAudioTrack] = useState(false)
  const [recordingSeconds, setRecordingSeconds] = useState(0)

  const [encodeProgress, setEncodeProgress] = useState(0)
  const [cropParams, setCropParams] = useState<CropParams | null>(null)
  const [trimStart, setTrimStart] = useState(0)
  const [trimDuration, setTrimDuration] = useState(0)
  const [includeAudio, setIncludeAudio] = useState(true)
  const [format, setFormat] = useState<OutputFormat>('webm')
  const [quality, setQuality] = useState<Quality>('medium')

  const [resultBlob, setResultBlob] = useState<Blob | null>(null)
  const [resultUrl, setResultUrl] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    if (!resultBlob) { setResultUrl(''); return }
    const url = URL.createObjectURL(resultBlob)
    setResultUrl(url)
    return () => { URL.revokeObjectURL(url) }
  }, [resultBlob])

  async function handleStartCapture() {
    setError('')
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: 30 },
        audio: true,
      })

      const audioTracks = stream.getAudioTracks()
      setHasAudioTrack(audioTracks.length > 0)
      if (audioTracks.length === 0) setIncludeAudio(false)

      chunksRef.current = []
      const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
        ? 'video/webm;codecs=vp9'
        : 'video/webm'
      const recorder = new MediaRecorder(stream, { mimeType })
      recorderRef.current = recorder

      recorder.ondataavailable = e => {
        if (e.data.size > 0) chunksRef.current.push(e.data)
      }
      recorder.onstop = () => {
        stream.getTracks().forEach(t => t.stop())
        if (timerRef.current) { clearInterval(timerRef.current); timerRef.current = null }
        setRecordingSeconds(0)
        const blob = new Blob(chunksRef.current, { type: 'video/webm' })
        setSourceBlob(blob)
        setCropParams(null)
        setTrimStart(0)
        setTrimDuration(0)
        setStep('edit')
      }

      recorder.start()
      setStep('recording')
      setRecordingSeconds(0)
      let secs = 0
      timerRef.current = setInterval(() => {
        secs++
        setRecordingSeconds(secs)
      }, 1000)

      // Stop recording if the user ends the stream via the browser UI
      stream.getVideoTracks()[0]?.addEventListener('ended', () => {
        if (recorder.state !== 'inactive') recorder.stop()
      })
    } catch (e) {
      if (e instanceof Error && e.name !== 'NotAllowedError') {
        setError(e.message)
      }
      // NotAllowedError = user cancelled the picker — no error shown
    }
  }

  function handleStopRecording() {
    recorderRef.current?.stop()
  }

  async function handleEncode() {
    if (!sourceBlob || !cropParams) return
    setError('')
    setEncodeProgress(0)
    setStep('processing')
    const ac = new AbortController()
    abortRef.current = ac
    try {
      const blob = await transcodeVideo(
        sourceBlob,
        cropParams,
        trimStart,
        trimDuration,
        quality,
        format,
        includeAudio && hasAudioTrack,
        setEncodeProgress,
        ac.signal,
      )
      setResultBlob(blob)
      setStep('save')
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') {
        setStep('edit')
        return
      }
      setError(e instanceof Error ? e.message : String(e))
      setStep('edit')
    } finally {
      abortRef.current = null
    }
  }

  function handleSave() {
    if (!resultUrl) return
    const ext = format === 'mp4' ? 'mp4' : 'webm'
    const a = document.createElement('a')
    a.href = resultUrl
    a.download = `recording.${ext}`
    a.click()
  }

  function reset() {
    setStep('capture')
    setSourceBlob(null)
    setCropParams(null)
    setResultBlob(null)
    setError('')
    setRecordingSeconds(0)
    setHasAudioTrack(false)
    setIncludeAudio(true)
  }

  // ── capture ──
  if (step === 'capture') {
    return (
      <div className="flex flex-col items-center gap-6 py-8">
        <button
          className={`flex flex-col items-center gap-4 rounded-lg border-2 border-dashed p-10 w-full transition-colors ${
            supportsScreenCapture
              ? 'hover:border-primary hover:bg-accent cursor-pointer'
              : 'opacity-50 cursor-not-allowed'
          }`}
          onClick={supportsScreenCapture ? handleStartCapture : undefined}
          disabled={!supportsScreenCapture}
        >
          <Monitor className="h-12 w-12 text-muted-foreground" />
          <div className="text-center">
            <p className="text-sm font-medium">Screen Capture</p>
            <p className="text-xs text-muted-foreground mt-1">
              {supportsScreenCapture
                ? 'Click to choose a window or screen to record'
                : 'Desktop browsers only (Chrome / Edge)'}
            </p>
          </div>
        </button>
        {error && (
          <p className="flex items-center gap-2 text-sm text-destructive">
            <AlertCircle className="h-4 w-4" />{error}
          </p>
        )}
        {isFirefox && (
          <p className="text-xs text-muted-foreground text-center">
            For faster encoding and smaller files, Chrome is recommended.
            Firefox works too.
          </p>
        )}
      </div>
    )
  }

  // ── recording ──
  if (step === 'recording') {
    return (
      <div className="flex flex-col items-center gap-6 py-8">
        <div className="flex flex-col items-center gap-4 rounded-lg border p-8 w-full text-center">
          <div className="flex items-center gap-2 text-red-500 font-medium text-lg">
            <span className="inline-block h-3 w-3 rounded-full bg-red-500 animate-pulse" />
            {formatTime(recordingSeconds)}
          </div>
          <p className="text-xs text-muted-foreground">Recording in progress</p>
          <Button variant="destructive" onClick={handleStopRecording}>
            <Square className="h-4 w-4 mr-1.5" />Stop Recording
          </Button>
        </div>
      </div>
    )
  }

  // ── edit ──
  if (step === 'edit') {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="sm" onClick={reset}>
            <ArrowLeft className="h-4 w-4 mr-1" />Record again
          </Button>
        </div>

        {sourceBlob && (
          <CropEditor
            file={sourceBlob}
            initialCrop={cropParams ?? undefined}
            initialTrim={{ start: trimStart, duration: trimDuration }}
            onCropChange={setCropParams}
            onTrimChange={(s, d) => { setTrimStart(s); setTrimDuration(d) }}
          />
        )}

        {/* Options */}
        <div className="space-y-3 pt-1">
          {hasAudioTrack && (
            <div className="flex items-center gap-3">
              <span className="text-sm text-muted-foreground w-16">Audio</span>
              <Button
                variant={includeAudio ? 'default' : 'outline'}
                size="sm"
                onClick={() => setIncludeAudio(!includeAudio)}
              >
                {includeAudio
                  ? <><Volume2 className="h-3.5 w-3.5 mr-1" />Include audio</>
                  : <><VolumeX className="h-3.5 w-3.5 mr-1" />No audio</>
                }
              </Button>
            </div>
          )}

          <div className="flex items-center gap-3">
            <span className="text-sm text-muted-foreground w-16">Format</span>
            <div className="flex gap-1">
              {(['webm', 'mp4'] as OutputFormat[]).map(f => (
                <Button
                  key={f}
                  variant={format === f ? 'default' : 'outline'}
                  size="sm"
                  onClick={() => setFormat(f)}
                >
                  {f.toUpperCase()}
                </Button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-3">
            <span className="text-sm text-muted-foreground w-16">Quality</span>
            <div className="flex gap-1">
              {(['low', 'medium', 'high'] as Quality[]).map(q => (
                <Button
                  key={q}
                  variant={quality === q ? 'default' : 'outline'}
                  size="sm"
                  onClick={() => setQuality(q)}
                >
                  {q.charAt(0).toUpperCase() + q.slice(1)}
                </Button>
              ))}
            </div>
          </div>
        </div>

        {error && (
          <p className="flex items-center gap-2 text-sm text-destructive">
            <AlertCircle className="h-4 w-4" />{error}
          </p>
        )}

        <Button onClick={handleEncode} disabled={!cropParams} className="w-full">
          Encode
        </Button>
      </div>
    )
  }

  // ── processing ──
  if (step === 'processing') {
    return (
      <div className="flex flex-col items-center gap-4 py-16">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
        <p className="text-sm text-muted-foreground">
          {encodeProgress < 90 ? `Encoding… ${encodeProgress}%` : 'Finalizing…'}
        </p>
        <div className="w-full max-w-xs h-1.5 rounded-full bg-muted overflow-hidden">
          <div
            className="h-full bg-primary rounded-full transition-all duration-150"
            style={{ width: `${encodeProgress}%` }}
          />
        </div>
        <Button variant="outline" size="sm" onClick={() => abortRef.current?.abort()}>
          Cancel
        </Button>
      </div>
    )
  }

  // ── save ──
  if (step === 'save') {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="sm" onClick={() => setStep('edit')}>
            <ArrowLeft className="h-4 w-4 mr-1" />Back
          </Button>
        </div>

        {resultUrl && (
          <video
            src={resultUrl}
            className="w-full rounded-lg bg-black"
            controls
            playsInline
          />
        )}

        {resultBlob && (
          <p className="text-sm text-muted-foreground text-center tabular-nums">
            {formatFileSize(resultBlob.size)} · {format.toUpperCase()}
          </p>
        )}

        <Button onClick={handleSave} className="w-full">
          <Download className="h-4 w-4 mr-1.5" />Save video
        </Button>
        <Button variant="outline" onClick={reset} className="w-full">
          <RotateCcw className="h-4 w-4 mr-1.5" />Record again
        </Button>
      </div>
    )
  }

  return null
}
