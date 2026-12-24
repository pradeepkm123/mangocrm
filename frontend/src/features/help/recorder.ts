/**
 * Records what the microphone hears, for a voice print (help/voiceprint.ts). The recording stays in
 * this browser: only the print (40 numbers) is sent, never the sound.
 */

export const canRecord = () => typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined'

export type Pcm = { samples: Float32Array; rate: number }

/**
 * The microphone's settings for everything voice mode opens (the recording and the waveform): the
 * same at enrolment and in voice mode, so the prints compare like with like. The waveform's stream of
 * the same microphone uses them too: opened with noise suppression on, it made the voice lock refuse
 * the owner's own voice in tests (mango-voice-lock.spec.ts).
 */
export const MIC: MediaTrackConstraints = { echoCancellation: true, noiseSuppression: false, autoGainControl: true, channelCount: 1 }

/** Starts recording. `stop()` ends it and gives the sound (mono), or null when nothing was recorded. */
export async function startRecording(): Promise<{ stop: () => Promise<Pcm | null>; cancel: () => void }> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: MIC })
  const rec = new MediaRecorder(stream)
  const parts: Blob[] = []
  rec.ondataavailable = (e) => e.data.size && parts.push(e.data)
  rec.start()
  const release = () => stream.getTracks().forEach((t) => t.stop())
  return {
    cancel: () => {
      if (rec.state !== 'inactive') rec.stop()
      release()
    },
    stop: () =>
      new Promise((resolve) => {
        rec.onstop = async () => {
          release()
          try {
            const blob = new Blob(parts, { type: rec.mimeType })
            if (!blob.size) return resolve(null)
            const ctx = new AudioContext()
            const buf = await ctx.decodeAudioData(await blob.arrayBuffer())
            void ctx.close()
            resolve({ samples: buf.getChannelData(0).slice(), rate: buf.sampleRate })
          } catch {
            resolve(null)
          }
        }
        if (rec.state === 'inactive') rec.onstop?.(new Event('stop'))
        else rec.stop()
      }),
  }
}
