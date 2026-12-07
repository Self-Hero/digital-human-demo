import { useCallback, useEffect, useRef, useState } from 'react';

type Recognition = {
  lang: string; continuous: boolean; interimResults: boolean;
  start(): void; abort(): void;
  onresult: ((event: any) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
};
const constructor = () => (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;
export const normalizeWakeText = (value: string) => value.replace(/[\s\p{P}\p{S}]/gu, '');

export function useWakeWord(phrase: string, enabled: boolean, onWake: () => Promise<void>) {
  const [authorized, setAuthorized] = useState(false);
  const [needsAction, setNeedsAction] = useState(false);
  const [message, setMessage] = useState('');
  const [listening, setListening] = useState(false);
  const [visible, setVisible] = useState(!document.hidden);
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
    if (!supported || !enabled || !authorized || needsAction || !visible) return;
    let disposed = false, waking = false, failures = 0;
    let timer: number | undefined;
    let recognition: Recognition | undefined;
    const start = () => {
      if (disposed || waking) return;
      const instance: Recognition = new (constructor())(); recognition = instance;
      instance.lang = 'zh-CN'; instance.continuous = true; instance.interimResults = false;
      instance.onresult = event => {
        for (let i = event.resultIndex; i < event.results.length; i++) {
          if (!event.results[i].isFinal) continue;
          failures = 0;
          if (!normalizeWakeText(event.results[i][0].transcript).includes(normalizeWakeText(phrase))) continue;
          if (waking || disposed) return;
          waking = true; setListening(false); instance.abort();
          // Allow the recognition microphone to release before the conversation starts.
          timer = window.setTimeout(() => {
            if (disposed) return;
            void callback.current().finally(() => {
              if (!disposed) { waking = false; timer = window.setTimeout(start, 1500); }
            });
          }, 250);
          return;
        }
      };
      instance.onerror = event => {
        if (disposed || waking || event.error === 'aborted' || event.error === 'no-speech') return;
        failures++;
        if (['not-allowed', 'service-not-allowed', 'audio-capture'].includes(event.error)) {
          setNeedsAction(true); setMessage('语音监听未获允许，请检查麦克风权限并启用语音');
        } else if (failures >= 3) {
          setMessage('浏览器语音识别暂不可用，正在等待恢复');
        }
      };
      instance.onend = () => {
        if (disposed || waking) return;
        setListening(false);
        timer = window.setTimeout(start, failures ? Math.min(30000, 2000 * 2 ** failures) : 500);
      };
      try { instance.start(); setListening(true); if (!failures) setMessage(''); }
      catch { setNeedsAction(true); setMessage('请点击启用语音，允许浏览器开始监听'); }
    };
    start();
    return () => {
      disposed = true; window.clearTimeout(timer);
      if (recognition) { recognition.onend = null; recognition.onresult = null; recognition.onerror = null; recognition.abort(); }
      setListening(false);
    };
  }, [phrase, enabled, authorized, needsAction, visible, supported]);
  return { phrase, supported, needsAction, message, listening, enable };
}
