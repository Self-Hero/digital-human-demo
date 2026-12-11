import { useEffect, useMemo, useRef, useState } from "react";
import { Mic, PhoneOff } from "lucide-react";
import { shortWakePhraseFor } from '../wakeText';
import type { useWakeWord } from '../hooks/useWakeWord';
import { appPath } from "../appPath";
import { currentPersona } from "../personas";
import { AudioDevices } from './AudioDevices';
import { userFacingError } from '../userFacingError';
import type { useAvatarSession } from "../hooks/useAvatarSession";
import type { useConversation } from "../hooks/useConversation";
import type { useConversationAccess } from "../hooks/useConversationAccess";

const labels = { connecting: "正在连接", idle: "准备收音", listening: "正在聆听", thinking: "正在思考", speaking: "正在回答", error: "连接异常" };
function Wave({ className = "live-wave" }: { className?: string }) {
  return <svg className={className} viewBox="0 0 28 24" aria-hidden="true"><path d="M3 11v2" /><path d="M8 7v10" /><path d="M14 3v18" /><path d="M20 6v12" /><path d="M25 10v4" /></svg>;
}
interface Props {
  avatar: ReturnType<typeof useAvatarSession>;
  conversation: ReturnType<typeof useConversation>;
  access: ReturnType<typeof useConversationAccess>;
  wake: ReturnType<typeof useWakeWord>;
  startPending: boolean;
  onStart: () => void;
  onDisconnect: () => void;
  onMediaReady: (ready: boolean) => void;
}

