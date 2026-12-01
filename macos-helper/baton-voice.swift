import Foundation
import AVFoundation
import Speech
import CoreAudio

// Ensure unbuffered line-by-line NDJSON output when piped to Rust/Tauri
setbuf(stdout, nil)
setbuf(stderr, nil)

private let outputLock = NSLock()

func emitJSON(_ dict: [String: Any]) {
    outputLock.lock()
    defer { outputLock.unlock() }
    if let data = try? JSONSerialization.data(withJSONObject: dict, options: []),
       let line = String(data: data, encoding: .utf8) {
        FileHandle.standardOutput.write((line + "\n").data(using: .utf8)!)
    }
}

func emitReady(device: String) {
    emitJSON(["type": "ready", "device": device])
}

func emitLevel(rms: Double) {
    let clamped = min(1.0, max(0.0, rms))
    let rounded = (clamped * 1000.0).rounded() / 1000.0
    emitJSON(["type": "level", "rms": rounded])
}

func emitPartial(text: String) {
    emitJSON(["type": "partial", "text": text])
}

func emitFinal(text: String) {
    emitJSON(["type": "final", "text": text])
}

func emitError(message: String) {
    emitJSON(["type": "error", "message": message])
}

struct AudioHardwareInfo {
    let hasInput: Bool
    let deviceName: String
    let sampleRate: Double
    let channels: Int
}

func queryDefaultInputHardware() -> AudioHardwareInfo {
    var deviceID = AudioDeviceID(0)
    var propSize = UInt32(MemoryLayout<AudioDeviceID>.size)
    var defaultAddr = AudioObjectPropertyAddress(
        mSelector: kAudioHardwarePropertyDefaultInputDevice,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )

    let status = AudioObjectGetPropertyData(
        AudioObjectID(kAudioObjectSystemObject),
        &defaultAddr,
        0,
        nil,
        &propSize,
        &deviceID
    )

    guard status == noErr, deviceID != kAudioObjectUnknown else {
        if let captureDevice = AVCaptureDevice.default(for: .audio) {
            return AudioHardwareInfo(
                hasInput: true,
                deviceName: captureDevice.localizedName,
                sampleRate: 44100.0,
                channels: 1
            )
        }
        return AudioHardwareInfo(hasInput: false, deviceName: "None", sampleRate: 0, channels: 0)
    }

    // Count input channels via stream configuration
    var streamAddr = AudioObjectPropertyAddress(
        mSelector: kAudioDevicePropertyStreamConfiguration,
        mScope: kAudioObjectPropertyScopeInput,
        mElement: kAudioObjectPropertyElementMain
    )
    var streamSize: UInt32 = 0
    var totalChannels = 0
    if AudioObjectGetPropertyDataSize(deviceID, &streamAddr, 0, nil, &streamSize) == noErr, streamSize > 0 {
        let rawPtr = UnsafeMutableRawPointer.allocate(
            byteCount: Int(streamSize),
            alignment: MemoryLayout<AudioBufferList>.alignment
        )
        defer { rawPtr.deallocate() }
        if AudioObjectGetPropertyData(deviceID, &streamAddr, 0, nil, &streamSize, rawPtr) == noErr {
            let bufferList = UnsafeMutableAudioBufferListPointer(rawPtr.assumingMemoryBound(to: AudioBufferList.self))
            for buf in bufferList {
                totalChannels += Int(buf.mNumberChannels)
            }
        }
    }

    // Nominal sample rate
    var sampleRate: Float64 = 44100.0
    var rateSize = UInt32(MemoryLayout<Float64>.size)
    var rateAddr = AudioObjectPropertyAddress(
        mSelector: kAudioDevicePropertyNominalSampleRate,
        mScope: kAudioObjectPropertyScopeInput,
        mElement: kAudioObjectPropertyElementMain
    )
    _ = AudioObjectGetPropertyData(deviceID, &rateAddr, 0, nil, &rateSize, &sampleRate)

    let name = AVCaptureDevice.default(for: .audio)?.localizedName ?? "Default Input (\(deviceID))"
    let hasInput = totalChannels > 0 || AVCaptureDevice.default(for: .audio) != nil

    return AudioHardwareInfo(
        hasInput: hasInput,
        deviceName: name,
        sampleRate: sampleRate,
        channels: max(totalChannels, hasInput ? 1 : 0)
    )
}

