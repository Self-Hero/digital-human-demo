import { useCallback, useEffect, useRef, useState } from "react";

import {
  createViduLive,
  deleteViduLive,
  fetchAvatarConfig,
} from "../api/client";
import { appPath, appUrl } from "../appPath";
import {
  joinManagedRtc,
  type ManagedRtcHandle,
} from "../rtc/managedRtc";

export type AvatarConnectionState =
  | "disconnected"
  | "connecting"
  | "connected"
  | "failed";

export type AvatarMode = "unknown" | "livetalking" | "vidu";

function avatarPlaybackStatus(data: string): "start" | "end" | null {
  try {
    const payload = JSON.parse(data) as { status?: unknown };
    if (payload.status === "start" || payload.status === "end") {
      return payload.status;
    }
  } catch {
    // Some LiveTalking versions send Python-style dictionaries over SSE.
  }

  const match = data.match(/["']?status["']?\s*:\s*["'](start|end)["']/i);
  return match?.[1]?.toLowerCase() === "start"
    ? "start"
    : match?.[1]?.toLowerCase() === "end"
      ? "end"
      : null;
}

function releaseAvatarSession(sessionId: string | null): void {
  if (!sessionId) return;
  void fetch(appPath(`/avatar-api/session/${encodeURIComponent(sessionId)}`), {
    method: "DELETE",
    keepalive: true,
  }).catch(() => undefined);
}

export function useAvatarSession(clientId: string) {
  const peerRef = useRef<RTCPeerConnection | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const eventSourceRef = useRef<EventSource | null>(null);
  const idleTimerRef = useRef<number | null>(null);
  const disconnectTimerRef = useRef<number | null>(null);
  const modeRef = useRef<AvatarMode>("unknown");
  const rtcHandleRef = useRef<ManagedRtcHandle | null>(null);
  const rtcContainerRef = useRef<HTMLElement | null>(null);
  const rtcLiveIdRef = useRef<string | null>(null);
  const [connectionState, setConnectionState] =
    useState<AvatarConnectionState>("disconnected");
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [videoStream, setVideoStream] = useState<MediaStream | null>(null);
  const [audioStream, setAudioStream] = useState<MediaStream | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [playbackSpeaking, setPlaybackSpeaking] = useState(false);
  const [mode, setMode] = useState<AvatarMode>("unknown");
  const [autoConnect, setAutoConnect] = useState(false);
  const [configured, setConfigured] = useState(true);
  const [videoReady, setVideoReady] = useState(false);

  const getOutputElement = useCallback((): HTMLMediaElement | null => {
    return rtcHandleRef.current?.getMediaElement() ?? null;
  }, []);

  useEffect(() => {
    let disposed = false;
    fetchAvatarConfig()
      .then((config) => {
        if (disposed) return;
        const next: AvatarMode = config.mode === "vidu" ? "vidu" : "livetalking";
        modeRef.current = next;
        setMode(next);
        setAutoConnect(config.autoConnect);
        setConfigured(config.configured);
        if (!config.configured && config.missingSettings.length > 0) {
          setError(`数字人尚未配置：${config.missingSettings.join("、")}`);
        }
      })
      .catch(() => {
        if (disposed) return;
        // Older backends have no /avatar/config; keep the original flow.
        modeRef.current = "livetalking";
        setMode("livetalking");
        setAutoConnect(true);
        setConfigured(true);
      });
    return () => {
      disposed = true;
    };
  }, []);

  const stopPlaybackEvents = useCallback(() => {
    eventSourceRef.current?.close();
    eventSourceRef.current = null;
    if (idleTimerRef.current !== null) {
      window.clearTimeout(idleTimerRef.current);
      idleTimerRef.current = null;
    }
    setPlaybackSpeaking(false);
  }, []);

  const clearDisconnectTimer = useCallback(() => {
    if (disconnectTimerRef.current !== null) {
      window.clearTimeout(disconnectTimerRef.current);
      disconnectTimerRef.current = null;
    }
  }, []);

  const disconnect = useCallback(() => {
    clearDisconnectTimer();
    stopPlaybackEvents();
    const peer = peerRef.current;
    peerRef.current = null;
    peer?.close();
    if (modeRef.current !== "vidu") {
      releaseAvatarSession(sessionIdRef.current);
    }

    const handle = rtcHandleRef.current;
    rtcHandleRef.current = null;
    if (handle) void handle.disconnect().catch(() => undefined);
    const liveId = rtcLiveIdRef.current;
    rtcLiveIdRef.current = null;
    if (liveId) void deleteViduLive(liveId, true).catch(() => undefined);

    sessionIdRef.current = null;
    videoStream?.getTracks().forEach((track) => track.stop());
    audioStream?.getTracks().forEach((track) => track.stop());
    setVideoStream(null);
    setAudioStream(null);
    setSessionId(null);
    setVideoReady(false);
    setConnectionState("disconnected");
  }, [audioStream, clearDisconnectTimer, stopPlaybackEvents, videoStream]);

  const connectVidu = useCallback(async (): Promise<boolean> => {
    setConnectionState("connecting");
    setError(null);
    setVideoReady(false);
    let liveId: string | null = null;
    try {
      const credentials = await createViduLive(
        import.meta.env.VITE_AVATAR_ID ?? undefined,
        clientId,
      );
      liveId = credentials.sessionId;
      rtcLiveIdRef.current = liveId;
      const handle = await joinManagedRtc(
        credentials,
        rtcContainerRef.current,
        () => setVideoReady(true),
      );
      rtcHandleRef.current = handle;
      sessionIdRef.current = liveId;
      setSessionId(liveId);
      setConnectionState("connected");
      return true;
    } catch (cause) {
      if (liveId) void deleteViduLive(liveId, true).catch(() => undefined);
      rtcLiveIdRef.current = null;
      rtcHandleRef.current = null;
      setVideoReady(false);
      setConnectionState("failed");
      setError(
        cause instanceof Error ? cause.message : "连接 Vidu 数字人失败",
      );
      return false;
    }
  }, [clientId]);

  const connectLiveTalking = useCallback(async (): Promise<boolean> => {
    if (peerRef.current) {
      disconnect();
    }

    setConnectionState("connecting");
    setError(null);
    const stunUrl = import.meta.env.VITE_STUN_URL;
    const turnUrl = import.meta.env.VITE_TURN_URL;
    const iceServers: RTCIceServer[] = [];
    if (stunUrl) iceServers.push({ urls: stunUrl });
    if (turnUrl) {
      iceServers.push({
        urls: turnUrl,
        username: import.meta.env.VITE_TURN_USERNAME,
        credential: import.meta.env.VITE_TURN_PASSWORD,
      });
    }
    const peer = new RTCPeerConnection({
      iceServers,
      iceTransportPolicy: turnUrl ? "relay" : "all",
    });
    peerRef.current = peer;

    peer.addTransceiver("video", { direction: "recvonly" });
    peer.addTransceiver("audio", { direction: "recvonly" });
    peer.addEventListener("track", (event) => {
      if (peerRef.current !== peer) return;
      const stream = event.streams[0] ?? new MediaStream([event.track]);
      if (event.track.kind === "video") setVideoStream(stream);
      if (event.track.kind === "audio") setAudioStream(stream);
    });
    peer.addEventListener("connectionstatechange", () => {
      if (peerRef.current !== peer) return;
      if (peer.connectionState === "connected") {
        clearDisconnectTimer();
        setConnectionState("connected");
      }
      if (peer.connectionState === "disconnected") {
        clearDisconnectTimer();
        disconnectTimerRef.current = window.setTimeout(() => {
          disconnectTimerRef.current = null;
          if (peer.connectionState === "disconnected" && peerRef.current === peer) {
            peerRef.current = null;
            peer.close();
            releaseAvatarSession(sessionIdRef.current);
            sessionIdRef.current = null;
            stopPlaybackEvents();
            setSessionId(null);
            setVideoStream(null);
            setAudioStream(null);
            setConnectionState("failed");
            setError("数字人连接已断开，请重新连接");
          }
        }, 5_000);
      }
      if (
        peer.connectionState === "failed" ||
        (peer.connectionState === "closed" && peerRef.current === peer)
      ) {
        clearDisconnectTimer();
        if (peerRef.current === peer) peerRef.current = null;
        peer.close();
        releaseAvatarSession(sessionIdRef.current);
        sessionIdRef.current = null;
        stopPlaybackEvents();
        setSessionId(null);
        setVideoStream(null);
        setAudioStream(null);
        setConnectionState("failed");
        setError("数字人连接失败，请重新连接");
      }
    });

    let allocatedSessionId: string | null = null;
    try {
      const offer = await peer.createOffer();
      await peer.setLocalDescription(offer);
      if (peer.iceGatheringState !== "complete") {
        await new Promise<void>((resolve) => {
          const timeout = window.setTimeout(() => {
            peer.removeEventListener("icegatheringstatechange", handleChange);
            resolve();
          }, 5_000);
          const handleChange = () => {
            if (peer.iceGatheringState === "complete") {
              window.clearTimeout(timeout);
              peer.removeEventListener("icegatheringstatechange", handleChange);
              resolve();
            }
          };
          peer.addEventListener("icegatheringstatechange", handleChange);
        });
      }

      if (peerRef.current !== peer) return false;
      const offerController = new AbortController();
      const offerTimeout = window.setTimeout(
        () => offerController.abort(),
        // Cold avatar allocation can exceed 15s after a service restart.
        // Keep the request bounded without cancelling healthy initialization.
        45_000,
      );
      let response: Response;
      try {
        response = await fetch(appPath("/avatar-api/offer"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            sdp: peer.localDescription?.sdp,
            type: peer.localDescription?.type,
            avatar: import.meta.env.VITE_AVATAR_ID ?? "ma_renda_dynamic",
          }),
          signal: offerController.signal,
        });
      } catch (cause) {
        if (offerController.signal.aborted) {
          throw new Error("数字人连接超时，请重试");
        }
        throw cause;
      } finally {
        window.clearTimeout(offerTimeout);
      }
      const answer = (await response.json()) as {
        sdp?: string;
        type?: RTCSdpType;
        sessionid?: string | number;
        msg?: string;
      };
      allocatedSessionId = answer.sessionid == null ? null : String(answer.sessionid);
      if (peerRef.current !== peer) {
        releaseAvatarSession(allocatedSessionId);
        return false;
      }
      if (!response.ok) {
        throw new Error(answer.msg ?? `HTTP ${response.status}`);
      }
      if (!answer.sdp || !answer.type) {
        throw new Error(answer.msg ?? "LiveTalking 未返回 SDP");
      }

      await peer.setRemoteDescription({ type: answer.type, sdp: answer.sdp });
      if (peerRef.current !== peer) {
        releaseAvatarSession(allocatedSessionId);
        return false;
      }
      const nextSessionId =
        answer.sessionid == null ? null : String(answer.sessionid);
      sessionIdRef.current = nextSessionId;
      setSessionId(nextSessionId);

      stopPlaybackEvents();
      const eventUrl = appUrl("/avatar-api/sse");
      if (nextSessionId) eventUrl.searchParams.set("sessionid", nextSessionId);
      const eventSource = new EventSource(eventUrl);
      eventSourceRef.current = eventSource;
      eventSource.onmessage = (event) => {
        if (eventSourceRef.current !== eventSource) return;
        const status = avatarPlaybackStatus(event.data);
        if (status === "start") {
          if (idleTimerRef.current !== null) {
            window.clearTimeout(idleTimerRef.current);
            idleTimerRef.current = null;
          }
          setPlaybackSpeaking(true);
        } else if (status === "end") {
          if (idleTimerRef.current !== null) {
            window.clearTimeout(idleTimerRef.current);
          }
          // Let the last generated frames drain before covering the video.
          idleTimerRef.current = window.setTimeout(() => {
            setPlaybackSpeaking(false);
            idleTimerRef.current = null;
          }, 160);
        }
      };
      return true;
    } catch (cause) {
      releaseAvatarSession(allocatedSessionId);
      if (peerRef.current !== peer) { peer.close(); return false; }
      clearDisconnectTimer();
      peerRef.current = null;
      peer.close();
      releaseAvatarSession(sessionIdRef.current);
      sessionIdRef.current = null;
      setConnectionState("failed");
      const message = cause instanceof Error ? cause.message : "数字人连接失败";
      setError(
        message.includes("Maximum session limit reached")
          ? "数字人正在被另一个页面使用，请关闭其他页面后重试"
          : message,
      );
      return false;
    }
  }, [clearDisconnectTimer, disconnect, stopPlaybackEvents]);

  const connect = useCallback(async (): Promise<boolean> => {
    if (modeRef.current === "vidu") {
      if (rtcHandleRef.current) return true;
      return connectVidu();
    }
    return connectLiveTalking();
  }, [connectLiveTalking, connectVidu]);

  const attachVideo = useCallback((container: HTMLElement | null) => {
    rtcContainerRef.current = container;
    if (container) rtcHandleRef.current?.attach(container);
    return () => {
      if (rtcContainerRef.current === container) rtcContainerRef.current = null;
    };
  }, []);

  const resume = useCallback(async () => {
    if (modeRef.current === "vidu") {
      await rtcHandleRef.current?.play();
    }
  }, []);

  useEffect(
    () => () => {
      stopPlaybackEvents();
      clearDisconnectTimer();
      const peer = peerRef.current;
      peerRef.current = null;
      peer?.close();
      if (modeRef.current !== "vidu") {
        releaseAvatarSession(sessionIdRef.current);
      }
      sessionIdRef.current = null;
      const handle = rtcHandleRef.current;
      rtcHandleRef.current = null;
      if (handle) void handle.disconnect().catch(() => undefined);
      const liveId = rtcLiveIdRef.current;
      rtcLiveIdRef.current = null;
      if (liveId) void deleteViduLive(liveId, true).catch(() => undefined);
    },
    [clearDisconnectTimer, stopPlaybackEvents],
  );

  return {
    mode,
    autoConnect,
    configured,
    connectionState,
    sessionId,
    videoStream,
    audioStream,
    videoReady,
    playbackSpeaking,
    error,
    connect,
    disconnect,
    attachVideo,
    getOutputElement,
    resume,
  };
}
