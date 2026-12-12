/**
 * Browser-side managed RTC players for Vidu component lives.
 *
 * Vidu renders the avatar and pushes it into a platform-managed RTC room.  The
 * backend returns the room credentials; this module joins with the matching
 * vendor Web SDK and mounts the remote video.  Audio is published in the same
 * remote stream, so the video element must stay unmuted.
 */

export interface ManagedRtcCredentials {
  provider: string;
  appId: string;
  channelId: string;
  userId: string;
  token: string;
}

export interface ManagedRtcHandle {
  attach(container: HTMLElement | null): void;
  getMediaElement(): HTMLMediaElement | null;
  play(): Promise<void>;
  disconnect(): Promise<void>;
}

export type FirstFrameHandler = () => void;

const TRTC_SDK_URL =
  import.meta.env.VITE_TRTC_SDK_URL ||
  "https://web.sdk.qcloud.com/trtc/webrtc/v5/dist/trtc.js";
const ARTC_SDK_URL =
  import.meta.env.VITE_ALIRTC_SDK_URL ||
  "https://g.alicdn.com/apsara-media-box/imp-web-rtc/7.1.9/aliyun-rtc-sdk.js";

const scriptCache = new Map<string, Promise<void>>();

function loadScript(src: string): Promise<void> {
  const cached = scriptCache.get(src);
  if (cached) return cached;
  const promise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${src}"]`,
    );
    if (existing) {
      resolve();
      return;
    }
    const script = document.createElement("script");
    script.src = src;
    script.async = true;
    const timer = window.setTimeout(() => {
      cleanup();
      reject(new Error(`RTC SDK 加载超时：${src}`));
    }, 15_000);
    const cleanup = () => {
      window.clearTimeout(timer);
      script.onload = null;
      script.onerror = null;
    };
    script.onload = () => {
      cleanup();
      resolve();
    };
    script.onerror = () => {
      cleanup();
      reject(new Error(`RTC SDK 加载失败：${src}`));
    };
    document.head.appendChild(script);
  });
  scriptCache.set(src, promise);
  promise.catch(() => scriptCache.delete(src));
  return promise;
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      window.setTimeout(() => reject(new Error(message)), ms);
    }),
  ]);
}

function videoIn(container: HTMLElement | null): HTMLVideoElement | null {
  return container?.querySelector<HTMLVideoElement>("video") ?? null;
}

/**
 * Fire once the managed-RTC video has an actual frame.  The lobby idle video
 * stays visible until then, so a slow Vidu cold start never shows a black stage.
 */
function watchFirstFrame(
  container: HTMLElement | null,
  handler: FirstFrameHandler | undefined,
): () => void {
  if (!handler) return () => undefined;
  let stopped = false;
  let pollTimer = 0;
  let cleanup: (() => void) | null = null;

  const finish = () => {
    if (stopped) return;
    stopped = true;
    window.clearTimeout(pollTimer);
    cleanup?.();
    handler();
  };

  const attach = () => {
    if (stopped) return;
    const video = videoIn(container);
    if (!video) {
      pollTimer = window.setTimeout(attach, 100);
      return;
    }
    if (video.readyState >= 2) {
      finish();
      return;
    }
    const onFrame = () => finish();
    video.addEventListener("loadeddata", onFrame, { once: true });
    video.addEventListener("playing", onFrame, { once: true });
    cleanup = () => {
      video.removeEventListener("loadeddata", onFrame);
      video.removeEventListener("playing", onFrame);
    };
  };

  attach();
  return () => {
    stopped = true;
    window.clearTimeout(pollTimer);
    cleanup?.();
  };
}

export async function joinManagedRtc(
  credentials: ManagedRtcCredentials,
  container: HTMLElement | null,
  onFirstFrame?: FirstFrameHandler,
): Promise<ManagedRtcHandle> {
  switch (credentials.provider) {
    case "trtc":
      return joinTrtc(credentials, container, onFirstFrame);
    case "artc":
      return joinArtc(credentials, container, onFirstFrame);
    default:
      throw new Error(
        `暂不支持 Vidu 托管 RTC 供应商：${credentials.provider}（可选 trtc / artc）`,
      );
  }
}