func micAuthString(_ status: AVAuthorizationStatus) -> String {
    switch status {
    case .authorized: return "authorized"
    case .notDetermined: return "notDetermined"
    case .denied: return "denied"
    case .restricted: return "restricted"
    @unknown default: return "unknown"
    }
}

func speechAuthString(_ status: SFSpeechRecognizerAuthorizationStatus) -> String {
    switch status {
    case .authorized: return "authorized"
    case .notDetermined: return "notDetermined"
    case .denied: return "denied"
    case .restricted: return "restricted"
    @unknown default: return "unknown"
    }
}

func resolveSpeechRecognizer(preferredLocale: String) -> (SFSpeechRecognizer?, String) {
    let candidates = [
        preferredLocale,
        Locale.current.identifier,
        "zh-CN",
        "en-US"
    ]
    var seen = Set<String>()
    for id in candidates {
        if id.isEmpty || seen.contains(id) { continue }
        seen.insert(id)
        if let rec = SFSpeechRecognizer(locale: Locale(identifier: id)), rec.isAvailable {
            return (rec, id)
        }
    }
    for id in candidates {
        if let rec = SFSpeechRecognizer(locale: Locale(identifier: id)) {
            return (rec, id)
        }
    }
    if let fallback = SFSpeechRecognizer() {
        return (fallback, fallback.locale.identifier)
    }
    return (nil, preferredLocale)
}

struct CLIOptions {
    var checkOnly = false
    var showHelp = false
    var locale = "zh-CN"
    var recordWavPath: String? = nil
    var preferOnDevice = false
}

func parseArgs() -> CLIOptions {
    var opts = CLIOptions()
    let args = Array(CommandLine.arguments.dropFirst())
    var i = 0
    while i < args.count {
        switch args[i] {
        case "--check", "check":
            opts.checkOnly = true
        case "--help", "-h":
            opts.showHelp = true
        case "--on-device":
            opts.preferOnDevice = true
        case "--locale":
            if i + 1 < args.count {
                opts.locale = args[i + 1]
                i += 1
            }
        case "--record-wav":
            if i + 1 < args.count {
                opts.recordWavPath = args[i + 1]
                i += 1
            }
        default:
            break
        }
        i += 1
    }
    return opts
}

func runCheck(opts: CLIOptions) -> Never {
    let hw = queryDefaultInputHardware()
    let micStatus = AVCaptureDevice.authorizationStatus(for: .audio)
    let speechStatus = SFSpeechRecognizer.authorizationStatus()
    let (recognizer, resolvedLocale) = resolveSpeechRecognizer(preferredLocale: opts.locale)

    let speechAvailable = recognizer?.isAvailable ?? false
    let supportsOnDevice = recognizer?.supportsOnDeviceRecognition ?? false
    let micBlocked = (micStatus == .denied || micStatus == .restricted)

    let payload: [String: Any] = [
        "type": "status",
        "ok": hw.hasInput && !micBlocked,
        "available": hw.hasInput && !micBlocked,
        "hasInputDevice": hw.hasInput,
        "device": hw.deviceName,
        "sampleRate": Int(hw.sampleRate),
        "channels": hw.channels,
        "micPermission": micAuthString(micStatus),
        "speechPermission": speechAuthString(speechStatus),
        "speechAvailable": speechAvailable,
        "supportsOnDevice": supportsOnDevice,
        "locale": resolvedLocale
    ]
    emitJSON(payload)
    exit(0)
}

