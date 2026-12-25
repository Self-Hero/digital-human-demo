import { useCallback, useEffect, useRef, useState } from 'react';
import { matchesWakeText } from '../wakeText';
import { appUrl } from '../appPath';
import { reportAudioDiagnostic } from '../audioDiagnostics';
import { useLocalWake } from './useLocalWake';

type Recognition = {
  lang: string; continuous: boolean; interimResults: boolean; maxAlternatives: number;
  start(): void; abort(): void;
  onresult: ((event: any) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onaudiostart: (() => void) | null;
  onend: (() => void) | null;
};
const constructor = () => (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;

export function useWakeWord(phrase: string, enabled: boolean, onWake: (text: string) => Promise<boolean>, clientId: string, inputDeviceId: string, selectInputDevice: (id: string) => void) {
  const [mode, setMode] = useState<'local' | 'browser' | null>(null);
  useEffect(() => {
    let disposed = false;
    let timer: number | undefined;
    const controller = new AbortController();
    const check = async () => {
      try {
        const response = await fetch(appUrl('/api/v1/wake/config'), { signal: controller.signal });
        if (!response.ok) throw new Error('Wake configuration unavailable');
        const data = await response.json();
        if (!disposed) setMode(data.mode === 'local' ? 'local' : 'browser');
      } catch { if (!disposed) timer = window.setTimeout(check, 3000); }
    };
    void check();
    return () => { disposed = true; controller.abort(); window.clearTimeout(timer); };
  }, []);
  const local = useLocalWake(phrase, enabled && mode === 'local', clientId, inputDeviceId, onWake, selectInputDevice);
  const browser = useBrowserWake(phrase, enabled && mode === 'browser', onWake);
  return mode === 'browser' ? browser : local;
}

function useBrowserWake(phrase: string, enabled: boolean, onWake: (text: string) => Promise<boolean>) {
  const [authorized, setAuthorized] = useState(false);
  const [needsAction, setNeedsAction] = useState(false);
  const [message, setMessage] = useState('');
  const [listening, setListening] = useState(false);
  const [visible, setVisible] = useState(!document.hidden);
  const permissionRequested = useRef(false);
  const callback = useRef(onWake); callback.current = onWake;
  const supported = !!constructor();

  useEffect(() => {
    const change = () => setVisible(!document.hidden);
    document.addEventListener('visibilitychange', change);
    return () => document.removeEventListener('visibilitychange', change);
  }, []);

  useEffect(() => {
    let disposed = false;
    let permission: PermissionStatus | undefined;
    if (!supported) { setMessage('此浏览器不支持语音唤醒，请使用支持语音识别的浏览器'); return; }
    const update = () => {
      if (disposed) return;
      const granted = permission?.state === 'granted';
      setAuthorized(granted); setNeedsAction(!granted);
      if (granted) setMessage('');
    };
    void navigator.permissions?.query({ name: 'microphone' as PermissionName }).then(p => {
      permission = p; update(); p.addEventListener('change', update);
    }).catch(() => { if (!disposed) setNeedsAction(true); });
    if (!navigator.permissions) setNeedsAction(true);
    return () => { disposed = true; permission?.removeEventListener('change', update); };
  }, [supported]);

  const enable = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach(track => track.stop());
      setMessage(''); setNeedsAction(false); setAuthorized(true);
    } catch { setNeedsAction(true); setMessage('请在浏览器设置中允许麦克风权限后重试'); }
  }, []);

  useEffect(() => {
    if (!supported || !visible || !enabled || authorized || permissionRequested.current) return;
    permissionRequested.current = true;
    void enable();
  }, [supported, visible, enabled, authorized, enable]);

  useEffect(() => {
    if (!supported || !enabled || !authorized || needsAction || !visible) return;
    let disposed = false, waking = false, failures = 0;
    let timer: number | undefined;
    let startupTimer: number | undefined;
    let recognition: Recognition | undefined;
    let previousFinal: { texts: string[]; at: number } | undefined;
    const retire = (instance: Recognition) => {
      instance.onend = null; instance.onresult = null; instance.onerror = null; instance.onaudiostart = null;
      if (recognition === instance) recognition = undefined;
      try { instance.abort(); } catch { /* The browser may already have ended it. */ }
    };
    const start = () => {
      if (disposed || waking) return;
      window.clearTimeout(timer);
      const instance: Recognition = new (constructor())(); recognition = instance;
      const retry = (failed: boolean) => {
        if (disposed || waking || recognition !== instance) return;
        window.clearTimeout(startupTimer);
        retire(instance);
        setListening(false);
        if (failed) {
          failures++;
          previousFinal = undefined;
          setMessage(failures >= 3
            ? '语音唤醒暂不可用，正在自动重试；请检查网络或重新打开展厅入口'
            : '语音监听正在重连…');
        }
        // Fast recovery for a transient disconnect, bounded backoff for outages.
        timer = window.setTimeout(start, failures ? Math.min(10000, 1000 * 2 ** (Math.min(failures, 5) - 1)) : 500);
      };
      instance.lang = 'zh-CN'; instance.continuous = true; instance.interimResults = true;
      instance.maxAlternatives = 5;
      setListening(false);
      instance.onaudiostart = () => {
        if (disposed || waking || recognition !== instance) return;
        reportAudioDiagnostic('wake-browser', 'audio-start');
        window.clearTimeout(startupTimer);
        setListening(true);
        setMessage(failures ? `正在重新监听，请说“${phrase}”` : '');
      };
      instance.onresult = event => {
        if (disposed || waking || recognition !== instance) return;
        setMessage('');
        for (let i = event.resultIndex; i < event.results.length; i++) {
          failures = 0;
          const result = event.results[i];
          const alternatives = Array.from(result as ArrayLike<{ transcript: string }>).slice(0, 5).map(item => item.transcript);
          const recent = previousFinal && Date.now() - previousFinal.at < 3000 ? previousFinal.texts : [];
          const candidates = [...alternatives, ...recent.flatMap(prefix => alternatives.map(text => prefix + text))];
          const matched = candidates.find(text => matchesWakeText(text, phrase));
          if (!matched) {
            if (result.isFinal) {
              previousFinal = { texts: alternatives.filter(text => text.length <= 80), at: Date.now() };
              setMessage(`听到“${result[0].transcript}”，请说“${phrase}”`);
            }
            continue;
          }
          // Forward the complete utterance once, including any question after the greeting.
          if (!result.isFinal) continue;
          if (waking || disposed) return;
          waking = true; setListening(false); instance.abort();
          // Allow the recognition microphone to release before the conversation starts.
          timer = window.setTimeout(() => {
            if (disposed) return;
            void callback.current(matched).catch(() => false).then(activated => {
              if (!disposed && !activated) { waking = false; timer = window.setTimeout(start, 1500); }
            });
          }, 250);
          return;
        }
      };
      instance.onerror = event => {
        if (disposed || waking || recognition !== instance) return;
        reportAudioDiagnostic('wake-browser', 'recognition-error', { error: event.error });
        window.clearTimeout(startupTimer);
        setListening(false);
        if (event.error === 'aborted' || event.error === 'no-speech') return;
        if (['not-allowed', 'service-not-allowed', 'audio-capture'].includes(event.error)) {
          retire(instance);
          setNeedsAction(true); setMessage('请在浏览器中允许麦克风；若仍无法监听，请重新打开展厅入口');
        } else {
          // Some browser failures never emit onend. Retire and retry here too.
          retry(true);
        }
      };
      instance.onend = () => {
        retry(false);
      };
      try {
        startupTimer = window.setTimeout(() => {
          retry(true);
        }, 10000);
        instance.start();
      }
      catch { window.clearTimeout(startupTimer); retire(instance); setNeedsAction(true); setMessage('浏览器未允许自动监听，请重新打开展厅入口并允许麦克风'); }
    };
    start();
    return () => {
      disposed = true; window.clearTimeout(timer); window.clearTimeout(startupTimer);
      if (recognition) retire(recognition);
      setListening(false);
    };
  }, [phrase, enabled, authorized, needsAction, visible, supported]);
  return { phrase, supported, needsAction, message, listening, enable };
}
