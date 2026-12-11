import { useCallback, useEffect, useRef, useState } from "react";

import { ConsultationV2 } from "./components/ConsultationV2";
import { useAvatarSession } from "./hooks/useAvatarSession";
import { useConversationAccess } from "./hooks/useConversationAccess";
import { useConversation } from "./hooks/useConversation";
import { useWakeWord } from './hooks/useWakeWord';
import { currentPersona } from './personas';
import { wakePhraseFor } from './wakeText';
import { appUrl } from './appPath';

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
  const [avatarMode, setAvatarMode] = useState<'local' | 'vidu' | null>(null);
  const pendingWake = useRef<string | null>(null);
  const { stopMicrophone } = conversation;

  useEffect(() => {
    let disposed = false;
    fetch(appUrl('/api/v1/avatar/config'))
      .then(response => response.ok ? response.json() : null)
      .then(config => {
        if (!disposed && config?.provider === 'vidu') setAvatarMode('vidu');
      })
      .catch(() => undefined);
    return () => { disposed = true; };
  }, []);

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

  const beginConversation = useCallback(async (text: string) => {
    pendingWake.current = text;
    if (avatarMode === 'vidu' && avatar.connectionState === 'connected' && conversation.ready) {
      pendingWake.current = null;
      await conversation.wakeConversation(text);
      return;
    }
    await connectAvatar();
  }, [avatar.connectionState, avatarMode, connectAvatar, conversation.ready, conversation.wakeConversation]);

  const endConversation = useCallback(() => {
    conversation.endConversation();
    if (avatarMode === 'vidu') disconnectAvatar();
  }, [avatarMode, conversation.endConversation, disconnectAvatar]);

  const wasConversing = useRef(false);
  useEffect(() => {
    if (avatarMode !== 'vidu') return;
    if (conversation.active) wasConversing.current = true;
    else if (wasConversing.current) {
      wasConversing.current = false;
      disconnectAvatar();
    }
  }, [avatarMode, conversation.active, disconnectAvatar]);

  useEffect(() => {
    if (avatarMode !== 'vidu' || !pendingWake.current || !conversation.ready || !access.ownsConversation) return;
    const text = pendingWake.current;
    pendingWake.current = null;
    void conversation.wakeConversation(text);
  }, [access.ownsConversation, avatarMode, conversation.ready, conversation.wakeConversation]);

  const wakeEnabled = avatarMode === 'vidu'
    ? visible && access.presenceReady && !conversation.active && !(access.conversationActive && !access.ownsConversation)
    : avatarMode === 'local' && visible && access.presenceReady && access.ownsConversation && conversation.ready &&
      !conversation.active && mediaReady && avatar.connectionState === 'connected';
  const wake = useWakeWord(wakePhraseFor(currentPersona().name), wakeEnabled, beginConversation,
    access.clientId, conversation.inputDeviceId, avatarMode === 'vidu' ? 'browser' : undefined);

  useEffect(() => {
    if (!avatarMode || avatarMode === 'vidu' || !visible || !access.presenceReady ||
        (access.conversationActive && !access.ownsConversation) ||
        !['disconnected', 'failed'].includes(avatar.connectionState)) return;
    const timer = window.setInterval(() => { void connectAvatar(); }, 3000);
    void connectAvatar();
    return () => window.clearInterval(timer);
  }, [avatarMode, visible, access.presenceReady, access.conversationActive, access.ownsConversation, avatar.connectionState, connectAvatar]);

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
      wake={wake} onDisconnect={endConversation} onMediaReady={setMediaReady}
      onStartConversation={beginConversation} avatarMode={avatarMode ?? 'local'} />
  );
}
