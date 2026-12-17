import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';

type OutputElement = HTMLMediaElement & { setSinkId?: (id: string) => Promise<void> };

export function AudioDevices({ audio, inputId, selectInput, microphoneActive, retryInput }: {
  audio: RefObject<HTMLMediaElement>;
  inputId: string;
  selectInput: (id: string) => void;
  microphoneActive: boolean;
  retryInput?: () => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const click = (event: PointerEvent) => { if (!container.current?.contains(event.target as Node)) setOpen(false); };
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') { setOpen(false); trigger.current?.focus(); } };
    document.addEventListener('pointerdown', click);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', click); document.removeEventListener('keydown', key); };
  }, [open]);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [error, setError] = useState('');
  const [outputError, setOutputError] = useState('');
  const [loading, setLoading] = useState(false);
  const mounted = useRef(true);
  const outputQueue = useRef<Promise<void>>(Promise.resolve());
  const [outputId, setOutputId] = useState(() => {
    try { return localStorage.getItem('audio-output-device') || ''; } catch { return ''; }
  });
  const supportsOutput = typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype;

  useEffect(() => {
    mounted.current = true;
    let disposed = false;
    let request = 0;
    const refresh = async (deviceChanged = false) => {
      const current = ++request;
      try {
        const list = await navigator.mediaDevices.enumerateDevices();
        if (disposed || current !== request) return;
        setDevices(list);
        if (deviceChanged && supportsOutput && outputId &&
            !list.some(device => device.kind === 'audiooutput' && device.deviceId === outputId)) {
          setOutputError('所选扬声器已断开，将使用系统默认输出');
          setOutputId('');
        }
      } catch {
        if (!disposed && current === request) setError('无法读取设备列表，请检查浏览器权限');
      }
    };
    const deviceChanged = () => void refresh(true);
    if (navigator.mediaDevices) {
      void refresh();
      navigator.mediaDevices.addEventListener('devicechange', deviceChanged);
    }
    return () => {
      disposed = true;
      mounted.current = false;
      navigator.mediaDevices?.removeEventListener('devicechange', deviceChanged);
    };
  }, [microphoneActive, open, outputId, supportsOutput]);

  useEffect(() => {
    let cancelled = false;
    const element = audio.current as OutputElement | null;
    if (!element?.setSinkId) return;
    outputQueue.current = outputQueue.current.then(async () => {
      if (cancelled) return;
      try {
        await element.setSinkId!(outputId);
        if (cancelled) return;
        try {
          if (outputId) localStorage.setItem('audio-output-device', outputId);
          else localStorage.removeItem('audio-output-device');
        } catch { /* Storage may be disabled. */ }
      } catch {
        if (cancelled) return;
        setOutputError(outputId ? '所选扬声器不可用，将使用系统默认输出' : '无法设置播放设备，请在系统声音设置中选择音响');
        if (outputId) setOutputId('');
      }
    });
    return () => { cancelled = true; };
  }, [audio, outputId]);

  const authorize = async () => {
    setLoading(true); setError('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach(track => track.stop());
      const list = await navigator.mediaDevices.enumerateDevices();
      if (mounted.current) setDevices(list);
    } catch { if (mounted.current) setError('请允许麦克风权限，并确认设备已连接'); }
    finally { if (mounted.current) setLoading(false); }
  };
  const options = (kind: MediaDeviceKind) => devices.filter(d => d.kind === kind && d.deviceId && !['default', 'communications'].includes(d.deviceId));

  return <div className="audio-devices" ref={container}>
    <button ref={trigger} className="auxiliary-button" aria-expanded={open} aria-controls="audio-device-panel" onClick={() => setOpen(!open)}>音频设备</button>
    {open && <section id="audio-device-panel" className="audio-device-panel" aria-label="音频设备设置">
      <button className="auxiliary-button" onClick={() => { setOpen(false); trigger.current?.focus(); }} aria-label="关闭设备设置">关闭 ×</button>
      <label>收音设备<select value={inputId} onChange={e => { selectInput(e.target.value); setError(''); }}>
        <option value="">系统默认（建议显示器麦克风）</option>
        {inputId && !options('audioinput').some(d => d.deviceId === inputId) && <option value={inputId}>之前选择的设备（未连接或未授权）</option>}
        {options('audioinput').map((d, i) => <option key={d.deviceId} value={d.deviceId}>{d.label || `麦克风 ${i + 1}`}</option>)}
      </select></label>
      <label>播放设备<select value={outputId} disabled={!supportsOutput} onChange={e => {
        setOutputId(e.target.value); setOutputError('');
      }}>
        <option value="">系统默认（建议显示器音响）</option>
        {outputId && !options('audiooutput').some(d => d.deviceId === outputId) && <option value={outputId}>之前选择的播放设备</option>}
        {options('audiooutput').map((d, i) => <option key={d.deviceId} value={d.deviceId}>{d.label || `扬声器 ${i + 1}`}</option>)}
      </select></label>
      {!supportsOutput && <p>此浏览器不支持选择音响，请在系统声音设置中切换。</p>}
      {retryInput && !microphoneActive
        ? <button className="auxiliary-button" onClick={() => void retryInput()}>重新收音</button>
        : <button className="auxiliary-button" disabled={loading || microphoneActive} onClick={() => void authorize()}>{loading ? '正在读取…' : '授权并刷新设备'}</button>}
      {error && <p role="alert">{error}</p>}
      {outputError && <p role="status">{outputError}</p>}
    </section>}
  </div>;
}
