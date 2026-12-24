import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Phone } from "lucide-react";
import ribbons from "../assets/exhibition-ribbons.svg";
import { wakePhraseFor } from '../wakeText';
import { appPath } from "../appPath";
import { currentPersona, personas } from "../personas";
import { AudioDevices } from './AudioDevices';
import { userFacingError } from '../userFacingError';
import type { useAvatarSession } from "../hooks/useAvatarSession";
import type { useConversation } from "../hooks/useConversation";
import type { useConversationAccess } from "../hooks/useConversationAccess";

const labels = { connecting: "正在连接", idle: "正在聆听", listening: "正在聆听", thinking: "正在思考", speaking: "正在回复", error: "连接异常" };
const USER_MESSAGE_HOLD_MS = 1_200;
const MESSAGE_SCROLL_PX_PER_SECOND = 12;
const CANVAS_WIDTH = 1080;
const CANVAS_HEIGHT = 3840;


interface Props {
  avatar: ReturnType<typeof useAvatarSession>;
  conversation: ReturnType<typeof useConversation>;
  access: ReturnType<typeof useConversationAccess>;
  onDisconnect: () => void;
  onMediaReady: (ready: boolean) => void;
}

export function ConsultationV2({ avatar, conversation, access, onDisconnect, onMediaReady }: Props) {
  const person = currentPersona();
  const personaTheme = person === personas.panyuan ? "panyuan"
    : person === personas.fengyucai ? "fengyucai"
      : person === personas.yandapeng ? "yandapeng"
        : person === personas.lideren ? "lideren"
          : undefined;
  const connected = avatar.connectionState === "connected";
  const conversing = connected && conversation.active;
  const busy = access.conversationActive && !access.ownsConversation;
  const canvas = useRef<HTMLElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const idleVideo = useRef<HTMLVideoElement>(null);
  const messages = useRef<HTMLDivElement>(null);
  const [blocked, setBlocked] = useState(false);
  const [hasFrame, setHasFrame] = useState(false);
  const [idleHasFrame, setIdleHasFrame] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [scale, setScale] = useState(1);
  const [readUserMessageId, setReadUserMessageId] = useState<string>();
  const latest = conversation.transcript.at(-1);
  const latestUserMessage = useMemo(() => {
    // The question and the first reply chunk can arrive in the same render.
    for (let i = conversation.transcript.length - 1; i >= 0; i--) {
      if (conversation.transcript[i].role === "user") return conversation.transcript[i];
    }
  }, [conversation.transcript]);
  const latestUserMessageId = latestUserMessage?.id;
  const displayedMessage = latestUserMessage && latestUserMessageId !== readUserMessageId
    ? latestUserMessage
    : latest;
  const error = userFacingError(access.error ?? avatar.error ?? (connected ? conversation.error : null));
  const poster = appPath(import.meta.env.VITE_AVATAR_POSTER || import.meta.env.VITE_AVATAR_IDLE_IMAGE || "avatar-poster.jpg");
  const idleSource = appPath(import.meta.env.VITE_AVATAR_IDLE_VIDEO || 'avatar-idle.mp4');
  const showIdleVideo = !conversing || !hasFrame;
  const mediaStream = useMemo(() => {
    const picture = avatar.videoStream?.getVideoTracks()[0];
    const sound = avatar.audioStream?.getAudioTracks()[0];
    return picture && sound ? new MediaStream([picture, sound]) : null;
  }, [avatar.videoStream, avatar.audioStream]);

  useLayoutEffect(() => {
    const frame = canvas.current?.parentElement;
    if (!frame) return;
    const fit = () => setScale(Math.min(frame.clientWidth / CANVAS_WIDTH, frame.clientHeight / CANVAS_HEIGHT));
    const observer = new ResizeObserver(fit);
    fit();
    observer.observe(frame);
    return () => observer.disconnect();
  }, []);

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
  }, [mediaStream, onMediaReady]);
  useEffect(() => {
    if (!conversing) { setSeconds(0); return; }
    const start = Date.now();
    const timer = window.setInterval(() => setSeconds(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [conversing]);
  useEffect(() => {
    if (conversing && conversation.ready) void conversation.startMicrophone();
  }, [conversing, conversation.ready, conversation.startMicrophone]);
  useEffect(() => {
    if (!conversing || !latestUserMessageId) return;
    const timer = window.setTimeout(() => setReadUserMessageId(latestUserMessageId), USER_MESSAGE_HOLD_MS);
    return () => window.clearTimeout(timer);
  }, [conversing, latestUserMessageId]);
  const displayedMessageId = displayedMessage?.id;
  useLayoutEffect(() => {
    const element = messages.current;
    if (!conversing || !element) return;
    element.scrollTop = 0;
    const content = element.firstElementChild;
    if (!content) return;

    let frame: number | null = null;
    let previousTime = 0;
    let position = 0;
    let bottom = 0;

    const scroll = (time: number) => {
      const elapsed = Math.min(time - previousTime, 50);
      previousTime = time;
      // Keep fractional progress even when the browser rounds scrollTop.
      position = Math.min(bottom, position + elapsed * MESSAGE_SCROLL_PX_PER_SECOND / 1000);
      element.scrollTop = position;
      frame = position < bottom ? requestAnimationFrame(scroll) : null;
    };
    const updateBounds = () => {
      bottom = Math.max(0, element.scrollHeight - element.clientHeight);
      if (frame === null && element.scrollTop < bottom) {
        position = element.scrollTop;
        previousTime = performance.now();
        frame = requestAnimationFrame(scroll);
      }
    };

    const observer = new ResizeObserver(updateBounds);
    observer.observe(content);
    observer.observe(element);
    updateBounds();
    return () => {
      observer.disconnect();
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [conversing, displayedMessageId]);
  const resumePlayback = () => {
    if (showIdleVideo) void idleVideo.current?.play().catch(() => undefined);
    if (video.current?.srcObject) {
      void video.current.play().then(() => setBlocked(false)).catch(() => setBlocked(true));
    }
  };
  const time = `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;

  return <main ref={canvas} style={{ zoom: scale }} className={`exhibition${personaTheme ? ` exhibition--${personaTheme}` : ""}${conversing ? " consulting" : ""}`} data-media-connected={connected} data-state={conversing ? conversation.state : "idle"}>
    <img className="exhibition-ribbons" src={ribbons} alt="" aria-hidden="true" />
    <header className="exhibition-title">
      <h1>专家人才，<br />与您面对面</h1>
    </header>
    <div className="exhibition-tools">
      <AudioDevices audio={video} inputId={conversation.inputDeviceId} selectInput={conversation.selectInputDevice}
        microphoneActive={conversation.microphoneActive}
        retryInput={conversing && conversation.ready ? conversation.startMicrophone : undefined} />
    </div>
    <div className="stage">
      <div className="stage-media" onClick={resumePlayback}>
        <video className="avatar-live-video" ref={video} autoPlay playsInline aria-label={`${person.name}实时数字人`} aria-hidden={showIdleVideo} />
        <video className="avatar-idle-video" ref={idleVideo} src={idleSource} autoPlay loop muted playsInline preload="auto" hidden={!showIdleVideo} data-ready={idleHasFrame} onPlaying={() => setIdleHasFrame(true)} onError={() => setIdleHasFrame(false)} aria-label={`${person.name}待机视频`} />
        <img className="stage-poster" src={poster} hidden={!showIdleVideo || idleHasFrame || hasFrame} alt="" aria-hidden="true" />
      </div>
      {!conversing && <button className="start-consultation"
        disabled={busy || !connected || !access.ownsConversation}
        onClick={() => { resumePlayback(); void conversation.wakeConversation(wakePhraseFor(person.name)); }}>
        <span className="enter-icon" aria-hidden="true">
          <span className="enter-ring" />
          <span className="enter-dot" />
        </span>
        <span className="enter-label"><span>轻触屏幕</span><span>与数字人实时对话</span></span>
      </button>}
    </div>
    <div className="exhibition-details">
      {conversing ? <>
        <section className="conversation" aria-label="实时对话" data-speaker={displayedMessage?.role ?? "none"} data-activity={conversation.state}>
          <div className="transcript-heading">
            <div className="transcript-identity">
              <span className="transcript-speaker">{displayedMessage?.role === "user" ? "您" : person.name}</span>
              <span className="call-time" aria-label="通话时长">{time}</span>
            </div>
            <span className="transcript-state" role="status">
              <span className="live-wave" aria-hidden="true"><i /><i /><i /><i /><i /></span>
              {labels[conversation.state]}
            </span>
          </div>
          <div className="messages" ref={messages} role="log" aria-live="polite" tabIndex={0}>
            {displayedMessage && <p className="message" key={displayedMessage.id}>{displayedMessage.text}</p>}
          </div>
        </section>
        <div className="realtime-composer">
          <button className="hangup-btn" aria-label="立即结束通话" onClick={onDisconnect}><Phone size={50} aria-hidden="true" /><span>立即结束</span></button>
          <p className="input-hint">直接开口即可提问，回答中也可随时打断</p>
        </div>
      </> : <p className="exhibition-greeting">
        您好，我是{person.name}的 AI 数字人。<br />
        {person.name === "马新强" ? "关于华工科技，欢迎随时向我提问。" : "欢迎随时向我提问。"}
      </p>}
      <div className="exhibition-person">
        <p className="person-name">— {person.name}{person.title}</p>
        {person.affiliations.map(({ organization, position }) => <p key={organization}>{organization} {position}</p>)}
      </div>
      {person.name === "马新强" && <p className="exhibition-location">A · 序厅 ｜ 光谷创业者</p>}
      {busy && <div className="exhibition-busy">
        <span role="status">当前数字人使用中</span>
        <button className="auxiliary-button" disabled={access.reclaimPending} onClick={() => void access.reclaimInactive()}>{access.reclaimPending ? "正在检查" : "尝试释放闲置会话"}</button>
      </div>}
      <footer className="exhibition-disclaimer">AI 数字人 · 回答由人工智能生成，仅供参考</footer>
    </div>
    {conversing && (blocked || conversation.needsAudioActivation) && <p className="toast" role="status">浏览器阻止了自动播放或收音，请通过展厅启动器重新打开页面</p>}
    {error && <div className="toast" role="alert">{error}</div>}
  </main>;
}
