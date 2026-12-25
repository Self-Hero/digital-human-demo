import { useCallback, useEffect, useRef, useState } from "react";

import { ConsultationV2 } from "./components/ConsultationV2";
import { useAvatarSession } from "./hooks/useAvatarSession";
import { useConversationAccess } from "./hooks/useConversationAccess";
import { useConversation } from "./hooks/useConversation";
import { useWakeWord } from './hooks/useWakeWord';
import { currentPersona } from './personas';
import { wakePhraseFor } from './wakeText';

export default function App() {
  const avatar = useAvatarSession();
  const access = useConversationAccess();
  const conversation = useConversation(
    avatar.sessionId,
    avatar.connectionState === "connected",
    access.clientId,
  );
  const { acquire, release } = access;
  const { connect, disconnect } = avatar;
  const connectionGeneration = useRef(0);
  const connectPending = useRef(false);
  const [visible, setVisible] = useState(!document.hidden);
  const [mediaReady, setMediaReady] = useState(false);
  const { stopMicrophone } = conversation;

  const connectAvatar = useCallback(async () => {
    if (connectPending.current) return;
    connectPending.current = true;
    try {
      const generation = ++connectionGeneration.current;
      if (!(await acquire())) return;
      if (generation !== connectionGeneration.current || document.hidden) { await release(); return; }
      if (!(await connect()) || generation !== connectionGeneration.current || document.hidden) {
        disconnect();
        await release();
      }
    } finally { connectPending.current = false; }
  }, [acquire, connect, disconnect, release]);

  const disconnectAvatar = useCallback(() => {
    connectionGeneration.current += 1;
    stopMicrophone();
    disconnect();
    void release();
  }, [disconnect, release, stopMicrophone]);

  const wake = useWakeWord(wakePhraseFor(currentPersona().name),
    visible && access.presenceReady && access.ownsConversation &&
    !conversation.active && mediaReady && avatar.connectionState === 'connected', conversation.wakeConversation,
    access.clientId, conversation.inputDeviceId, conversation.selectInputDevice);

  useEffect(() => {
    if (!visible || !access.presenceReady ||
        (access.conversationActive && !access.ownsConversation) ||
        !['disconnected', 'failed'].includes(avatar.connectionState)) return;
    const timer = window.setInterval(() => { void connectAvatar(); }, 3000);
    void connectAvatar();
    return () => window.clearInterval(timer);
  }, [visible, access.presenceReady, access.conversationActive, access.ownsConversation, avatar.connectionState, connectAvatar]);

  useEffect(() => {
    const report = () => conversation.reportPlayback(avatar.playbackSpeaking);
    report();
    const timer = window.setInterval(report, 2000);
    return () => window.clearInterval(timer);
  }, [avatar.playbackSpeaking, conversation.reportPlayback]);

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
    <ConsultationV2 avatar={avatar} conversation={conversation} access={access}
      wake={wake} onDisconnect={conversation.endConversation} onMediaReady={setMediaReady} />
  );
}