final class VoiceSessionController: @unchecked Sendable {
    private let opts: CLIOptions
    private let audioEngine = AVAudioEngine()
    private var recognitionRequest: SFSpeechAudioBufferRecognitionRequest?
    private var recognitionTask: SFSpeechRecognitionTask?
    private var recognizer: SFSpeechRecognizer?
    private var wavFile: AVAudioFile?

    private let stateLock = NSLock()
    private var isStopping = false
    private var accumulatedFinalText = ""
    private var currentSegmentText = ""
    private var lastEmittedPartial = ""
    private var emittedFinalOnStop = false
    private var lastLevelEmitTime: TimeInterval = 0

    init(opts: CLIOptions) {
        self.opts = opts
    }

    private func combinedTranscript() -> String {
        stateLock.lock()
        defer { stateLock.unlock() }
        if accumulatedFinalText.isEmpty {
            return currentSegmentText
        }
        if currentSegmentText.isEmpty {
            return accumulatedFinalText
        }
        return accumulatedFinalText + currentSegmentText
    }

    func start() {
        let hw = queryDefaultInputHardware()
        guard hw.hasInput else {
            emitError(message: "No audio input device detected on this Mac.")
            exit(1)
        }

        let micStatus = AVCaptureDevice.authorizationStatus(for: .audio)
        switch micStatus {
        case .denied, .restricted:
            emitError(message: "Microphone permission is \(micAuthString(micStatus)). Enable Microphone access in System Settings > Privacy & Security.")
            exit(1)
        case .notDetermined:
            AVCaptureDevice.requestAccess(for: .audio) { [weak self] granted in
                DispatchQueue.main.async {
                    guard let self = self else { return }
                    if granted {
                        self.prepareSpeechAndEngine(hw: hw)
                    } else {
                        emitError(message: "Microphone permission was not granted.")
                        exit(1)
                    }
                }
            }
        case .authorized:
            prepareSpeechAndEngine(hw: hw)
        @unknown default:
            prepareSpeechAndEngine(hw: hw)
        }
    }

    private func prepareSpeechAndEngine(hw: AudioHardwareInfo) {
        stateLock.lock()
        let stopping = isStopping
        stateLock.unlock()
        if stopping { return }

        let speechStatus = SFSpeechRecognizer.authorizationStatus()
        switch speechStatus {
        case .authorized:
            launchEngine(hw: hw, speechAuthorized: true)
        case .notDetermined:
            // Start audio engine immediately for instant RMS levels & WAV capture,
            // and attach Speech recognizer as soon as authorization resolves!
            launchEngine(hw: hw, speechAuthorized: false)
            SFSpeechRecognizer.requestAuthorization { [weak self] status in
                DispatchQueue.main.async {
                    guard let self = self, status == .authorized else { return }
                    self.attachSpeechRecognizerIfRunning()
                }
            }
        case .denied, .restricted:
            launchEngine(hw: hw, speechAuthorized: false)
        @unknown default:
            launchEngine(hw: hw, speechAuthorized: false)
        }
    }

    private func attachSpeechRecognizerIfRunning() {
        stateLock.lock()
        let stopping = isStopping
        let alreadyAttached = (recognitionRequest != nil)
        stateLock.unlock()
        if stopping || alreadyAttached || !audioEngine.isRunning { return }

        let (rec, _) = resolveSpeechRecognizer(preferredLocale: opts.locale)
        self.recognizer = rec
        if let rec = rec, rec.isAvailable {
            startRecognitionSegment(with: rec, useOnDevice: opts.preferOnDevice && rec.supportsOnDeviceRecognition)
        }
    }

