"""Vidu S3 Avatar component-version client.

The component version keeps ASR / LLM / TTS in this backend and only asks Vidu
to render the avatar.  Two links are involved:

* ``POST /live/s_avatar/component`` creates a live and, when ``managed_rtc`` is
  used, returns RTC credentials for the browser.
* ``wss://.../live/v1/external-lives/{live_id}/stream`` carries control JSON and
  raw 24 kHz mono s16le PCM binary frames.

The browser joins the managed RTC room itself (see ``frontend/src/rtc``) and
plays the rendered video and audio.  Only the backend talks to Vidu with the
API key, so ``client_secret`` never leaves the server.
"""

from __future__ import annotations

import asyncio
import base64
import json
import logging
import mimetypes
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit, urlunsplit

import httpx
import websockets
from websockets.exceptions import ConnectionClosed, InvalidStatus, WebSocketException

from app.core.config import Settings
from app.providers.pcm import resample_pcm16le

logger = logging.getLogger(__name__)

VIDU_SAMPLE_RATE = 24_000
VIDU_BYTES_PER_MS = 48
RETRYABLE_INIT_CODES = {"NOT_READY"}
SUPPORTED_RTC_PROVIDERS = {"artc", "trtc"}

TYPE_CONN_INIT = 1
TYPE_CONN_INIT_ACK = 2
TYPE_HANGUP = 5
TYPE_FORCE_HANGUP = 6
TYPE_INTERRUPT = 7
TYPE_INPUT_TEXT = 9
TYPE_OUTPUT_TEXT = 10


class ViduError(RuntimeError):
    """A failure that can be reported to the browser as-is."""

    def __init__(
        self,
        message: str,
        *,
        status: int | None = None,
        reason: str | None = None,
        trace_id: str | None = None,
    ) -> None:
        super().__init__(message)
        self.status = status
        self.reason = reason
        self.trace_id = trace_id


def image_file_data_uri(path_value: str) -> str:
    """Turn a local image into the base64 MIME URI accepted by Vidu."""
    path = Path(path_value).expanduser()
    if not path.is_absolute():
        path = Path.cwd() / path
    if not path.is_file():
        raise ViduError(f"Vidu 形象图不存在：{path}")
    data = path.read_bytes()
    if len(data) > 20 * 1024 * 1024:
        raise ViduError("Vidu 形象图超过 20MB，请压缩后重试")
    mime = mimetypes.guess_type(path.name)[0] or "image/jpeg"
    if mime not in {"image/png", "image/jpeg", "image/webp"}:
        raise ViduError("Vidu 形象图只支持 PNG / JPG / JPEG / WEBP")
    return f"data:{mime};base64," + base64.b64encode(data).decode("ascii")


@dataclass(slots=True)
class ViduRtcInfo:
    provider: str
    app_id: str
    channel_id: str
    user_id: str
    token: str
    expires_at: str = ""
    source: str = "managed"


@dataclass(slots=True)
class ViduLive:
    live_id: str
    model: str
    client_secret: str
    rtc: ViduRtcInfo
    created_at: float
    trace_id: str = ""
    resolution: str = ""
    ws: Any = None
    conn_id: str = field(default_factory=lambda: f"dh-{uuid.uuid4().hex[:12]}")
    seq: int = 0
    init_ok: bool = False
    closing: bool = False
    failed_reason: str | None = None
    play_deadline: float = 0.0

    def public_payload(self) -> dict[str, Any]:
        return {
            "sessionId": self.live_id,
            "liveId": self.live_id,
            "provider": self.rtc.provider,
            "appId": self.rtc.app_id,
            "channelId": self.rtc.channel_id,
            "userId": self.rtc.user_id,
            "token": self.rtc.token,
            "expiresAt": self.rtc.expires_at,
            "model": self.model,
            "resolution": self.resolution,
            "source": self.rtc.source,
        }


