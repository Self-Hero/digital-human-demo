import { useCallback, useEffect, useRef, useState } from "react";

import {
  createSession,
  deleteSession,
  realtimeWebSocketUrl,
} from "../api/client";
import type {
  ServerEvent,
  SessionState,
  TranscriptItem,
  TurnMetrics,
} from "../types/conversation";

function makeId(prefix: string): string {
  return `${prefix}-${crypto.randomUUID()}`;
}

function isHiddenDoubaoConnectionError(message: string): boolean {
  if (message.includes("Vidu") || message.includes("数字人")) return false;
  return (
    message.startsWith("豆包实时连接失败：") ||
    (message.startsWith("后端尚未配置：") && message.includes("DOUBAO_"))
  );
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 1) {
    binary += String.fromCharCode(bytes[index]);
  }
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
    for (let inputIndex = start; inputIndex < end; inputIndex += 1) {
      sum += input[inputIndex];
    }
    const sample = Math.max(-1, Math.min(1, sum / Math.max(1, end - start)));
    view.setInt16(
      outputIndex * 2,
      sample < 0 ? sample * 0x8000 : sample * 0x7fff,
      true,
    );
  }
  return new Uint8Array(buffer);
}

export function useConversation(
  avatarSessionId: string | null,
  avatarMediaConnected: boolean,
  clientId: string,
) {
  const socketRef = useRef<WebSocket | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const assistantItemByTurn = useRef(new Map<string, string>());
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const microphoneSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const silentGainRef = useRef<GainNode | null>(null);
  const avatarSessionIdRef = useRef(avatarSessionId);
  const microphoneGeneration = useRef(0);
  const microphonePending = useRef(false);
  const localInterruptSent = useRef(false);
  const [inputDeviceId, setInputDeviceId] = useState(() => {
    try { return localStorage.getItem('audio-input-device') || ''; } catch { return ''; }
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
    localInterruptSent.current = false;
    processorRef.current?.disconnect();
    microphoneSourceRef.current?.disconnect();
    silentGainRef.current?.disconnect();
    processorRef.current = null;
    microphoneSourceRef.current = null;
    silentGainRef.current = null;
    mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
    mediaStreamRef.current = null;
    setMicrophoneActive(false);
  }, []);

  useEffect(() => {
    if (!avatarMediaConnected) {
      activeRef.current = false; readyRef.current = false;
      setActive(false); setReady(false);
      setState("connecting");
      return;
    }
    setTranscript([]);
    lastUserVoiceAt.current = Date.now();
    userSpeaking.current = false;
    assistantItemByTurn.current.clear();
    setMetrics(null);

    let disposed = false;
    let reconnectTimer: number | null = null;
    let reconnectAttempt = 0;

    function scheduleReconnect() {
      if (disposed || reconnectTimer !== null) return;
      const delay = Math.min(1_000 * 2 ** reconnectAttempt, 10_000);
      reconnectAttempt += 1;
      reconnectTimer = window.setTimeout(() => {
        reconnectTimer = null;
        void connect();
      }, delay);
    }

    async function connect() {
      try {
        let hideSocketConnectionError = false;
        const sessionId = await createSession(clientId);
        if (disposed) {
          await deleteSession(sessionId);
          return;
        }
        sessionIdRef.current = sessionId;
        const socket = new WebSocket(realtimeWebSocketUrl(sessionId, true));
        socketRef.current = socket;

        socket.onmessage = (message) => {
          if (disposed || socketRef.current !== socket) return;
          let event: ServerEvent;
          try { event = JSON.parse(message.data) as ServerEvent; } catch { return; }

          if (event.type === "realtime.ready") {
            reconnectAttempt = 0;
            const activeAvatarSession = avatarSessionIdRef.current;
            if (activeAvatarSession) {
              socket.send(
                JSON.stringify({
                  type: "avatar.session.attach",
                  sessionId: activeAvatarSession,
                }),
              );
            }
            setError(null);
            setState("idle");
            return;
          }
          if (event.type === 'avatar.session.ready' && event.sessionId === avatarSessionIdRef.current) {
            readyRef.current = true; setReady(true);
            return;
          }
          if (event.type === 'conversation.sleep') {
            activeRef.current = false; readyRef.current = false;
            setActive(false); setReady(false);
            releaseMicrophone(); setTranscript([]);
            return;
          }
          if (event.type === "session.state" && event.state) {
            setState(event.state);
            playbackRef.current = event.state === "speaking";
            if (event.state === "speaking") localInterruptSent.current = false;
            if (event.state !== "speaking") localInterruptSent.current = false;
            return;
          }
          if (event.type === 'input.speech.started' || event.type === 'input.speech.stopped') {
            userSpeaking.current = event.type === 'input.speech.started';
            lastUserVoiceAt.current = Date.now();
            return;
          }
          if (event.type === "transcript.user" && event.text) {
            lastUserVoiceAt.current = Date.now();
            setTranscript((items) => [
              ...items,
              { id: makeId("user"), role: "user", text: event.text! },
            ]);
            return;
          }
          if (event.type === "assistant.delta" && event.turnId && event.delta) {
            const existingId = assistantItemByTurn.current.get(event.turnId);
            if (existingId) {
              setTranscript((items) =>
                items.map((item) =>
                  item.id === existingId
                    ? { ...item, text: item.text + event.delta }
                    : item,
                ),
              );
            } else {
              const id = makeId("assistant");
              assistantItemByTurn.current.set(event.turnId, id);
              setTranscript((items) => [
                ...items,
                { id, role: "assistant", text: event.delta! },
              ]);
            }
            return;
          }
          if (event.type === "assistant.done" && event.turnId && event.text) {
            const existingId = assistantItemByTurn.current.get(event.turnId);
            if (existingId) {
              setTranscript((items) =>
                items.map((item) =>
                  item.id === existingId ? { ...item, text: event.text! } : item,
                ),
              );
            } else {
              const id = makeId("assistant");
              assistantItemByTurn.current.set(event.turnId, id);
              setTranscript((items) => [
                ...items,
                { id, role: "assistant", text: event.text! },
              ]);
            }
            return;
          }
          if (event.type === "turn.completed" && event.metrics) {
            setMetrics(event.metrics);
            return;
          }
          if (event.type === "error") {
            releaseMicrophone();
            const message = event.message ?? "实时语音发生未知错误";
            if (isHiddenDoubaoConnectionError(message)) {
              hideSocketConnectionError = true;
              setError(null);
              setState("connecting");
              return;
            }
            setError(message);
            setState("error");
          }
        };

        socket.onerror = () => {
          if (disposed || socketRef.current !== socket) return;
          if (hideSocketConnectionError) {
            setError(null);
            setState("connecting");
            return;
          }
          setError("实时语音 WebSocket 连接失败，请确认后端已经启动。");
          setState("error");
        };
        socket.onclose = () => {
          if (disposed || socketRef.current !== socket) return;
          socketRef.current = null;
          activeRef.current = false; readyRef.current = false;
          setActive(false); setReady(false);
          releaseMicrophone();
          if (sessionIdRef.current === sessionId) {
            sessionIdRef.current = null;
          }
          void deleteSession(sessionId).catch(() => undefined);
          setState("connecting");
          scheduleReconnect();
        };
      } catch (connectionError) {
        if (disposed) return;
        const abandoned = sessionIdRef.current;
        sessionIdRef.current = null;
        if (abandoned) void deleteSession(abandoned).catch(() => undefined);
        setError(
          connectionError instanceof Error
            ? connectionError.message
            : "连接后端失败",
        );
        setState("error");
        scheduleReconnect();
      }
    }

    void connect();
    return () => {
      disposed = true;
      activeRef.current = false; readyRef.current = false;
      setActive(false); setReady(false);
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      releaseMicrophone();
      socketRef.current?.close();
      socketRef.current = null;
      void audioContextRef.current?.close();
      audioContextRef.current = null;
      const sessionId = sessionIdRef.current;
      sessionIdRef.current = null;
      if (sessionId) {
        void deleteSession(sessionId, true).catch(() => undefined);
      }
    };
  }, [
    avatarMediaConnected,
    clientId,
    releaseMicrophone,
  ]);

  useEffect(() => {
    avatarSessionIdRef.current = avatarSessionId;
    const socket = socketRef.current;
    if (avatarSessionId && socket?.readyState === WebSocket.OPEN) {
      socket.send(
        JSON.stringify({
          type: "avatar.session.attach",
          sessionId: avatarSessionId,
        }),
      );
    }
  }, [avatarSessionId]);

  const startMicrophone = useCallback(async (): Promise<boolean> => {
    if (!activeRef.current || !readyRef.current) return false;
    if (mediaStreamRef.current) return true;
    if (microphonePending.current) return false;
    const socket = socketRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      setError("实时语音连接尚未就绪");
      return false;
    }

    const generation = ++microphoneGeneration.current;
    microphonePending.current = true;
    try {
      let context = audioContextRef.current;
      if (!context || context.state === "closed") {
        context = new AudioContext({ latencyHint: "interactive" });
        audioContextRef.current = context;
      }
      let resumeTimer: number | undefined;
      await Promise.race([context.resume(), new Promise<void>(resolve => { resumeTimer = window.setTimeout(resolve, 1000); })]);
      window.clearTimeout(resumeTimer);
      if (generation !== microphoneGeneration.current) return false;
      if (context.state !== 'running') { setNeedsAudioActivation(true); return false; }
      setNeedsAudioActivation(false);
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          ...(inputDeviceId ? { deviceId: { exact: inputDeviceId } } : {}),
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      if (generation !== microphoneGeneration.current || socketRef.current !== socket || socket.readyState !== WebSocket.OPEN) {
        stream.getTracks().forEach(track => track.stop());
        return false;
      }
      mediaStreamRef.current = stream;
      stream.getAudioTracks().forEach(track => {
        track.onended = () => {
          if (mediaStreamRef.current !== stream) return;
          releaseMicrophone();
          setError('收音设备已断开，请选择设备后重新开启麦克风');
          setState('idle');
        };
      });
      const source = context.createMediaStreamSource(stream);
      const processor = context.createScriptProcessor(4096, 1, 1);
      const silentGain = context.createGain();
      silentGain.gain.value = 0;

      processor.onaudioprocess = (audioEvent) => {
        const activeSocket = socketRef.current;
        if (!activeRef.current || !activeSocket || activeSocket.readyState !== WebSocket.OPEN) return;
        const samples = audioEvent.inputBuffer.getChannelData(0);
        if (playbackRef.current && !localInterruptSent.current) {
          let energy = 0;
          for (let index = 0; index < samples.length; index += 1) energy += samples[index] * samples[index];
          const rms = Math.sqrt(energy / Math.max(1, samples.length));
          if (rms >= 0.02) {
            localInterruptSent.current = true;
            activeSocket.send(JSON.stringify({ type: "turn.interrupt" }));
          }
        }
        if (activeSocket.bufferedAmount > 256_000) {
          releaseMicrophone();
          setError('网络发送积压，已暂停收音，请网络恢复后重新开启麦克风');
          setState('idle');
          return;
        }
        const pcm = downsampleToPcm16(
          samples,
          context.sampleRate,
        );
        activeSocket.send(
          JSON.stringify({ type: "input_audio.append", audio: bytesToBase64(pcm) }),
        );
      };

      source.connect(processor);
      processor.connect(silentGain);
      silentGain.connect(context.destination);
      microphoneSourceRef.current = source;
      processorRef.current = processor;
      silentGainRef.current = silentGain;
      setError(null);
      setMicrophoneActive(true);
      setState("listening");
      return true;
    } catch (microphoneError) {
      if (generation !== microphoneGeneration.current) return false;
      releaseMicrophone();
      const name = microphoneError instanceof Error ? microphoneError.name : '';
      if (name === 'NotAllowedError') setNeedsAudioActivation(true);
      setError(name === 'NotAllowedError'
        ? '请允许麦克风权限后重试'
        : ['NotFoundError', 'OverconstrainedError'].includes(name)
          ? '未找到所选麦克风，请在音频设备中重新选择'
          : '麦克风无法使用，请检查设备连接或是否被其他程序占用');
      setState("error");
      return false;
    } finally {
      if (generation === microphoneGeneration.current) microphonePending.current = false;
    }
  }, [releaseMicrophone, inputDeviceId]);

  const selectInputDevice = useCallback((id: string) => {
    releaseMicrophone();
    setInputDeviceId(id);
    try { localStorage.setItem('audio-input-device', id); } catch { /* Storage may be disabled. */ }
  }, [releaseMicrophone]);

  const stopMicrophone = useCallback(() => {
    releaseMicrophone();
    setState("idle");
  }, [releaseMicrophone]);

  const toggleMicrophone = useCallback(async (): Promise<boolean> => {
    if (mediaStreamRef.current) {
      stopMicrophone();
      return false;
    }
    return startMicrophone();
  }, [startMicrophone, stopMicrophone]);

  const interrupt = useCallback(() => {
    const socket = socketRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ type: "turn.interrupt" }));
  }, []);

  const wakeConversation = useCallback(async (text: string) => {
    const socket = socketRef.current;
    if (!readyRef.current || activeRef.current || socket?.readyState !== WebSocket.OPEN) return;
    setTranscript([]); assistantItemByTurn.current.clear();
    lastUserVoiceAt.current = Date.now(); userSpeaking.current = false;
    activeRef.current = true; setActive(true);
    socket.send(JSON.stringify({ type: 'conversation.start', text }));
    socket.send(JSON.stringify({ type: 'playback.state', playing: playbackRef.current }));
  }, []);

  const endConversation = useCallback(() => {
    activeRef.current = false; readyRef.current = false;
    setActive(false); setReady(false); setTranscript([]);
    releaseMicrophone();
    const socket = socketRef.current;
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'conversation.stop' }));
  }, [releaseMicrophone]);

  const reportPlayback = useCallback((playing: boolean) => {
    playbackRef.current = playing;
    const socket = socketRef.current;
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'playback.state', playing }));
  }, []);

  return {
    active, ready, wakeConversation, endConversation, reportPlayback,
    lastUserVoiceAt,
    userSpeaking,
    state,
    transcript,
    metrics,
    error,
    microphoneActive,
    needsAudioActivation,
    inputDeviceId,
    selectInputDevice,
    startMicrophone,
    stopMicrophone,
    toggleMicrophone,
    interrupt,
  };
}