    private func launchEngine(hw: AudioHardwareInfo, speechAuthorized: Bool) {
        let inputNode = audioEngine.inputNode
        let format = inputNode.outputFormat(forBus: 0)
        guard format.sampleRate > 0 && format.channelCount > 0 else {
            emitError(message: "Invalid audio input format from \(hw.deviceName).")
            exit(1)
        }

        // Set up optional WAV recording
        if let wavPath = opts.recordWavPath {
            let url = URL(fileURLWithPath: wavPath)
            try? FileManager.default.createDirectory(
                at: url.deletingLastPathComponent(),
                withIntermediateDirectories: true
            )
            do {
                self.wavFile = try AVAudioFile(
                    forWriting: url,
                    settings: format.settings,
                    commonFormat: format.commonFormat,
                    interleaved: format.isInterleaved
                )
            } catch {
                emitError(message: "Failed to open WAV output file \(wavPath): \(error.localizedDescription)")
            }
        }

        // Set up Apple Speech recognition if authorized
        if speechAuthorized {
            let (rec, _) = resolveSpeechRecognizer(preferredLocale: opts.locale)
            self.recognizer = rec
            if let rec = rec, rec.isAvailable {
                startRecognitionSegment(with: rec, useOnDevice: opts.preferOnDevice && rec.supportsOnDeviceRecognition)
            }
        }

        inputNode.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] buffer, _ in
            guard let self = self else { return }
            self.processAudioBuffer(buffer)
        }

        audioEngine.prepare()
        do {
            try audioEngine.start()
            emitReady(device: hw.deviceName)
        } catch {
            emitError(message: "Failed to start AVAudioEngine: \(error.localizedDescription)")
            exit(1)
        }
    }

    private func startRecognitionSegment(with rec: SFSpeechRecognizer, useOnDevice: Bool) {
        let req = SFSpeechAudioBufferRecognitionRequest()
        req.shouldReportPartialResults = true
        if #available(macOS 13.0, *) {
            req.addsPunctuation = true
        }
        if useOnDevice && rec.supportsOnDeviceRecognition {
            req.requiresOnDeviceRecognition = true
        }

        stateLock.lock()
        self.recognitionRequest = req
        stateLock.unlock()

        self.recognitionTask = rec.recognitionTask(with: req) { [weak self] result, error in
            guard let self = self else { return }

            if let result = result {
                let text = result.bestTranscription.formattedString.trimmingCharacters(in: .whitespacesAndNewlines)
                self.stateLock.lock()
                let stopping = self.isStopping
                if result.isFinal {
                    if !text.isEmpty {
                        self.accumulatedFinalText += (self.accumulatedFinalText.isEmpty ? "" : " ") + text
                    }
                    self.currentSegmentText = ""
                    let fullText = self.accumulatedFinalText
                    if stopping && !self.emittedFinalOnStop {
                        self.emittedFinalOnStop = true
                        self.stateLock.unlock()
                        emitFinal(text: fullText)
                    } else {
                        self.stateLock.unlock()
                        if !text.isEmpty {
                            emitPartial(text: fullText)
                        }
                        if !stopping, let activeRec = self.recognizer, activeRec.isAvailable {
                            self.startRecognitionSegment(with: activeRec, useOnDevice: useOnDevice)
                        }
                    }
                } else {
                    self.currentSegmentText = text
                    let fullText = self.accumulatedFinalText.isEmpty
                        ? text
                        : (text.isEmpty ? self.accumulatedFinalText : self.accumulatedFinalText + " " + text)
                    let shouldEmit = !fullText.isEmpty && fullText != self.lastEmittedPartial
                    if shouldEmit {
                        self.lastEmittedPartial = fullText
                    }
                    self.stateLock.unlock()
                    if shouldEmit {
                        emitPartial(text: fullText)
                    }
                }
            }

            if let error = error {
                self.stateLock.lock()
                let stopping = self.isStopping
                self.stateLock.unlock()

                if !stopping {
                    // If on-device failed because offline model is missing, seamlessly fallback to server recognition
                    if useOnDevice, let activeRec = self.recognizer, activeRec.isAvailable {
                        self.startRecognitionSegment(with: activeRec, useOnDevice: false)
                        return
                    }
                    let nsErr = error as NSError
                    // Ignore benign cancellation / silence timeout errors while restarting segment
                    if nsErr.code != 216 && nsErr.code != 1110 && nsErr.code != 203 {
                        emitError(message: error.localizedDescription)
                    }
                }
            }
        }
    }

    private func processAudioBuffer(_ buffer: AVAudioPCMBuffer) {
        // Compute RMS audio level (0.0 .. 1.0)
        let frameLength = Int(buffer.frameLength)
        if frameLength > 0, let channelData = buffer.floatChannelData {
            let samples = channelData[0]
            var sumSquares: Float = 0.0
            for i in 0..<frameLength {
                let s = samples[i]
                sumSquares += s * s
            }
            let meanSquare = sumSquares / Float(frameLength)
            let rawRms = sqrt(meanSquare)
            // Normalize speech RMS nicely into 0.0..1.0
            let normalized = min(1.0, max(0.0, Double(rawRms) * 4.5))

            let now = ProcessInfo.processInfo.systemUptime
            stateLock.lock()
            let shouldSendLevel = (now - lastLevelEmitTime) >= 0.075
            if shouldSendLevel {
                lastLevelEmitTime = now
            }
            let req = self.recognitionRequest
            let stopping = self.isStopping
            stateLock.unlock()

            if shouldSendLevel && !stopping {
                emitLevel(rms: normalized)
            }
            if !stopping {
                req?.append(buffer)
                if let wav = self.wavFile {
                    try? wav.write(from: buffer)
                }
            }
        }
    }

    func stopAndExit() {
        stateLock.lock()
        if isStopping {
            stateLock.unlock()
            return
        }
        isStopping = true
        let req = self.recognitionRequest
        stateLock.unlock()

        if audioEngine.isRunning {
            audioEngine.inputNode.removeTap(onBus: 0)
            audioEngine.stop()
        }
        self.wavFile = nil
        req?.endAudio()

        // Allow up to 300ms for Speech framework to flush final segment
        let deadline = Date().addingTimeInterval(0.30)
        while Date() < deadline {
            stateLock.lock()
            let done = emittedFinalOnStop || recognitionTask == nil
            stateLock.unlock()
            if done { break }
            RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.03))
        }

        stateLock.lock()
        let alreadyEmitted = emittedFinalOnStop
        emittedFinalOnStop = true
        stateLock.unlock()

        recognitionTask?.cancel()

        if !alreadyEmitted {
            let finalTranscript = combinedTranscript().trimmingCharacters(in: .whitespacesAndNewlines)
            emitFinal(text: finalTranscript)
        }

        fflush(stdout)
        exit(0)
    }
}