class ViduAvatarSession:
    """One Vidu component live plus its PCM feeder and control WebSocket."""

    def __init__(
        self,
        settings: Settings,
        live: ViduLive,
        *,
        chunk_ms: int | None = None,
    ) -> None:
        self._settings = settings
        self.live = live
        self._chunk_ms = max(20, min(500, chunk_ms or settings.vidu_audio_chunk_ms))
        self._chunk_bytes = VIDU_SAMPLE_RATE * 2 * self._chunk_ms // 1000
        self._send_lock = asyncio.Lock()
        self._queue: asyncio.Queue[tuple[str, bytes]] = asyncio.Queue()
        self._sender_task: asyncio.Task[None] | None = None
        self._listener_task: asyncio.Task[None] | None = None
        self._turn_id: str | None = None
        self._sending = False
        self._closed = False
        self._queued_bytes = 0
        self._dropped_bytes = 0

    # ---------------------------------------------------------------- connect

    @property
    def live_id(self) -> str:
        return self.live.live_id

    @property
    def ready(self) -> bool:
        return self.live.init_ok and not self._closed

    async def connect(self, timeout: float | None = None) -> None:
        timeout = timeout or self._settings.vidu_connect_timeout_seconds
        url = self._stream_url()
        headers = {"Authorization": f"Token {self._settings.vidu_api_key.strip()}"}
        deadline = asyncio.get_running_loop().time() + timeout
        proxy_setting = self._settings.vidu_ws_proxy.strip()
        proxy: str | None = (
            None if proxy_setting.lower() in ("", "direct") else proxy_setting
        )
        try:
            self.live.ws = await websockets.connect(
                url,
                additional_headers=headers,
                open_timeout=min(15.0, timeout),
                close_timeout=3,
                ping_interval=20,
                ping_timeout=20,
                max_size=16 * 1024 * 1024,
                proxy=proxy,
            )
        except InvalidStatus as exc:
            raise self._handshake_error(exc) from exc
        except (OSError, TimeoutError, WebSocketException) as exc:
            raise ViduError(f"连接 Vidu 流式信令失败：{exc}") from exc

        try:
            await self._init_connection(deadline)
        except ViduError:
            await self._close_socket()
            raise
        except (ConnectionClosed, OSError, TimeoutError) as exc:
            await self._close_socket()
            raise ViduError(f"Vidu 信令在初始化阶段断开：{exc}") from exc
        except BaseException:
            await self._close_socket()
            raise

        self.live.init_ok = True
        self._sender_task = asyncio.create_task(
            self._sender_loop(), name=f"vidu-sender-{self.live_id}"
        )
        self._listener_task = asyncio.create_task(
            self._listen_loop(), name=f"vidu-listener-{self.live_id}"
        )
        logger.info(
            "Vidu live ready: live_id=%s model=%s rtc=%s",
            self.live_id,
            self.live.model,
            self.live.rtc.provider,
        )

    def _stream_url(self) -> str:
        parsed = urlsplit(self._settings.vidu_api_base.strip() or "https://api.vidu.cn")
        scheme = "wss" if parsed.scheme == "https" else "ws"
        path = f"/live/v1/external-lives/{self.live_id}/stream"
        query = f"conn_id={self.live.conn_id}"
        return urlunsplit((scheme, parsed.netloc, path, query, ""))

    def _handshake_error(self, exc: InvalidStatus) -> ViduError:
        status = exc.response.status_code
        detail = ""
        try:
            payload = exc.response.json()
            detail = str(
                payload.get("message") or payload.get("reason") or ""
            ).strip()
        except Exception:  # noqa: BLE001 - response body may be empty
            detail = ""
        hints = {
            401: "Vidu 凭证无效或 client_secret 过期",
            403: "该 live 不属于当前 Vidu 账号",
            400: "live 不是组件版会话或已结束",
            409: "该 live 已存在活跃连接",
        }
        hint = hints.get(status, f"HTTP {status}")
        return ViduError(
            f"Vidu 信令握手失败：{hint}" + (f"（{detail}）" if detail else ""),
            status=status,
        )

    async def _init_connection(self, deadline: float) -> None:
        attempt = 0
        while True:
            attempt += 1
            await self._send_json(TYPE_CONN_INIT, {"conn_init": {"version": 1}})
            remaining = deadline - asyncio.get_running_loop().time()
            if remaining <= 0:
                raise ViduError("Vidu 数字人初始化超时，请稍后重试")
            try:
                ack = await asyncio.wait_for(
                    self._wait_init_ack(), timeout=min(8.0, remaining)
                )
            except TimeoutError:
                ack = None
            if ack is not None and ack.get("success") is True:
                return

            code = (ack or {}).get("error_code") or "ACK_TIMEOUT"
            message = (ack or {}).get("error_msg") or ""
            if code in RETRYABLE_INIT_CODES:
                delay = min(5.0, 1.5 + attempt * 0.5)
                logger.info(
                    "Vidu live %s not ready (attempt %s), retrying in %.1fs",
                    self.live_id,
                    attempt,
                    delay,
                )
                await asyncio.sleep(min(delay, max(0.0, deadline - asyncio.get_running_loop().time())))
                continue
            if code == "LIVE_ENDED":
                raise ViduError("Vidu 会话已结束，请重新连接数字人")
            raise ViduError(
                "Vidu 数字人初始化失败"
                + (f"：{message}" if message else f"（{code}）")
            )

    async def _wait_init_ack(self) -> dict[str, Any]:
        assert self.live.ws is not None
        while True:
            raw = await self.live.ws.recv()
            if isinstance(raw, bytes):
                continue
            try:
                message = json.loads(raw)
            except ValueError:
                continue
            if message.get("type") == TYPE_CONN_INIT_ACK:
                payload = message.get("payload") or {}
                ack = payload.get("conn_init_ack") or {}
                return {
                    "success": bool(ack.get("success")),
                    "error_code": str(ack.get("error_code") or ""),
                    "error_msg": str(ack.get("error_msg") or ""),
                }
            if message.get("type") == TYPE_FORCE_HANGUP:
                raise ViduError("Vidu 会话已被服务端结束，请重新连接")

    # ------------------------------------------------------------------ audio

    async def append(
        self, pcm: bytes, turn_id: str, sample_rate: int = VIDU_SAMPLE_RATE
    ) -> None:
        if not pcm:
            return
        if not self.ready:
            raise ViduError("Vidu 数字人尚未就绪")
        data = resample_pcm16le(pcm, sample_rate)
        if not data:
            return

        if turn_id != self._turn_id:
            had_pending = self._sending or not self._queue.empty()
            self._turn_id = turn_id
            if had_pending:
                await self.interrupt(clear_turn=False)
                self._turn_id = turn_id
        # Keep at most ~60s of queued audio so a runaway TTS cannot grow memory.
        if self._queued_bytes + len(data) > VIDU_SAMPLE_RATE * 2 * 60:
            self._dropped_bytes += len(data)
            logger.warning(
                "Vidu live %s audio queue full, dropping %s bytes",
                self.live_id,
                len(data),
            )
            return
        self._queued_bytes += len(data)
        self._queue.put_nowait((turn_id, data))

    async def send_text(self, text: str, turn_id: str | None = None) -> None:
        text = (text or "").strip()
        if not text or not self.ready:
            return
        try:
            await self._send_json(
                TYPE_OUTPUT_TEXT,
                {
                    "text_msg": {
                        "msg_id": f"reply-{(turn_id or self.live.live_id)[:24]}-{uuid.uuid4().hex[:6]}",
                        "content": text[:4000],
                        "timestamp": int(time.time() * 1000),
                    }
                },
            )
        except Exception:  # noqa: BLE001 - text is best effort
            logger.debug("Vidu output text failed", exc_info=True)

    async def interrupt(self, clear_turn: bool = True) -> None:
        if self._closed:
            return
        if clear_turn:
            self._turn_id = None
        self._drain_queue()
        self.live.play_deadline = 0.0
        try:
            await self._send_json(TYPE_INTERRUPT, {})
        except Exception:  # noqa: BLE001
            logger.debug("Vidu interrupt signal failed", exc_info=True)

    async def flush(self, timeout: float = 12.0) -> None:
        """Wait for queued PCM to be sent; does not end the Vidu session."""
        if self._closed:
            return
        deadline = asyncio.get_running_loop().time() + timeout
        while asyncio.get_running_loop().time() < deadline:
            if self._queue.empty() and not self._sending:
                return
            if self._turn_id is None:
                return
            await asyncio.sleep(0.03)

    # --------------------------------------------------------------- lifecycle

    async def close(self, reason: str = "client_hangup") -> None:
        if self._closed:
            return
        self._closed = True
        self.live.failed_reason = self.live.failed_reason or "Vidu 会话已结束"
        self._drain_queue()
        if self.live.ws is not None:
            try:
                await asyncio.wait_for(
                    self._send_json(
                        TYPE_HANGUP, {"hangup": {"hangup_reason": reason}}
                    ),
                    timeout=3.0,
                )
            except Exception:  # noqa: BLE001
                logger.debug("Vidu hangup signal failed", exc_info=True)
        await self._close_socket()
        for task in (self._sender_task, self._listener_task):
            if task is not None and not task.done():
                task.cancel()
        await asyncio.gather(
            *[task for task in (self._sender_task, self._listener_task) if task],
            return_exceptions=True,
        )
        self.live.init_ok = False
        logger.info("Vidu live closed: %s", self.live_id)

    async def _close_socket(self) -> None:
        socket = self.live.ws
        self.live.ws = None
        if socket is not None:
            try:
                await socket.close()
            except Exception:  # noqa: BLE001
                pass

    def _drain_queue(self) -> None:
        while True:
            try:
                self._queue.get_nowait()
            except asyncio.QueueEmpty:
                break
        self._queued_bytes = 0

    # ---------------------------------------------------------------- plumbing

    async def _send_json(self, message_type: int, payload: dict[str, Any]) -> None:
        async with self._send_lock:
            if self.live.ws is None:
                raise ViduError("Vidu 信令连接已关闭")
            self.live.seq += 1
            frame = {
                "type": message_type,
                "live_id": self.live.live_id,
                "conn_id": self.live.conn_id,
                "seq_id": self.live.seq,
                "payload": payload,
            }
            await asyncio.wait_for(
                self.live.ws.send(json.dumps(frame, ensure_ascii=False)),
                timeout=5.0,
            )

    async def _sender_loop(self) -> None:
        while True:
            turn_id, data = await self._queue.get()
            self._queued_bytes = max(0, self._queued_bytes - len(data))
            if self._closed or turn_id != self._turn_id:
                continue
            self._sending = True
            try:
                await self._send_paced(data, turn_id)
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001
                if not self._closed:
                    logger.warning("Vidu PCM sender failed", exc_info=True)
                    self.live.failed_reason = "Vidu 音频上行失败"
            finally:
                self._sending = False

    async def _send_paced(self, data: bytes, turn_id: str) -> None:
        loop = asyncio.get_running_loop()
        start = max(loop.time(), self.live.play_deadline)
        sent_ms = 0
        for offset in range(0, len(data), self._chunk_bytes):
            if self._closed or turn_id != self._turn_id:
                return
            piece = data[offset : offset + self._chunk_bytes]
            if len(piece) % 2:
                piece = piece[:-1]
            if not piece:
                continue
            async with self._send_lock:
                if self.live.ws is None:
                    raise ViduError("Vidu 信令连接已关闭")
                await asyncio.wait_for(self.live.ws.send(piece), timeout=5.0)
            sent_ms += len(piece) // VIDU_BYTES_PER_MS
            delay = start + sent_ms / 1000.0 - loop.time()
            if delay > 0:
                await asyncio.sleep(delay)
        self.live.play_deadline = max(start + sent_ms / 1000.0, loop.time())

    async def _listen_loop(self) -> None:
        socket = self.live.ws
        try:
            async for raw in socket:
                if isinstance(raw, bytes):
                    continue
                try:
                    message = json.loads(raw)
                except ValueError:
                    continue
                message_type = message.get("type")
                if message_type == TYPE_FORCE_HANGUP:
                    payload = message.get("payload") or {}
                    hangup = payload.get("hangup") or {}
                    reason = str(hangup.get("hangup_reason") or "unknown")
                    self.live.failed_reason = f"Vidu 会话被结束：{reason}"
                    logger.warning(
                        "Vidu live %s force hangup: %s", self.live_id, reason
                    )
                    return
                if message_type >= 100:
                    logger.info(
                        "Vidu live %s signal type=%s payload=%s",
                        self.live_id,
                        message_type,
                        message.get("payload"),
                    )
        except asyncio.CancelledError:
            raise
        except ConnectionClosed as exc:
            if not self._closed:
                logger.warning(
                    "Vidu live %s socket closed: code=%s reason=%s",
                    self.live_id,
                    exc.code,
                    exc.reason,
                )
                self.live.failed_reason = "Vidu 信令连接已断开"
        except Exception:  # noqa: BLE001
            if not self._closed:
                logger.exception("Vidu listener failed")
                self.live.failed_reason = "Vidu 信令连接异常"