// --------------------------------------------------------------------- TRTC

interface TrtcRemoteVideoEvent {
  userId: string;
  streamType: number;
}

interface TrtcClient {
  on(event: string, handler: (event: unknown) => void): void;
  enterRoom(params: Record<string, unknown>): Promise<void>;
  exitRoom(): Promise<void>;
  destroy(): void;
  startRemoteVideo(params: Record<string, unknown>): Promise<void>;
}

interface TrtcSdk {
  create(): TrtcClient;
  EVENT: Record<string, string>;
}

async function joinTrtc(
  credentials: ManagedRtcCredentials,
  initialContainer: HTMLElement | null,
  onFirstFrame?: FirstFrameHandler,
): Promise<ManagedRtcHandle> {
  await loadScript(TRTC_SDK_URL);
  const sdk = (window as unknown as { TRTC?: TrtcSdk }).TRTC;
  if (!sdk) throw new Error("TRTC SDK 未就绪");
  const client = sdk.create();
  let container = initialContainer;
  let remoteVideo: TrtcRemoteVideoEvent | null = null;
  let disposed = false;
  let stopFirstFrame: () => void = () => undefined;

  const showRemoteVideo = async (): Promise<void> => {
    if (disposed || !remoteVideo || !container) return;
    try {
      await client.startRemoteVideo({
        userId: remoteVideo.userId,
        streamType: remoteVideo.streamType,
        view: container,
        option: { fillMode: "contain" },
      });
      stopFirstFrame();
      stopFirstFrame = watchFirstFrame(container, onFirstFrame);
    } catch {
      // A later REMOTE_VIDEO_AVAILABLE / attach will retry.
    }
  };

  client.on(sdk.EVENT.REMOTE_VIDEO_AVAILABLE, (event) => {
    const payload = event as TrtcRemoteVideoEvent;
    remoteVideo = payload;
    void showRemoteVideo();
  });
  client.on(sdk.EVENT.ERROR, (event) => {
    const payload = event as { message?: string };
    console.warn("[vidu-rtc] TRTC error", payload?.message ?? event);
  });

  try {
    await withTimeout(
      client.enterRoom({
        strRoomId: credentials.channelId,
        scene: "rtc",
        sdkAppId: Number(credentials.appId),
        userId: credentials.userId,
        userSig: credentials.token,
      }),
      20_000,
      "TRTC 入会超时，请检查网络后重试",
    );
  } catch (error) {
    try {
      client.destroy();
    } catch {
      // The SDK is already unusable.
    }
    throw error;
  }

  return {
    attach(next) {
      container = next;
      void showRemoteVideo();
    },
    getMediaElement() {
      return videoIn(container);
    },
    async play() {
      const video = videoIn(container);
      if (!video) return;
      video.muted = false;
      await video.play();
    },
    async disconnect() {
      disposed = true;
      stopFirstFrame();
      try {
        await client.exitRoom();
      } catch {
        // Leaving an already closed room is harmless.
      }
      try {
        client.destroy();
      } catch {
        // Ignore SDK teardown races.
      }
    },
  };
}

// --------------------------------------------------------------------- ARTC

interface AliRtcEngine {
  on(event: string, handler: (...args: unknown[]) => void): void;
  joinChannel(token: string, userId: string): Promise<void>;
  leaveChannel(): Promise<void>;
  destroy?: () => void;
  setRemoteViewConfig(
    element: HTMLVideoElement,
    userId: string,
    track: number,
  ): void;
  setChannelProfile?(profile: string): Promise<void> | void;
  setDefaultPublishLocalAudioStream?(enabled: boolean): Promise<void> | void;
  setDefaultPublishLocalVideoStream?(enabled: boolean): Promise<void> | void;
  setDefaultSubscribeAllRemoteAudioStreams?(enabled: boolean): Promise<void> | void;
  setDefaultSubscribeAllRemoteVideoStreams?(enabled: boolean): Promise<void> | void;
}