let options = parseArgs()

if options.showHelp {
    print("""
    Usage: baton-voice [--check] [--locale <locale>] [--record-wav <path>] [--on-device]
      --check             Check microphone & speech availability without blocking
      --locale <id>       Preferred speech locale (default: zh-CN, fallback: current/en-US)
      --record-wav <path> Record captured microphone audio to WAV file
      --on-device         Prefer on-device recognition with automatic fallback
    """)
    exit(0)
}

if options.checkOnly {
    runCheck(opts: options)
}

let controller = VoiceSessionController(opts: options)

// Clean shutdown on SIGINT / SIGTERM
signal(SIGINT, SIG_IGN)
signal(SIGTERM, SIG_IGN)

let sigIntSource = DispatchSource.makeSignalSource(signal: SIGINT, queue: .main)
sigIntSource.setEventHandler {
    controller.stopAndExit()
}
sigIntSource.resume()

let sigTermSource = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
sigTermSource.setEventHandler {
    controller.stopAndExit()
}
sigTermSource.resume()

// Also watch stdin for "stop\n" or EOF when spawned with piped stdin
DispatchQueue.global(qos: .utility).async {
    while let line = readLine(strippingNewline: true) {
        let cmd = line.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if cmd == "stop" || cmd == "quit" || cmd == "exit" {
            DispatchQueue.main.async {
                controller.stopAndExit()
            }
            return
        }
    }
}

DispatchQueue.main.async {
    controller.start()
}

dispatchMain()
