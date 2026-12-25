import { useCallback, useEffect, useRef, useState } from 'react';
import { appUrl } from '../appPath';
import { reportAudioDiagnostic } from '../audioDiagnostics';

// Same 16 kHz PCM wire format as conversation audio; no cloud ASR in standby.
function pcm16(input: Float32Array, rate: number) {
  const ratio = rate / 16000;
  const result = new ArrayBuffer(Math.floor(input.length / ratio) * 2);
  const view = new DataView(result);
  for (let i = 0; i < result.byteLength / 2; i++) {
    const start = Math.floor(i * ratio), end = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = start; j < end; j++) sum += input[j];
    const value = Math.max(-1, Math.min(1, sum / Math.max(1, end - start)));
    view.setInt16(i * 2, value * (value < 0 ? 32768 : 32767), true);
  }
  return result;
}

export function useLocalWake(phrase: string, enabled: boolean, clientId: string, inputDeviceId: string,
  onWake: (text: string) => Promise<boolean>, selectInputDevice: (id: string) => void) {
  const [needsAction, setNeedsAction] = useState(false);
  const [message, setMessage] = useState('');
  const [listening, setListening] = useState(false);
  const [retry, setRetry] = useState(0);
  const callback = useRef(onWake); callback.current = onWake;
  const supported = !!navigator.mediaDevices?.getUserMedia;
  const enable = useCallback(async () => { setNeedsAction(false); setRetry(v => v + 1); }, []);
  useEffect(() => {
    let disposed = false;
    let permission: PermissionStatus | undefined;
    const changed = () => {
      if (!disposed && permission?.state === 'granted') {
        setNeedsAction(false); setMessage('');
      }
    };
    void navigator.permissions?.query({ name: 'microphone' as PermissionName }).then(result => {
      if (disposed) return;
      permission = result; changed(); permission.addEventListener('change', changed);
    }).catch(() => {});
    return () => { disposed = true; permission?.removeEventListener('change', changed); };
  }, []);
  useEffect(() => {
    if (!enabled || !supported || needsAction) return;
    let disposed = false, waking = false, failures = 0;
    let timer: number | undefined;
    let cleanup: (() => void) | undefined;
    const start = async () => {
      if (disposed || waking) return;
      let closed = false, ready = false;
      let stream: MediaStream | undefined, context: AudioContext | undefined;
      let source: MediaStreamAudioSourceNode | undefined, processor: ScriptProcessorNode | undefined;
      let socket: WebSocket | undefined;
      const release = () => {
        if (closed) return;
        closed = true; window.clearTimeout(watchdog);
        setListening(false);
        if (processor) { processor.onaudioprocess = null; processor.disconnect(); }
        source?.disconnect(); stream?.getTracks().forEach(t => t.stop());
        if (context) void context.close().catch(() => {});
        if (socket) { socket.onclose = null; socket.onmessage = null; socket.onerror = null; socket.close(); }
      };
      const again = (reason: string) => {
        if (closed) return;
        reportAudioDiagnostic('wake-local', 'reconnect', { reason });
        release();
        if (disposed || waking) return;
        setMessage('正在恢复语音监听…');
        timer = window.setTimeout(() => void start(), Math.min(10000, 1000 * 2 ** Math.min(failures++, 4)));
      };
      const watchdog = window.setTimeout(() => again('watchdog'), 30000);
      cleanup = release;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: {
          echoCancellation: true, noiseSuppression: true, autoGainControl: true,
          ...(inputDeviceId ? { deviceId: { exact: inputDeviceId } } : {}),
        } });
        reportAudioDiagnostic('wake-local', 'microphone-opened', {
          tracks: stream.getAudioTracks().length,
        });
        if (disposed || closed) { stream.getTracks().forEach(t => t.stop()); return; }
        for (const track of stream.getAudioTracks()) {
          track.onended = () => {
            if (disposed || closed) return;
            reportAudioDiagnostic('wake-local', 'microphone-ended');
            if (inputDeviceId) {
              release();
              selectInputDevice('');
            } else {
              again('microphone-ended');
            }
          };
        }
        context = new AudioContext();
        context.onstatechange = () => reportAudioDiagnostic(
          'wake-local',
          'audio-context-state',
          { state: context?.state },
        );
        await context.resume();
        if (disposed || closed) { void context.close(); return; }
        const url = appUrl('/api/v1/wake/audio'); url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
        url.searchParams.set('clientId', clientId);
        socket = new WebSocket(url);
        source = context.createMediaStreamSource(stream);
        processor = context.createScriptProcessor(4096, 1, 1);
        source.connect(processor); processor.connect(context.destination);
        processor.onaudioprocess = event => {
          if (!ready || closed || socket?.readyState !== WebSocket.OPEN || !context) return;
          if (socket.bufferedAmount > 64000) { again('send-backpressure'); return; }
          socket.send(pcm16(event.inputBuffer.getChannelData(0), context.sampleRate));
        };
        socket.onopen = () => reportAudioDiagnostic('wake-local', 'websocket-open');
        socket.onclose = event => {
          reportAudioDiagnostic('wake-local', 'websocket-close', {
            code: event.code,
            clean: event.wasClean,
          });
          again('websocket-close');
        };
        socket.onerror = () => {
          reportAudioDiagnostic('wake-local', 'websocket-error');
          again('websocket-error');
        };
        socket.onmessage = event => {
          if (disposed || closed) return;
          let data; try { data = JSON.parse(event.data); } catch { return; }
          if (data.type === 'wake.ready') {
            ready = true; failures = 0; window.clearTimeout(watchdog); setListening(true); setMessage('');
            reportAudioDiagnostic('wake-local', 'ready');
          } else if (data.type === 'wake.detected' && typeof data.text === 'string' && !waking) {
            waking = true; release();
            void callback.current(data.text).catch(() => false).then(activated => {
              if (!disposed && !activated) { waking = false; timer = window.setTimeout(() => void start(), 1000); }
            });
          }
        };
      } catch (error) {
        if (disposed || closed) return;
        reportAudioDiagnostic('wake-local', 'microphone-start-error', {
          name: error instanceof Error ? error.name : '',
        });
        if (inputDeviceId && error instanceof DOMException && ['NotFoundError', 'OverconstrainedError'].includes(error.name)) {
          release();
          selectInputDevice('');
        } else if (error instanceof DOMException && ['NotAllowedError', 'SecurityError'].includes(error.name)) {
          release(); setNeedsAction(true); setMessage('请在浏览器设置中允许麦克风权限');
        } else { again('microphone-start-error'); }
      }
    };
    void start();
    return () => { disposed = true; window.clearTimeout(timer); cleanup?.(); };
  }, [enabled, supported, needsAction, clientId, inputDeviceId, retry, selectInputDevice]);
  return { phrase, supported, needsAction, message, listening, enable };
}
