import { useCallback, useEffect, useRef, useState } from "react";

import { ConsultationV2 } from "./components/ConsultationV2";
import { useAvatarSession } from "./hooks/useAvatarSession";
import { useConversationAccess } from "./hooks/useConversationAccess";
import { useConversation } from "./hooks/useConversation";
import { useWakeWord } from './hooks/useWakeWord';
import { currentPersona } from './personas';
import { wakePhraseFor } from './wakeText';

export default function App() {
  const access = useConversationAccess();
  const avatar = useAvatarSession(access.clientId);
  const conversation = useConversation(
    avatar.sessionId,
    avatar.connectionState === "connected",
    access.clientId,
  );
  const { acquire, release } = access;
  const { connect, disconnect } = avatar;
  const connectionGeneration = useRef(0);
  const connectPending = useRef(false);
  const pendingWakeText = useRef<string | null>(null);
  const [visible, setVisible] = useState(!document.hidden);
  const [mediaReady, setMediaReady] = useState(false);
  const [startPending, setStartPending] = useState(false);
  const { stopMicrophone } = conversation;

  // Vidu has no SSE "start/end" channel; its conversation state already tracks
  // whether the avatar is speaking.
  const playbackSpeaking =
    avatar.mode === "vidu"
      ? conversation.state === "speaking"
      : avatar.playbackSpeaking;
  const avatarView = { ...avatar, playbackSpeaking };

  const connectAvatar = useCallback(async () => {
    if (connectPending.current) return false;
    connectPending.current = true;
    try {
      const generation = ++connectionGeneration.current;
      if (!(await acquire())) return false;
      if (generation !== connectionGeneration.current || document.hidden) { await release(); return false; }
      if (!(await connect()) || generation !== connectionGeneration.current || document.hidden) {
        disconnect();
        await release();
        return false;
      }
      return true;
    } finally { connectPending.current = false; }
  }, [acquire, connect, disconnect, release]);

  const disconnectAvatar = useCallback(() => {
    connectionGeneration.current += 1;
    stopMicrophone();
    disconnect();
    void release();
  }, [disconnect, release, stopMicrophone]);

  const startConsultation = useCallback(async () => {
    pendingWakeText.current = wakePhraseFor(currentPersona().name);
    if (avatar.mode !== "vidu") {
      if (conversation.ready) {
        void conversation.wakeConversation(wakePhraseFor(currentPersona().name));
      }
      return;
    }
    setStartPending(true);
    if (avatar.connectionState !== "connected") {
      const connected = await connectAvatar();
      if (!connected) setStartPending(false);
    }
  }, [
    avatar.connectionState,
    avatar.mode,
    connectAvatar,
    conversation.ready,
    conversation.wakeConversation,
  ]);

  const handleWake = useCallback(async (text: string) => {
    if (avatar.mode !== "vidu") {
      await conversation.wakeConversation(text);
      return;
    }
    pendingWakeText.current = text;
    setStartPending(true);
    if (avatar.connectionState !== "connected") {
      const connected = await connectAvatar();
      if (!connected) {
        pendingWakeText.current = null;
        setStartPending(false);
      }
    }
  }, [avatar.connectionState, avatar.mode, connectAvatar, conversation.wakeConversation]);

  const endConsultation = useCallback(() => {
    conversation.endConversation();
    // Vidu bills per second, so hang up instead of keeping the live idle.
    if (avatar.mode === "vidu") disconnectAvatar();
  }, [avatar.mode, conversation.endConversation, disconnectAvatar]);

  const wake = useWakeWord(wakePhraseFor(currentPersona().name),
    visible && access.presenceReady && !conversation.active &&
    (avatar.mode === 'vidu' || (conversation.ready && mediaReady && avatar.connectionState === 'connected')), handleWake,
    access.clientId, conversation.inputDeviceId,
    avatar.mode === 'vidu' ? 'browser' : undefined);

  useEffect(() => {
    if (!avatar.autoConnect || !visible || !access.presenceReady ||
        (access.conversationActive && !access.ownsConversation) ||
        !['disconnected', 'failed'].includes(avatar.connectionState)) return;
    const timer = window.setInterval(() => { void connectAvatar(); }, 3000);
    void connectAvatar();
    return () => window.clearInterval(timer);
  }, [avatar.autoConnect, visible, access.presenceReady, access.conversationActive, access.ownsConversation, avatar.connectionState, connectAvatar]);

  useEffect(() => {
    if (!startPending) return;
    if (avatar.connectionState === 'connected' && conversation.ready && access.ownsConversation && pendingWakeText.current) {
      const text = pendingWakeText.current;
      pendingWakeText.current = null;
      setStartPending(false);
      void conversation.wakeConversation(text);
    }
  }, [startPending, avatar.connectionState, conversation.ready, access.ownsConversation, conversation.wakeConversation]);

  useEffect(() => {
    if (startPending && avatar.connectionState === 'failed') setStartPending(false);
  }, [startPending, avatar.connectionState]);

  useEffect(() => {
    const report = () => conversation.reportPlayback(playbackSpeaking);
    report();
    const timer = window.setInterval(report, 2000);
    return () => window.clearInterval(timer);
  }, [playbackSpeaking, conversation.reportPlayback]);

  useEffect(() => {
    const hide = () => { setVisible(!document.hidden); if (document.hidden) disconnectAvatar(); };
    window.addEventListener("pagehide", disconnectAvatar);
    document.addEventListener("visibilitychange", hide);
    return () => { window.removeEventListener("pagehide", disconnectAvatar); document.removeEventListener("visibilitychange", hide); };
  }, [disconnectAvatar]);

  useEffect(() => {
    if (avatar.connectionState === "failed" && access.ownsConversation) {
      void release();
    }
  }, [access.ownsConversation, avatar.connectionState, release]);

  useEffect(() => {
    if (access.ownsConversation && avatar.sessionId) {
      void access.bindAvatarSession(avatar.sessionId);
    }
  }, [access.bindAvatarSession, access.ownsConversation, avatar.sessionId]);

  useEffect(() => {
    if (
      access.presenceReady &&
      !access.ownsConversation &&
      avatar.connectionState !== "disconnected"
    ) {
      disconnect();
    }
  }, [
    access.ownsConversation,
    access.presenceReady,
    avatar.connectionState,
    disconnect,
  ]);

  return (
    <ConsultationV2
      avatar={avatarView}
      conversation={conversation}
      access={access}
      wake={wake}
      startPending={startPending}
      onStart={() => { void startConsultation(); }}
      onDisconnect={endConsultation}
      onMediaReady={setMediaReady}
    />
  );
}
