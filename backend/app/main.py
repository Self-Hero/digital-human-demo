from contextlib import asynccontextmanager
import asyncio
import logging

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.routes.access import router as access_router
from app.api.routes.avatar import router as avatar_router
from app.api.routes.health import router as health_router
from app.api.routes.sessions import router as sessions_router
from app.api.routes.wake import router as wake_router
from app.container import container
from app.core.config import get_settings


@asynccontextmanager
async def lifespan(_: FastAPI):
    async def reap_unconnected():
        while True:
            await asyncio.sleep(15)
            try:
                await container.sessions.expire_unconnected()
            except Exception:
                logging.getLogger(__name__).exception("Unconnected session cleanup failed")

    async def reap_vidu_lives():
        while True:
            await asyncio.sleep(30)
            try:
                await container.vidu.reap_expired()
            except Exception:
                logging.getLogger(__name__).exception("Vidu live cleanup failed")

    reaper = asyncio.create_task(reap_unconnected())
    vidu_reaper = asyncio.create_task(reap_vidu_lives())
    try:
        yield
    finally:
        for task in (reaper, vidu_reaper):
            task.cancel()
        await asyncio.gather(reaper, vidu_reaper, return_exceptions=True)
        await container.sessions.close_all()
        await container.vidu.close_all()


settings = get_settings()
app = FastAPI(title=settings.app_name, version="0.1.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.include_router(health_router, prefix="/api/v1")
app.include_router(access_router, prefix="/api/v1")
app.include_router(avatar_router, prefix="/api/v1")
app.include_router(sessions_router, prefix="/api/v1")
app.include_router(wake_router, prefix="/api/v1")


@app.get("/")
async def root() -> dict[str, str]:
    return {"name": settings.app_name, "docs": "/docs"}
