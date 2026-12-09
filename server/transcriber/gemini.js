import { GoogleGenAI, Modality } from '@google/genai';

/**
 * Speech-to-text engine backed by the Gemini Live API (dedicated live
 * transcription model). The browser never sees the API key: audio goes
 * browser -> our server (WebSocket) -> Gemini Live (WebSocket).
 *
 * Returns an `open(options)` function. Each call opens one streaming session:
 *   options.languageCodes  []           -> automatic detection incl. Hindi/English code-switching
 *                          ['hi-IN']    -> bias towards Hindi
 *   options.onInterim(text)  partial hypothesis for the utterance in progress (replaces previous interim)
 *   options.onFinal(text)    finalized text for a completed speech turn (appended to transcript)
 *   options.onError(message), options.onClose(reason)
 */
export function createGeminiTranscriber({ apiKey, model }) {
  const ai = new GoogleGenAI({ apiKey });

  return async function open({ languageCodes = [], onInterim, onFinal, onError, onClose }) {
    const session = await ai.live.connect({
      model,
      config: {
        responseModalities: [Modality.TEXT],
        inputAudioTranscription: { languageCodes },
      },
      callbacks: {
        onmessage: (message) => {
          const content = message.serverContent;
          if (!content) return;
          if (content.interimInputTranscription?.text) onInterim(content.interimInputTranscription.text);
          if (content.inputTranscription?.text) onFinal(content.inputTranscription.text);
        },
        onerror: (event) => onError(event?.message || 'Speech service error'),
        onclose: (event) => onClose(event?.reason || ''),
      },
    });

    return {
      /** pcm: Buffer of 16-bit little-endian mono PCM at 16 kHz */
      sendAudio(pcm) {
        session.sendRealtimeInput({ audio: { data: pcm.toString('base64'), mimeType: 'audio/pcm;rate=16000' } });
      },
      /** Tells Gemini the user stopped talking so it flushes the last utterance. */
      end() {
        try { session.sendRealtimeInput({ audioStreamEnd: true }); } catch { /* session already gone */ }
      },
      close() {
        try { session.close(); } catch { /* already closed */ }
      },
    };
  };
}