export function ConsultationV2({ avatar, conversation, access, wake, startPending, onStart, onDisconnect, onMediaReady }: Props) {
  const person = currentPersona();
  const connected = avatar.connectionState === "connected";
  const conversing = connected && conversation.active;
  const busy = access.conversationActive && !access.ownsConversation;
  const pending = access.requestPending || avatar.connectionState === "connecting";
  const video = useRef<HTMLVideoElement>(null);
  const rtcView = useRef<HTMLDivElement>(null);
  const idleVideo = useRef<HTMLVideoElement>(null);
  const messages = useRef<HTMLDivElement>(null);
  const autoMicAttempted = useRef(false);
  const [blocked, setBlocked] = useState(false);
  const [hasFrame, setHasFrame] = useState(false);
  const [idleHasFrame, setIdleHasFrame] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const latest = conversation.transcript.at(-1);
  const error = userFacingError(access.error ?? avatar.error ?? (connected ? conversation.error : null));
  const poster = appPath(import.meta.env.VITE_AVATAR_POSTER || "avatar-poster.jpg");
  const configuredIdle = import.meta.env.VITE_AVATAR_IDLE_IMAGE;
  // Empty VITE_AVATAR_IDLE_VIDEO = image-only standby (poster / idle image).
  const configuredIdleVideo = import.meta.env.VITE_AVATAR_IDLE_VIDEO;
  const idleSource =
    configuredIdleVideo === undefined
      ? appPath("avatar-idle.mp4")
      : configuredIdleVideo
        ? appPath(configuredIdleVideo)
        : "";
  const showIdle = !!configuredIdle && connected && !avatar.playbackSpeaking && conversation.state !== "speaking";
  const showIdleVideo = !!idleSource && !hasFrame && !showIdle;
  const mediaStream = useMemo(() => {
    if (avatar.mode === "vidu") return null;
    const picture = avatar.videoStream?.getVideoTracks()[0];
    const sound = avatar.audioStream?.getAudioTracks()[0];
    return picture && sound ? new MediaStream([picture, sound]) : null;
  }, [avatar.mode, avatar.videoStream, avatar.audioStream]);

  useEffect(() => {
    if (avatar.mode !== "vidu") return;
    return avatar.attachVideo(rtcView.current);
  }, [avatar.attachVideo, avatar.mode]);

  useEffect(() => {
    const element = idleVideo.current;
    if (!element) return;
    const update = () => {
      if (showIdleVideo && !document.hidden) void element.play().catch(() => undefined);
      else element.pause();
    };
    update();
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, [showIdleVideo]);

  useEffect(() => { document.title = `${person.name}${person.title} · 实时咨询`; }, [person.name, person.title]);
  useEffect(() => {
    if (avatar.mode === "vidu") {
      // Keep the local idle video/poster until the RTC track has a real frame,
      // so Vidu's 5-15s cold start does not show a black stage.
      setHasFrame(connected && avatar.videoReady);
      onMediaReady(connected);
      return;
    }
    const element = video.current;
    if (!element) return;
    element.srcObject = mediaStream;
    setHasFrame(false);
    onMediaReady(false);
    setBlocked(false);
    let disposed = false;
    let callbackId: number | undefined;
    const ready = () => {
      if (!disposed && mediaStream && element.readyState >= 2) {
        setHasFrame(true);
        onMediaReady(true);
      }
    };
    if (mediaStream) {
      if (element.requestVideoFrameCallback) callbackId = element.requestVideoFrameCallback(ready);
      else element.addEventListener('playing', ready);
      void element.play().catch(() => { if (!disposed) setBlocked(true); });
    }
    return () => {
      disposed = true;
      if (callbackId !== undefined) element.cancelVideoFrameCallback(callbackId);
      element.removeEventListener('playing', ready);
      onMediaReady(false);
    };
  }, [avatar.mode, avatar.videoReady, connected, mediaStream, onMediaReady]);
  useEffect(() => {
    if (!conversing) { autoMicAttempted.current = false; setSeconds(0); return; }
    const start = Date.now();
    const timer = window.setInterval(() => setSeconds(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [conversing]);
  useEffect(() => {
    if (conversation.state === 'connecting') autoMicAttempted.current = false;
    if (conversing && conversation.ready && !autoMicAttempted.current) {
      autoMicAttempted.current = true;
      void conversation.startMicrophone();
    }
  }, [conversing, conversation.ready, conversation.state, conversation.startMicrophone]);
  useEffect(() => {
    if (messages.current) messages.current.scrollTop = messages.current.scrollHeight;
  }, [latest?.text]);
  useEffect(() => {
    const resize = () => document.documentElement.style.setProperty("--app-height", `${Math.round(Math.min(window.innerHeight, window.visualViewport?.height ?? window.innerHeight))}px`);
    resize();
    window.addEventListener("resize", resize);
    window.visualViewport?.addEventListener("resize", resize);
    return () => { window.removeEventListener("resize", resize); window.visualViewport?.removeEventListener("resize", resize); };
  }, []);

  const resumePlayback = () => {
    if (showIdleVideo) void idleVideo.current?.play().catch(() => undefined);
    if (avatar.mode === "vidu") {
      void avatar.resume().then(() => setBlocked(false)).catch(() => setBlocked(true));
      return;
    }
    void video.current?.play().then(() => setBlocked(false)).catch(() => setBlocked(true));
  };

  return <main className={`app realtime-app${conversing ? " consulting" : ""}`} data-media-connected={connected} data-state={conversing ? conversation.state : pending ? "connecting" : "idle"}>
    <div className="stage" onClick={resumePlayback}>
      <video className={`avatar-live-video${avatar.mode === "vidu" ? " is-rtc" : ""}`} ref={video} autoPlay playsInline aria-label={`${person.name}实时数字人`} />
      {avatar.mode === "vidu" && <div className="avatar-rtc-view" ref={rtcView} aria-label={`${person.name}实时数字人`} />}
      {avatar.mode === "vidu" && connected && (
        <button className="audio-unlock-button" type="button" onClick={resumePlayback}>
          开启声音
        </button>
      )}
      {idleSource && <video className="avatar-idle-video" ref={idleVideo} src={idleSource} autoPlay loop muted playsInline preload="auto" hidden={!showIdleVideo} onPlaying={() => setIdleHasFrame(true)} onError={() => setIdleHasFrame(false)} aria-label={`${person.name}待机视频`} />}
      <img className="stage-poster" src={showIdle ? appPath(configuredIdle) : poster} hidden={!showIdle && (hasFrame || idleHasFrame)} alt="" aria-hidden="true" onError={(event) => { event.currentTarget.hidden = true; }} />
      <div className="stage-shade" />
    </div>
    <header className="header">
      <div className="status" role="status">
        <span className="connection-dot" aria-hidden="true" />
        <span id="statusText">{busy ? "当前数字人使用中" : pending ? "正在连接" : "实时数字人咨询"}</span>
        <span className="call-identity"><span id="callPersonName">{person.name}</span><span id="callPersonTitle">{person.title}</span></span>
        <span id="callTime" aria-label="通话时长">{String(Math.floor(seconds / 60)).padStart(2, "0")}:{String(seconds % 60).padStart(2, "0")}</span>
      </div>
      <AudioDevices audio={video} inputId={conversation.inputDeviceId} selectInput={conversation.selectInputDevice} microphoneActive={conversation.microphoneActive} />
    </header>
    {conversing && <>
      <section className="conversation" aria-label="实时对话" data-speaker={latest?.role ?? "none"} data-activity={conversation.state}>
        <div className="transcript-heading"><span className="transcript-speaker">{latest?.role === "user" ? "您" : person.name}</span><span className="transcript-state" role="status"><Wave />{labels[conversation.state]}</span></div>
        <div className="messages" ref={messages} role="log" aria-live="polite">{latest ? <article className="message"><div className="bubble">{latest.text}</div></article> : <p className="transcript-placeholder">{conversation.state === "connecting" ? "正在建立语音连接，请稍候…" : "直接开口，即可开始咨询"}</p>}</div>
      </section>
      <footer className="composer realtime-composer">
        <button className="hangup-btn" aria-label="立即结束通话" onClick={onDisconnect}><PhoneOff /><span>立即结束</span></button>
        <p className="input-hint">直接开口即可提问，回答中也可随时打断</p>
      </footer>
    </>}
    {!conversing && <p className="wake-prompt" role="status"><span className="wake-prompt-icon"><Mic aria-hidden="true" /></span><span>{pending ? '正在连接，请稍候…' : busy ? '当前数字人使用中' : wake.message || (wake.listening ? <>请说 “<strong>{shortWakePhraseFor(person.name)}</strong>” 开启对话</> : wake.needsAction ? '允许麦克风后即可语音唤醒' : '正在准备语音唤醒…')}</span></p>}
    {!conversing && <section className="splash"><div className="splash-bottom">
      <div className="assistant-caption">
        <p className="intro-eyebrow">AI 数字人 · 实时语音咨询</p>
        <div className="intro-heading"><h1>{person.name}</h1>{person.title && <span className="person-title">{person.title}</span>}</div>
        <ul className="intro-badges">{person.badges.map(badge => <li key={badge}><span className="badge-star" aria-hidden="true">★</span>{badge}</li>)}</ul>
        <div className="intro-affiliations">{person.affiliations.map(item => <p key={item.organization}><strong>{item.organization}</strong><span>{item.position}</span></p>)}</div>
      </div>
      {busy && <button className="reclaim-button" disabled={access.reclaimPending} onClick={() => void access.reclaimInactive()}>{access.reclaimPending ? "正在检查" : "尝试释放闲置会话"}</button>}
      <button className="start-consultation" disabled={busy || !access.presenceReady || pending || startPending || (avatar.mode !== "vidu" && (!connected || !conversation.ready))} onClick={() => { resumePlayback(); onStart(); }}><span className="enter-icon"><Mic aria-hidden="true" /></span><span id="enterLabel">{startPending || pending ? "正在连接…" : "开始实时咨询"}</span><Wave className="enter-wave" /></button>
    </div></section>}
    {(blocked || (conversing && conversation.needsAudioActivation)) && connected && <p className="toast" role="status">浏览器阻止了自动播放或收音，请通过展厅启动器重新打开页面</p>}
    {error && <div className="toast" role="alert">{error}</div>}
  </main>;
}
