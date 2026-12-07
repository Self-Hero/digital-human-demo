import { useCallback, useEffect, useRef } from "react";

import { ConsultationV2 } from "./components/ConsultationV2";
import { useAvatarSession } from "./hooks/useAvatarSession";
import { useConversationAccess } from "./hooks/useConversationAccess";
import { useConversation } from "./hooks/useConversation";
import { useWakeWord } from './hooks/useWakeWord';
import { currentPersona } from './personas';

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

  const wake = useWakeWord(`${currentPersona().name}院士您好`,
    access.presenceReady && !access.conversationActive && !access.requestPending &&
    ['disconnected', 'failed'].includes(avatar.connectionState), connectAvatar);

  useEffect(() => {
    if (avatar.connectionState !== 'connected') return;
    const timer = window.setInterval(() => {
      if (Date.now() - conversation.lastUserVoiceAt.current < 60000) return;
      if (conversation.userSpeaking.current || avatar.playbackSpeaking ||
          ['thinking', 'speaking'].includes(conversation.state)) return;
      disconnectAvatar();
    }, 1000);
    return () => window.clearInterval(timer);
  }, [avatar.connectionState, avatar.playbackSpeaking, conversation.state, disconnectAvatar]);

  useEffect(() => {
    const hide = () => { if (document.hidden) disconnectAvatar(); };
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
      wake={wake} onDisconnect={disconnectAvatar} />
  );
}