class ViduAvatarRegistry:
    """Creates and owns Vidu lives for the process (single-worker deployment)."""

    def __init__(self, settings: Settings) -> None:
        self._settings = settings
        self._sessions: dict[str, ViduAvatarSession] = {}
        self._lock = asyncio.Lock()

    def get(self, live_id: str) -> ViduAvatarSession | None:
        return self._sessions.get(live_id)

    @property
    def active_count(self) -> int:
        return len(self._sessions)

    def configured(self) -> bool:
        return self._settings.vidu_configured

    def missing_settings(self) -> list[str]:
        missing: list[str] = []
        if not self._settings.vidu_api_key.strip():
            missing.append("VIDU_API_KEY")
        image_uri, avatar_id = self._settings.vidu_avatar_source()
        image_path = self._settings.vidu_image_path.strip()
        if not image_uri and not avatar_id and not image_path:
            if not self._settings.vidu_avatar_map.strip():
                missing.append("VIDU_IMAGE_URI/VIDU_AVATAR_ID/VIDU_IMAGE_PATH")
        elif not image_uri and not avatar_id and image_path:
            path = Path(image_path).expanduser()
            if not path.is_absolute():
                path = Path.cwd() / path
            if not path.is_file():
                missing.append(f"VIDU_IMAGE_PATH(文件不存在：{path.name})")
        return missing

    async def create(self, avatar_id: str | None = None) -> ViduAvatarSession:
        if not self.configured():
            raise ViduError(
                "后端尚未配置 Vidu：" + "、".join(self.missing_settings())
            )
        async with self._lock:
            # This deployment serves one digital human at a time.  Close leaked
            # or previous lives before opening a new one, otherwise Vidu answers
            # 429 "concurrent live limit".
            for stale_id, stale in list(self._sessions.items()):
                logger.info("Closing previous Vidu live %s", stale_id)
                await stale.close("replaced")
                self._sessions.pop(stale_id, None)

            live = await self._create_remote(avatar_id)
            session = ViduAvatarSession(self._settings, live)
            try:
                await session.connect()
            except BaseException:
                await session.close("init_failed")
                raise
            self._sessions[live.live_id] = session
            return session

    async def close(self, live_id: str) -> bool:
        session = self._sessions.pop(live_id, None)
        if session is None:
            return False
        await session.close("client_hangup")
        return True

    async def close_all(self) -> None:
        for live_id, session in list(self._sessions.items()):
            self._sessions.pop(live_id, None)
            await session.close("server_shutdown")

    async def reap_expired(self) -> None:
        max_age = max(60, self._settings.vidu_max_live_seconds)
        now = time.monotonic()
        for live_id, session in list(self._sessions.items()):
            if session.live.failed_reason or now - session.live.created_at > max_age:
                logger.info("Reaping Vidu live %s", live_id)
                self._sessions.pop(live_id, None)
                await session.close("timeout")

    async def _create_remote(self, avatar_id: str | None) -> ViduLive:
        image_uri, asset_id = self._settings.vidu_avatar_source(avatar_id)
        if not image_uri and not asset_id and self._settings.vidu_image_path.strip():
            image_uri = image_file_data_uri(self._settings.vidu_image_path)
        if not image_uri and not asset_id:
            raise ViduError(
                "未配置 Vidu 形象：请填写 VIDU_IMAGE_URI、VIDU_AVATAR_ID "
                "或 VIDU_IMAGE_PATH"
            )
        provider = self._settings.vidu_rtc_provider.strip().lower() or "artc"
        if provider not in SUPPORTED_RTC_PROVIDERS:
            raise ViduError(f"不支持的 Vidu RTC 供应商：{provider}")

        body: dict[str, Any] = {
            "model": self._settings.vidu_model.strip() or "vidu-s3",
            "resolution": self._settings.vidu_resolution.strip() or "720p",
            "managed_rtc": {
                "provider": provider,
                "enable_recording": bool(self._settings.vidu_enable_recording),
            },
        }
        if image_uri:
            body["image_uri"] = image_uri
        else:
            body["avatar_id"] = asset_id
        if self._settings.vidu_persona.strip():
            body["persona"] = self._settings.vidu_persona.strip()
        idle_timeout = int(self._settings.vidu_idle_timeout_seconds)
        if 10 <= idle_timeout <= 7200:
            body["idle_timeout_seconds"] = idle_timeout

        url = f"{self._settings.vidu_api_base.rstrip('/')}/live/s_avatar/component"
        headers = {
            "Authorization": f"Token {self._settings.vidu_api_key.strip()}",
            "Content-Type": "application/json",
        }
        try:
            async with httpx.AsyncClient(timeout=httpx.Timeout(60.0)) as client:
                response = await client.post(url, headers=headers, json=body)
        except httpx.HTTPError as exc:
            raise ViduError(f"请求 Vidu 创建会话失败：{exc}") from exc
        data = self._parse_response(response)
        live_payload = data.get("live") or {}
        live_id = str(live_payload.get("id") or "").strip()
        if not live_id:
            raise ViduError("Vidu 创建会话响应缺少 live.id", status=response.status_code)
        # S3 returns managed_rtc; older component responses may use rtc.
        rtc_payload = data.get("managed_rtc") or data.get("rtc")
        if not isinstance(rtc_payload, dict):
            raise ViduError(
                "Vidu 未返回托管 RTC 凭证，请确认使用了 managed_rtc"
            )
        rtc = ViduRtcInfo(
            provider=str(rtc_payload.get("provider") or provider),
            app_id=str(rtc_payload.get("app_id") or ""),
            channel_id=str(rtc_payload.get("channel_id") or ""),
            user_id=str(rtc_payload.get("user_id") or ""),
            token=str(rtc_payload.get("token") or ""),
            expires_at=str(rtc_payload.get("token_expire_at") or ""),
        )
        if not (rtc.app_id and rtc.channel_id and rtc.user_id and rtc.token):
            raise ViduError("Vidu 返回的托管 RTC 凭证不完整")
        model = str(live_payload.get("model") or body["model"])
        resolution = str(live_payload.get("resolution") or body["resolution"])
        logger.info(
            "Vidu live created: id=%s model=%s resolution=%s status=%s trace=%s rtc=%s",
            live_id,
            model,
            resolution,
            live_payload.get("status"),
            live_payload.get("trace_id"),
            rtc.provider,
        )
        return ViduLive(
            live_id=live_id,
            model=model,
            client_secret=str(data.get("client_secret") or ""),
            rtc=rtc,
            created_at=time.monotonic(),
            trace_id=str(live_payload.get("trace_id") or ""),
            resolution=resolution,
        )

    def _parse_response(self, response: httpx.Response) -> dict[str, Any]:
        if response.status_code < 400:
            try:
                payload = response.json()
            except ValueError as exc:
                raise ViduError("Vidu 返回了非 JSON 响应") from exc
            if not isinstance(payload, dict):
                raise ViduError("Vidu 返回了意外的响应结构")
            return payload

        reason = ""
        message = ""
        trace_id = ""
        try:
            body = response.json()
            if isinstance(body, dict):
                reason = str(body.get("reason") or "")
                message = str(body.get("message") or "")
                metadata = body.get("metadata") or {}
                if isinstance(metadata, dict):
                    trace_id = str(metadata.get("trace_id") or "")
        except ValueError:
            message = response.text[:300]
        hints = {
            400: "参数非法或余额不足",
            401: "API Key 无效",
            403: "无权使用该形象或直播",
            429: "同时进行的直播数已达上限",
            500: "Vidu 服务内部错误",
            503: "所选 RTC 供应商暂未开通",
        }
        hint = hints.get(response.status_code, f"HTTP {response.status_code}")
        detail = message or reason
        raise ViduError(
            f"Vidu 创建会话失败：{hint}" + (f"（{detail}）" if detail else ""),
            status=response.status_code,
            reason=reason or None,
            trace_id=trace_id or None,
        )


