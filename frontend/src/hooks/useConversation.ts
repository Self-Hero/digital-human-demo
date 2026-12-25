import { useCallback, useEffect, useRef, useState } from "react";

import { createSession, deleteSession, realtimeWebSocketUrl } from "../api/client";
import { reportAudioDiagnostic } from "../audioDiagnostics";
import type { ServerEvent, SessionState, TranscriptItem, TurnMetrics } from "../types/conversation";

function makeId(prefix: string): string { return `${prefix}-${crypto.randomUUID()}`; }

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 1) binary += String.fromCharCode(bytes[index]);
  return btoa(binary);
}

function downsampleToPcm16(input: Float32Array, inputRate: number): Uint8Array {
  const ratio = inputRate / 16_000;
  const outputLength = Math.max(1, Math.floor(input.length / ratio));
  const buffer = new ArrayBuffer(outputLength * 2);
  const view = new DataView(buffer);
  for (let outputIndex = 0; outputIndex < outputLength; outputIndex += 1) {
    const start = Math.floor(outputIndex * ratio);
    const end = Math.min(input.length, Math.floor((outputIndex + 1) * ratio));
    let sum = 0;
    for (let inputIndex = start; inputIndex < end; inputIndex += 1) sum += input[inputIndex];
    const sample = Math.max(-1, Math.min(1, sum / Math.max(1, end - start)));
    view.setInt16(outputIndex * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
  }
  return new Uint8Array(buffer);
}

function hasSpeechSignal(input: Float32Array): boolean {
  let sumSquares = 0;
  for (let index = 0; index < input.length; index += 1) sumSquares += input[index] * input[index];
  return Math.sqrt(sumSquares / Math.max(1, input.length)) >= 0.003;
}

export function useConversation(avatarSessionId: string | null, avatarMediaConnected: boolean, clientId: string) {
  const socketRef = useRef<WebSocket | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const microphoneSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const silentGainRef = useRef<GainNode | null>(null);
  const avatarSessionIdRef = useRef(avatarSessionId);
  const microphoneGeneration = useRef(0);
  const microphonePending = useRef(false);
  const connectRealtimeRef = useRef<(() => Promise<boolean>) | null>(null);
  const voiceActiveRef = useRef(false);
  const silentChunksRef = useRef(0);
  const [inputDeviceId, setInputDeviceId] = useState(() => {
    try { return localStorage.getItem("audio-input-device") || ""; } catch { return ""; }
  });

  const [state, setState] = useState<SessionState>("connecting");
  const [transcript, setTranscript] = useState<TranscriptItem[]>([]);
  const [metrics, setMetrics] = useState<TurnMetrics | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [microphoneActive, setMicrophoneActive] = useState(false);
  const [needsAudioActivation, setNeedsAudioActivation] = useState(false);
  const lastUserVoiceAt = useRef(0);
  const userSpeaking = useRef(false);
  const [active, setActive] = useState(false);
  const [ready, setReady] = useState(false);
  const activeRef = useRef(false);
  const readyRef = useRef(false);
  const playbackRef = useRef(false);

  const releaseMicrophone = useCallback(() => {
    microphoneGeneration.current += 1;
    microphonePending.current = false;
    processorRef.current?.disconnect();
    microphoneSourceRef.current?.disconnect();
    silentGainRef.current?.disconnect();
    processorRef.current = null;
    microphoneSourceRef.current = null;
    silentGainRef.current = null;
    mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
    mediaStreamRef.current = null;
    voiceActiveRef.current = false;
    silentChunksRef.current = 0;
    setMicrophoneActive(false);
  }, []);

  useEffect(() => {
    avatarSessionIdRef.current = avatarSessionId;
    const socket = socketRef.current;
    if (avatarSessionId && socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: "avatar.session.attach", sessionId: avatarSessionId }));
    }
  }, [avatarSessionId]);

  useEffect(() => {
    if (!avatarMediaConnected) {
      activeRef.current = false; readyRef.current = false;
      setActive(false); setReady(false); setState("idle");
      return;
    }
    setTranscript([]); lastUserVoiceAt.current = Date.now(); userSpeaking.current = false;
    setMetrics(null);

    let disposed = false;
    let connectPromise: Promise<boolean> | null = null;
    let resolveReady: ((ready: boolean) => void) | null = null;
    let readyTimer: number | null = null;
    const finishReady = (value: boolean) => {
      if (readyTimer !== null) window.clearTimeout(readyTimer);
      readyTimer = null;
      const resolve = resolveReady; resolveReady = null; resolve?.(value);
    };
    const discardRealtime = () => {
      const socket = socketRef.current;
      const sessionId = sessionIdRef.current;
      socketRef.current = null;
      sessionIdRef.current = null;
      socket?.close();
      if (sessionId) void deleteSession(sessionId).catch(() => undefined);
      finishReady(false);
    };

    async function connectRealtime(): Promise<boolean> {
      if (disposed || !avatarMediaConnected) return false;
      if (readyRef.current && socketRef.current?.readyState === WebSocket.OPEN) return true;
      discardRealtime();
      let sessionId: string;
      try { sessionId = await createSession(clientId); }
      catch (cause) {
        setError(cause instanceof Error ? cause.message : "Unable to create realtime session");
        setState("error"); return false;
      }
      if (disposed) { void deleteSession(sessionId).catch(() => undefined); return false; }
      sessionIdRef.current = sessionId;
      try {
        const socket = new WebSocket(realtimeWebSocketUrl(sessionId, true));
        socketRef.current = socket;
        const readyPromise = new Promise<boolean>((resolve) => {
          resolveReady = resolve;
          readyTimer = window.setTimeout(() => {
            if (disposed || socketRef.current !== socket) return;
            setError("数字人连接超时，请重试");
            setState("error");
            discardRealtime();
          }, 20_000);
        });
        socket.onmessage = (message) => {
          if (disposed || socketRef.current !== socket) return;
          let event: ServerEvent;
          try { event = JSON.parse(message.data) as ServerEvent; } catch { return; }
          if (event.type === "realtime.ready") {
            const activeAvatarSession = avatarSessionIdRef.current;
            if (activeAvatarSession) socket.send(JSON.stringify({ type: "avatar.session.attach", sessionId: activeAvatarSession }));
            else { readyRef.current = true; setReady(true); finishReady(true); }
            setError(null); setState("idle"); return;
          }
          if (event.type === "avatar.session.ready" && event.sessionId === avatarSessionIdRef.current) {
            readyRef.current = true; setReady(true); finishReady(true); return;
          }
          if (event.type === "conversation.sleep") {
            activeRef.current = false; readyRef.current = false;
            setActive(false); setReady(false); releaseMicrophone(); setTranscript([]); setState("idle"); return;
          }
          if (event.type === "session.state" && event.state) { setState(event.state); return; }
          if (event.type === "input.speech.started" || event.type === "input.speech.stopped") {
            userSpeaking.current = event.type === "input.speech.started"; lastUserVoiceAt.current = Date.now(); return;
          }
          const isUserText = event.type === "transcript.user.partial" || event.type === "transcript.user";
          const isReplyChunk = event.type === "assistant.delta";
          if (isUserText || isReplyChunk || event.type === "assistant.done") {
            const text = isReplyChunk ? event.delta : event.text;
            if (!text || (!isUserText && !event.turnId)) return;
            if (event.type === "transcript.user") lastUserVoiceAt.current = Date.now();

            const role = isUserText ? "user" : "assistant";
            const id = event.turnId ? `${role}-${event.turnId}` : makeId(role);
            setTranscript((items) => {
              const index = items.findIndex((item) => item.id === id);
              if (index === -1) return [...items, { id, role, text }];
              const existing = items[index];
              const updated = isReplyChunk ? existing.text + text : text;
              if (updated === existing.text) return items;
              const next = items.slice();
              next[index] = { ...existing, text: updated };
              return next;
            });
            return;
          }
          if (event.type === "turn.completed" && event.metrics) { setMetrics(event.metrics); return; }
          if (event.type === "error") {
            releaseMicrophone();
            if (event.message?.includes("45000003")) { setError(null); setState("idle"); }
            else { setError(event.message ?? "Realtime speech error"); setState("error"); }
            if (!readyRef.current) discardRealtime();
          }
        };
        socket.onerror = () => {
          if (disposed || socketRef.current !== socket) return;
          reportAudioDiagnostic("conversation", "websocket-error");
          setError("Realtime speech WebSocket connection failed"); setState("error");
          if (!readyRef.current) discardRealtime();
        };
        socket.onclose = (event) => {
          if (socketRef.current !== socket) return;
          reportAudioDiagnostic("conversation", "websocket-close", {
            code: event.code,
            clean: event.wasClean,
          });
          socketRef.current = null; activeRef.current = false; readyRef.current = false;
          setActive(false); setReady(false); releaseMicrophone();
          if (sessionIdRef.current === sessionId) sessionIdRef.current = null;
          void deleteSession(sessionId).catch(() => undefined);
          setState("idle"); finishReady(false);
        };
        return readyPromise;
      } catch (cause) {
        sessionIdRef.current = null; void deleteSession(sessionId).catch(() => undefined);
        setError(cause instanceof Error ? cause.message : "Unable to open realtime WebSocket");
        setState("error"); return false;
      }
    }

    connectRealtimeRef.current = () => {
      if (readyRef.current && socketRef.current?.readyState === WebSocket.OPEN) return Promise.resolve(true);
      if (!connectPromise) connectPromise = connectRealtime().finally(() => { connectPromise = null; });
      return connectPromise;
    };
    return () => {
      disposed = true; activeRef.current = false; readyRef.current = false;
      setActive(false); setReady(false); connectRealtimeRef.current = null; finishReady(false);
      releaseMicrophone(); socketRef.current?.close(); socketRef.current = null;
      void audioContextRef.current?.close(); audioContextRef.current = null;
      const sessionId = sessionIdRef.current; sessionIdRef.current = null;
      if (sessionId) void deleteSession(sessionId, true).catch(() => undefined);
    };
  }, [avatarMediaConnected, clientId, releaseMicrophone]);

  const selectInputDevice = useCallback((id: string) => {
    if (id === inputDeviceId) return;
    releaseMicrophone(); setInputDeviceId(id);
    try { if (id) localStorage.setItem("audio-input-device", id); else localStorage.removeItem("audio-input-device"); }
    catch { /* Storage may be disabled. */ }
  }, [inputDeviceId, releaseMicrophone]);

  const startMicrophone = useCallback(async (): Promise<boolean> => {
    if (!activeRef.current || !readyRef.current) return false;
    if (mediaStreamRef.current) return true;
    if (microphonePending.current) return false;
    const socket = socketRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) { setError("Realtime speech connection is not ready"); return false; }
    const generation = ++microphoneGeneration.current; microphonePending.current = true;
    try {
      let context = audioContextRef.current;
      if (!context || context.state === "closed") { context = new AudioContext({ latencyHint: "interactive" }); audioContextRef.current = context; }
      await context.resume();
      if (generation !== microphoneGeneration.current) return false;
      if (context.state !== "running") { setNeedsAudioActivation(true); return false; }
      setNeedsAudioActivation(false);
      const stream = await navigator.mediaDevices.getUserMedia({ audio: {
        ...(inputDeviceId ? { deviceId: { exact: inputDeviceId } } : {}), channelCount: 1,
        echoCancellation: true, noiseSuppression: true, autoGainControl: true,
      } });
      reportAudioDiagnostic("conversation", "microphone-opened", {
        tracks: stream.getAudioTracks().length,
      });
      if (generation !== microphoneGeneration.current || socketRef.current !== socket || socket.readyState !== WebSocket.OPEN) {
        stream.getTracks().forEach((track) => track.stop()); return false;
      }
      mediaStreamRef.current = stream;
      stream.getAudioTracks().forEach((track) => {
        track.onended = () => {
          if (mediaStreamRef.current !== stream) return;
          reportAudioDiagnostic("conversation", "microphone-ended");
          if (inputDeviceId) {
            releaseMicrophone();
            selectInputDevice("");
            return;
          }
          releaseMicrophone();
          setError("Microphone disconnected");
          setState("idle");
        };
      });
      const source = context.createMediaStreamSource(stream);
      const processor = context.createScriptProcessor(4096, 1, 1);
      const silentGain = context.createGain(); silentGain.gain.value = 0;
      context.onstatechange = () => reportAudioDiagnostic(
        "conversation",
        "audio-context-state",
        { state: context?.state },
      );
      processor.onaudioprocess = (audioEvent) => {
        const activeSocket = socketRef.current;
        if (!activeRef.current || !activeSocket || activeSocket.readyState !== WebSocket.OPEN) return;
        const input = audioEvent.inputBuffer.getChannelData(0);
        if (!hasSpeechSignal(input)) {
          if (!voiceActiveRef.current) return;
          silentChunksRef.current += 1;
          if (silentChunksRef.current > 4) return;
        } else { voiceActiveRef.current = true; silentChunksRef.current = 0; }
        if (activeSocket.bufferedAmount > 256_000) {
          reportAudioDiagnostic("conversation", "send-backpressure", {
            bufferedBytes: activeSocket.bufferedAmount,
          });
          releaseMicrophone(); setError("Audio is queued faster than the network can send it"); setState("idle"); return;
        }
        const pcm = downsampleToPcm16(input, context.sampleRate);
        activeSocket.send(JSON.stringify({ type: "input_audio.append", audio: bytesToBase64(pcm) }));
      };
      source.connect(processor); processor.connect(silentGain); silentGain.connect(context.destination);
      microphoneSourceRef.current = source; processorRef.current = processor; silentGainRef.current = silentGain;
      setError(null); setMicrophoneActive(true); setState((current) => ["speaking", "thinking"].includes(current) ? current : "listening"); return true;
    } catch (cause) {
      if (generation !== microphoneGeneration.current) return false;
      releaseMicrophone(); const name = cause instanceof Error ? cause.name : "";
      reportAudioDiagnostic("conversation", "microphone-start-error", { name });
      if (name === "NotAllowedError") { setNeedsAudioActivation(true); setError("Microphone permission is required"); }
      else if (name === "NotFoundError" || name === "OverconstrainedError") { setError("The selected microphone was not found"); selectInputDevice(""); }
      else setError("Microphone could not be started");
      setState("error"); return false;
    } finally { if (generation === microphoneGeneration.current) microphonePending.current = false; }
  }, [inputDeviceId, releaseMicrophone, selectInputDevice]);

  const stopMicrophone = useCallback(() => { releaseMicrophone(); setState("idle"); }, [releaseMicrophone]);
  const toggleMicrophone = useCallback(async (): Promise<boolean> => { if (mediaStreamRef.current) { stopMicrophone(); return false; } return startMicrophone(); }, [startMicrophone, stopMicrophone]);
  const interrupt = useCallback(() => { const socket = socketRef.current; if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "turn.interrupt" })); }, []);

  const wakeConversation = useCallback(async (text: string): Promise<boolean> => {
    if (activeRef.current) return true;
    if (!avatarMediaConnected) return false;
    const ensureRealtime = connectRealtimeRef.current;
    if (!ensureRealtime || !(await ensureRealtime())) return false;
    if (activeRef.current) return true;
    const socket = socketRef.current;
    if (!readyRef.current || socket?.readyState !== WebSocket.OPEN) return false;
    setTranscript([]); lastUserVoiceAt.current = Date.now(); userSpeaking.current = false;
    activeRef.current = true; setActive(true);
    socket.send(JSON.stringify({ type: "conversation.start", text }));
    socket.send(JSON.stringify({ type: "playback.state", playing: playbackRef.current }));
    return true;
  }, [avatarMediaConnected]);

  const endConversation = useCallback(() => {
    activeRef.current = false; readyRef.current = false; setActive(false); setReady(false); setTranscript([]); releaseMicrophone();
    const socket = socketRef.current;
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "realtime.stop" }));
  }, [releaseMicrophone]);
  const reportPlayback = useCallback((playing: boolean) => {
    playbackRef.current = playing;
    const socket = socketRef.current;
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "playback.state", playing }));
  }, []);

  return { active, ready, wakeConversation, endConversation, reportPlayback, lastUserVoiceAt, userSpeaking, state, transcript, metrics, error, microphoneActive, needsAudioActivation, inputDeviceId, selectInputDevice, startMicrophone, stopMicrophone, toggleMicrophone, interrupt };
}
