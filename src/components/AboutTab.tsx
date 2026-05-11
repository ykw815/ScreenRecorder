export function AboutTab() {
  return (
    <div className="space-y-6 max-w-sm">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Screen Recorder</h1>
        <p className="mt-1 text-sm text-muted-foreground">by YKW-Welkin (2026)</p>
      </div>

      <p className="text-sm text-muted-foreground leading-relaxed">
        A browser-based tool for recording your screen, then cropping, trimming, and
        saving the result as WebM or MP4. Everything runs locally — no files are sent
        to any server.
      </p>

      <div className="space-y-1.5 text-sm">
        <p className="font-medium">How it works</p>
        <ul className="list-disc list-inside space-y-1 text-muted-foreground">
          <li>Click "Screen Capture" and pick a window or screen</li>
          <li>Stop recording when you're done</li>
          <li>Crop the frame and trim the timeline</li>
          <li>Choose WebM or MP4, pick a quality, then encode</li>
          <li>Download the finished video to your PC</li>
        </ul>
      </div>

      <div className="space-y-1.5 text-sm">
        <p className="font-medium">Requirements</p>
        <p className="text-muted-foreground">
          Chrome 94+, Edge 94+, or Firefox 130+ (WebCodecs API required for encoding).
        </p>
      </div>

      <p className="text-xs text-muted-foreground">
        All processing happens in your browser. Nothing leaves your device.
      </p>
    </div>
  )
}