class ViduAudioSink:
    """Bridge-facing sink that follows the existing LiveTalking sink contract."""

    def __init__(self, registry: ViduAvatarRegistry) -> None:
        self._registry = registry
        self._session: ViduAvatarSession | None = None

    def attach(self, session_id: str) -> None:
        session = self._registry.get(session_id)
        if session is None:
            raise ViduError("数字人会话不存在或已结束，请重新连接")
        self._session = session
        logger.info("Vidu audio sink attached to live %s", session_id)

    @property
    def attached(self) -> bool:
        return self._session is not None and self._session.ready

    def _require(self) -> ViduAvatarSession:
        if self._session is None:
            raise ViduError("数字人尚未连接")
        if self._session.live.failed_reason:
            raise ViduError(self._session.live.failed_reason)
        return self._session

    async def append(
        self, pcm: bytes, turn_id: str, sample_rate: int = VIDU_SAMPLE_RATE
    ) -> None:
        await self._require().append(pcm, turn_id, sample_rate)

    async def send_text(self, text: str, turn_id: str | None = None) -> None:
        if self._session is not None:
            await self._session.send_text(text, turn_id)

    async def flush(self) -> None:
        if self._session is not None:
            await self._session.flush()

    async def interrupt(self) -> None:
        if self._session is not None:
            await self._session.interrupt()

    async def close(self) -> None:
        # The live lifecycle belongs to the avatar HTTP API, not the conversation
        # socket: a conversation reconnect must be able to reuse the same live.
        self._session = None



