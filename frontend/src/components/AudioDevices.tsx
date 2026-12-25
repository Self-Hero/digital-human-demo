import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { X } from 'lucide-react';

type OutputElement = HTMLMediaElement & { setSinkId?: (id: string) => Promise<void> };

function deviceOptions(devices: MediaDeviceInfo[], kind: MediaDeviceKind) {
  const unique = new Map<string, MediaDeviceInfo>();
  for (const device of devices) {
    if (device.kind !== kind || !device.deviceId || ['default', 'communications'].includes(device.deviceId)) continue;
    if (!unique.get(device.deviceId)?.label) unique.set(device.deviceId, device);
  }
  return [...unique.values()];
}

export function AudioDevices({ audio, inputId, selectInput, microphoneActive, retryInput }: {
  audio: RefObject<HTMLMediaElement>;
  inputId: string;
  selectInput: (id: string) => void;
  microphoneActive: boolean;
  retryInput?: () => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [draftInput, setDraftInput] = useState<string | null>(null);
  const [draftOutput, setDraftOutput] = useState<string | null>(null);
  const container = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelGeneration = useRef(0);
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
  const [micPermission, setMicPermission] = useState<PermissionState | 'unknown'>('unknown');
  const mounted = useRef(true);
  const outputQueue = useRef<Promise<void>>(Promise.resolve());
  const [outputId, setOutputId] = useState(() => {
    try { return localStorage.getItem('audio-output-device') || ''; } catch { return ''; }
  });
  const supportsOutput = typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype;

  useEffect(() => {
    if (!navigator.permissions) return;
    let disposed = false;
    let permission: PermissionStatus | undefined;
    const update = () => { if (!disposed && permission) setMicPermission(permission.state); };
    void navigator.permissions.query({ name: 'microphone' as PermissionName }).then(result => {
      if (disposed) return;
      permission = result;
      update();
      permission.addEventListener('change', update);
    }).catch(() => { /* Some browsers do not expose microphone permission through this API. */ });
    return () => {
      disposed = true;
      permission?.removeEventListener('change', update);
    };
  }, []);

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
  }, [microphoneActive, micPermission, open, outputId, supportsOutput]);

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

  const authorize = async (deviceId: string, generation: number) => {
    setLoading(true); setError('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: deviceId ? { deviceId: { exact: deviceId } } : true,
      });
      stream.getTracks().forEach(track => track.stop());
      const list = await navigator.mediaDevices.enumerateDevices();
      if (mounted.current) {
        setDevices(list);
        setMicPermission('granted');
      }
      return list;
    } catch (cause) {
      if (mounted.current && panelGeneration.current === generation) {
        const missing = cause instanceof DOMException && ['NotFoundError', 'OverconstrainedError'].includes(cause.name);
        setError(missing ? '找不到所选麦克风，请重新选择。' : '请允许麦克风权限，并确认设备已连接。');
      }
      return null;
    }
    finally { if (mounted.current) setLoading(false); }
  };
  const inputs = deviceOptions(devices, 'audioinput');
  const outputs = deviceOptions(devices, 'audiooutput');
  const selectedInput = draftInput ?? inputId;
  const selectedOutput = draftOutput ?? outputId;

  const togglePanel = () => {
    if (open) {
      setOpen(false);
      return;
    }
    setDraftInput(null);
    setDraftOutput(null);
    setError('');
    panelGeneration.current += 1;
    setOpen(true);
  };

  const confirmDevices = async () => {
    if (selectedInput !== inputId && selectedInput && !inputs.some(device => device.deviceId === selectedInput)) {
      setError('所选麦克风已断开，请重新选择');
      return;
    }
    const namedInput = inputs.some(device => device.label);
    if (!microphoneActive && navigator.mediaDevices?.getUserMedia &&
        (micPermission === 'prompt' || (micPermission === 'unknown' && !namedInput))) {
      const generation = panelGeneration.current;
      const list = await authorize(selectedInput, generation);
      if (!list || !panel.current || panelGeneration.current !== generation) return;
      // Browsers can hide device names until the first capture is authorized.
      if (draftInput === null && !selectedInput && !namedInput &&
          deviceOptions(list, 'audioinput').some(device => device.label)) return;
    }
    if (supportsOutput && selectedOutput !== outputId && selectedOutput &&
        !outputs.some(device => device.deviceId === selectedOutput)) {
      setError('所选扬声器已断开，请重新选择');
      return;
    }
    if (selectedInput !== inputId) selectInput(selectedInput);
    else if (!microphoneActive && micPermission !== 'denied') void retryInput?.();
    if (supportsOutput && selectedOutput !== outputId) {
      setOutputError('');
      setOutputId(selectedOutput);
    }
    setError('');
    setOpen(false);
    trigger.current?.focus();
  };

  return <div className="audio-devices" ref={container}>
    <button ref={trigger} className="auxiliary-button" aria-expanded={open} aria-controls="audio-device-panel" onClick={togglePanel}>音频设备</button>
    {open && <section ref={panel} id="audio-device-panel" className="audio-device-panel" aria-label="音频设备设置" aria-busy={loading}>
      <button type="button" className="audio-device-close" onClick={() => { setOpen(false); trigger.current?.focus(); }} aria-label="关闭设备设置"><X aria-hidden="true" /></button>
      <label>收音设备<select value={selectedInput} disabled={loading} onChange={e => { setDraftInput(e.target.value); setError(''); }}>
        <option value="">系统默认</option>
        {selectedInput && !inputs.some(d => d.deviceId === selectedInput) && <option value={selectedInput}>所选麦克风（暂不可用）</option>}
        {inputs.map((d, i) => <option key={d.deviceId} value={d.deviceId}>{d.label || `麦克风 ${i + 1}`}</option>)}
      </select></label>
      <label>播放设备<select value={selectedOutput} disabled={loading || !supportsOutput} onChange={e => {
        setDraftOutput(e.target.value); setError('');
      }}>
        <option value="">系统默认</option>
        {selectedOutput && !outputs.some(d => d.deviceId === selectedOutput) && <option value={selectedOutput}>所选扬声器（暂不可用）</option>}
        {outputs.map((d, i) => <option key={d.deviceId} value={d.deviceId}>{d.label || `扬声器 ${i + 1}`}</option>)}
      </select></label>
      {!supportsOutput && <p>此浏览器不支持选择音响，请在系统声音设置中切换。</p>}
      {micPermission === 'denied' && <p>麦克风权限已关闭，请在浏览器站点设置中允许。</p>}
      {error && <p role="alert">{error}</p>}
      {outputError && <p role="status">{outputError}</p>}
      <button type="button" className="auxiliary-button audio-device-confirm" disabled={loading} onClick={() => void confirmDevices()}>确定</button>
    </section>}
  </div>;
}
