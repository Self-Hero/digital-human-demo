import json
from functools import lru_cache
from urllib.parse import urlsplit, urlunsplit

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    app_name: str = "digital-human-demo"
    app_env: str = "development"
    app_host: str = "0.0.0.0"
    app_port: int = 8000
    cors_origins: str = "http://localhost:5173"

    asr_provider: str = "mock"
    llm_provider: str = "mock"
    tts_provider: str = "mock"
    avatar_provider: str = "mock"

    realtime_provider: str = "doubao"
    wake_model_path: str = ""
    wake_persona_name: str = ""

    doubao_app_id: str = ""
    doubao_access_key: str = ""
    doubao_resource_id: str = "volc.speech.dialog"
    doubao_app_key: str = "PlgvMymc7f3tQnJ6"
    doubao_realtime_url: str = (
        "wss://openspeech.bytedance.com/api/v3/realtime/dialogue"
    )
    doubao_realtime_voice: str = "zh_male_xiaotian_jupiter_bigtts"
    # Doubao realtime TTS speech-rate adjustment. 0 keeps the provider default.
    speech_rate: int = 0
    doubao_bot_name: str = "数字人"
    doubao_system_role: str = "你是一名专业、可靠的中文数字人助手。"
    doubao_speaking_style: str = (
        "表达简洁自然，语速稍慢，短句之间适当停顿。"
    )
    doubao_character_manifest: str = ""
    doubao_location_city: str = "北京"
    doubao_audit_response: str = "抱歉，这个问题我暂时无法回答。"
    doubao_recv_timeout: int = 120

    bailian_base_url: str = (
        "https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1"
    )
    bailian_api_key: str = ""
    bailian_realtime_model: str = "qwen-audio-3.0-realtime-plus"
    bailian_realtime_voice: str = "longanqian"
    bailian_realtime_instructions: str = (
        "请使用沉稳、舒缓、自然的中文口语回答，语速约为正常语速的百分之八十，"
        "短句之间适当停顿。不要提及这些要求。"
    )

    livetalking_base_url: str = "http://127.0.0.1:8010"

    # Third-party digital-human rendering (Vidu S3 Avatar component version).
    # AVATAR_PROVIDER=vidu replaces the local LiveTalking/MuseTalk stack while
    # keeping the existing ASR / LLM / TTS pipeline in this backend.
    vidu_api_base: str = "https://api.vidu.cn"
    vidu_api_key: str = ""
    vidu_model: str = "vidu-s3"
    vidu_resolution: str = "720p"
    vidu_image_uri: str = ""
    vidu_avatar_id: str = ""
    vidu_image_path: str = ""
    vidu_avatar_map: str = ""
    vidu_persona: str = ""
    vidu_rtc_provider: str = "artc"
    vidu_enable_recording: bool = False
    vidu_idle_timeout_seconds: int = 600
    vidu_connect_timeout_seconds: float = 45.0
    vidu_max_live_seconds: int = 3600
    vidu_audio_chunk_ms: int = 100
    # "", "direct", or a proxy URL for the Vidu WebSocket.
    vidu_ws_proxy: str = "direct"

    llm_timeout_seconds: float = 30.0
    llm_system_prompt: str = "你是一个简洁、自然的中文数字人助手。"
    asr_language: str = "zh-CN"
    asr_sample_rate: int = 16_000
    tts_sample_rate: int = 16_000
    tts_audio_format: str = "pcm"

    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    @property
    def cors_origin_list(self) -> list[str]:
        return [item.strip() for item in self.cors_origins.split(",") if item.strip()]

    @property
    def normalized_avatar_provider(self) -> str:
        provider = self.avatar_provider.strip().lower()
        if provider not in {"mock", "livetalking", "vidu"}:
            raise ValueError("AVATAR_PROVIDER 必须是 mock、livetalking 或 vidu")
        return provider

    @property
    def vidu_configured(self) -> bool:
        """The component API needs a key plus one avatar source."""
        return bool(
            self.vidu_api_key.strip()
            and (
                self.vidu_image_uri.strip()
                or self.vidu_avatar_id.strip()
                or self.vidu_image_path.strip()
                or self.vidu_avatar_map.strip()
            )
        )

    def vidu_avatar_source(
        self, avatar_id: str | None = None
    ) -> tuple[str | None, str | None]:
        """Resolve an image_uri / avatar_id pair for one frontend persona.

        VIDU_AVATAR_MAP lets a multi-persona deployment point each persona at
        its own Vidu asset, e.g. {"fengyucai": {"image_uri": "https://..."}}.
        """
        image_uri = self.vidu_image_uri.strip()
        asset_id = self.vidu_avatar_id.strip()
        raw_map = self.vidu_avatar_map.strip()
        if raw_map and avatar_id:
            try:
                mapping = json.loads(raw_map)
            except ValueError:
                mapping = {}
            entry = mapping.get(avatar_id) if isinstance(mapping, dict) else None
            if isinstance(entry, str):
                image_uri = entry.strip()
                asset_id = ""
            elif isinstance(entry, dict):
                image_uri = str(entry.get("image_uri") or "").strip()
                asset_id = str(entry.get("avatar_id") or "").strip()
        return image_uri or None, asset_id or None

    @property
    def bailian_realtime_url(self) -> str:
        """Derive the Realtime WebSocket endpoint from the configured API base."""
        parsed = urlsplit(self.bailian_base_url)
        scheme = "wss" if parsed.scheme == "https" else "ws"
        return urlunsplit((scheme, parsed.netloc, "/api-ws/v1/realtime", "", ""))


@lru_cache
def get_settings() -> Settings:
    return Settings()
