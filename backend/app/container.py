from dataclasses import dataclass

from app.core.config import get_settings
from app.providers.contracts import AvatarAudioSink
from app.providers.livetalking import LiveTalkingAudioSink
from app.providers.mock import MockAvatarEngine, MockLLMProvider, MockTTSProvider
from app.providers.vidu import ViduAudioSink, ViduAvatarRegistry
from app.services.conversation_access import ConversationAccessManager
from app.services.orchestrator import ConversationOrchestrator
from app.services.sessions import SessionManager


@dataclass(frozen=True)
class Container:
    orchestrator: ConversationOrchestrator
    sessions: SessionManager
    access: ConversationAccessManager
    vidu: ViduAvatarRegistry

    def create_avatar_sink(self) -> AvatarAudioSink:
        settings = get_settings()
        if settings.avatar_provider.strip().lower() == "vidu":
            return ViduAudioSink(self.vidu)
        return LiveTalkingAudioSink(settings)


def build_container() -> Container:
    settings = get_settings()
    avatar = MockAvatarEngine()
    orchestrator = ConversationOrchestrator(
        llm=MockLLMProvider(),
        tts=MockTTSProvider(),
        avatar=avatar,
    )
    return Container(
        orchestrator=orchestrator,
        sessions=SessionManager(avatar),
        access=ConversationAccessManager(),
        vidu=ViduAvatarRegistry(settings),
    )


container = build_container()