interface AliRtcSdk {
  getInstance(): AliRtcEngine;
  isSupported(): Promise<{ support: boolean; reason?: string }>;
  setLogLevel(level: number): void;
}

async function joinArtc(
  credentials: ManagedRtcCredentials,
  initialContainer: HTMLElement | null,
  onFirstFrame?: FirstFrameHandler,
): Promise<ManagedRtcHandle> {
  await loadScript(ARTC_SDK_URL);
  const sdk = (window as unknown as { AliRtcEngine?: AliRtcSdk }).AliRtcEngine;
  if (!sdk) throw new Error("AliRTC SDK 未就绪");
  try {
    const supported = await sdk.isSupported();
    if (supported && supported.support === false) {
      throw new Error(`当前浏览器不支持 AliRTC：${supported.reason ?? ""}`);
    }
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("当前浏览器")) throw error;
  }
  try {
    sdk.setLogLevel(0);
  } catch {
    // Optional diagnostic API.
  }

  const engine = sdk.getInstance();
  let container = initialContainer;
  let remoteUserId: string | null = null;
  let disposed = false;
  let stopFirstFrame: () => void = () => undefined;
  const video = document.createElement("video");
  video.className = "avatar-rtc-video";
  video.autoplay = true;
  video.playsInline = true;

  const bind = (): void => {
    if (disposed || !remoteUserId || !video.isConnected) return;
    try {
      engine.setRemoteViewConfig(video, remoteUserId, 1);
      engine.setRemoteViewConfig(video, remoteUserId, 2);
      void video.play().catch(() => undefined);
      stopFirstFrame();
      stopFirstFrame = watchFirstFrame(container, onFirstFrame);
    } catch {
      // The remote user may not have published yet; a later event retries.
    }
  };

  const mount = (): void => {
    if (!container) return;
    if (video.parentElement !== container) {
      video.parentElement?.removeChild(video);
      container.replaceChildren(video);
    }
  };

  engine.on("remoteUserOnLineNotify", (...args: unknown[]) => {
    remoteUserId = String(args[0] ?? "");
    mount();
    window.setTimeout(bind, 400);
    window.setTimeout(bind, 2_200);
  });
  engine.on("videoSubscribeStateChanged", (...args: unknown[]) => {
    remoteUserId = String(args[0] ?? remoteUserId ?? "");
    mount();
    bind();
  });

  try {
    await withTimeout(
      (async () => {
        const bestEffort = async (call: () => unknown) => {
          try {
            await call();
          } catch {
            // Optional SDK tuning calls differ between ARTC versions.
          }
        };
        await bestEffort(() => engine.setChannelProfile?.("communication"));
        await bestEffort(() => engine.setDefaultPublishLocalAudioStream?.(false));
        await bestEffort(() => engine.setDefaultPublishLocalVideoStream?.(false));
        await bestEffort(() => engine.setDefaultSubscribeAllRemoteAudioStreams?.(true));
        await bestEffort(() => engine.setDefaultSubscribeAllRemoteVideoStreams?.(true));
        await engine.joinChannel(credentials.token, credentials.userId);
      })(),
      20_000,
      "AliRTC 入会超时，请检查网络后重试",
    );
  } catch (error) {
    try {
      await engine.leaveChannel();
    } catch {
      // Ignore.
    }
    throw error;
  }
  mount();

  return {
    attach(next) {
      container = next;
      mount();
      bind();
    },
    getMediaElement() {
      return video;
    },
    async play() {
      video.muted = false;
      await video.play();
    },
    async disconnect() {
      disposed = true;
      stopFirstFrame();
      try {
        await engine.leaveChannel();
      } catch {
        // Ignore.
      }
      try {
        engine.destroy?.();
      } catch {
        // Ignore.
      }
      video.remove();
    },
  };
}
