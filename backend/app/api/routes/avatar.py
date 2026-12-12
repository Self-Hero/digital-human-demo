import logging
import re

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel

from app.container import container
from app.core.config import get_settings
from app.providers.vidu import ViduError

router = APIRouter(prefix="/avatar", tags=["avatar"])
logger = logging.getLogger(__name__)

LIVE_ID_PATTERN = re.compile(r"^[A-Za-z0-9-]{1,64}$")
AVATAR_ID_PATTERN = re.compile(r"^[A-Za-z0-9_-]{0,64}$")
CLIENT_ID_PATTERN = re.compile(r"^[A-Za-z0-9-]{8,64}$")


class ViduLiveCreateRequest(BaseModel):
    clientId: str
    avatarId: str | None = None


@router.get("/config")
async def avatar_config() -> dict[str, object]:
    settings = get_settings()
    provider = settings.normalized_avatar_provider
    if provider == "vidu":
        missing = container.vidu.missing_settings()
        return {
            "mode": "vidu",
            "provider": "vidu",
            "autoConnect": False,
            "configured": not missing,
            "missingSettings": missing,
            "model": settings.vidu_model,
            "rtcProvider": settings.vidu_rtc_provider,
            "resolution": settings.vidu_resolution,
        }
    return {
        "mode": "livetalking",
        "provider": provider or "livetalking",
        "autoConnect": True,
        "configured": True,
        "missingSettings": [],
    }


@router.post("/lives", status_code=status.HTTP_201_CREATED)
async def create_vidu_live(request: ViduLiveCreateRequest) -> dict[str, object]:
    settings = get_settings()
    if settings.normalized_avatar_provider != "vidu":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="当前后端未启用 Vidu 数字人（AVATAR_PROVIDER!=vidu）",
        )
    if not CLIENT_ID_PATTERN.fullmatch(request.clientId):
        raise HTTPException(status_code=400, detail="Invalid client id")
    snapshot = await container.access.snapshot(request.clientId)
    if not snapshot.owns_conversation:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="请先获取对话席位，再连接数字人",
        )
    missing = container.vidu.missing_settings()
    if missing:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="后端尚未配置 Vidu：" + "、".join(missing),
        )
    avatar_id = (request.avatarId or "").strip() if request else ""
    if avatar_id and not AVATAR_ID_PATTERN.fullmatch(avatar_id):
        raise HTTPException(status_code=400, detail="Invalid avatar id")
    try:
        session = await container.vidu.create(avatar_id or None)
    except ViduError as exc:
        logger.warning("Vidu live creation failed: %s", exc)
        status_code = (
            status.HTTP_503_SERVICE_UNAVAILABLE
            if exc.status in (401, 403, 503)
            else status.HTTP_502_BAD_GATEWAY
        )
        raise HTTPException(status_code=status_code, detail=str(exc)) from exc
    except Exception as exc:  # noqa: BLE001
        logger.exception("Unexpected Vidu live creation failure")
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"连接 Vidu 数字人失败：{exc}",
        ) from exc
    # Bind immediately so a browser closing between create and the realtime
    # socket cannot leave the paid live unrelated to the conversation seat.
    await container.access.bind_avatar_session(request.clientId, session.live.live_id)
    return session.live.public_payload()


@router.delete("/lives/{live_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_vidu_live(live_id: str) -> None:
    if not LIVE_ID_PATTERN.fullmatch(live_id):
        raise HTTPException(status_code=400, detail="Invalid live id")
    if not await container.vidu.close(live_id):
        raise HTTPException(status_code=404, detail="Live not found")


@router.get("/lives/{live_id}")
async def get_vidu_live(live_id: str) -> dict[str, object]:
    if not LIVE_ID_PATTERN.fullmatch(live_id):
        raise HTTPException(status_code=400, detail="Invalid live id")
    session = container.vidu.get(live_id)
    if session is None:
        raise HTTPException(status_code=404, detail="Live not found")
    return {
        "liveId": live_id,
        "ready": session.ready,
        "model": session.live.model,
        "rtcProvider": session.live.rtc.provider,
        "failedReason": session.live.failed_reason,
    }
