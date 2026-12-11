# 接入 Vidu S3 组件版数字人

本文说明如何在保留现有 **ASR / LLM / TTS / 前端** 的前提下，把本地
LiveTalking + MuseTalk 画面替换为 Vidu 云端的 **S3 Avatar 组件版**。

官方文档：

- 整体介绍：<https://platform.vidu.cn/vidu-stream/doc/s3-avatar/component/introduction>
- 创建会话：<https://platform.vidu.cn/vidu-stream/doc/s3-avatar/component/steps/create>
- 控制连接：<https://platform.vidu.cn/vidu-stream/doc/s3-avatar/component/steps/connect>
- 发送音频：<https://platform.vidu.cn/vidu-stream/doc/s3-avatar/component/steps/send>
- 结束会话：<https://platform.vidu.cn/vidu-stream/doc/s3-avatar/component/steps/end>

## 1. 组件版与本地部署的关系

组件版只负责“把回复音频渲染成数字人画面并推进 RTC 房间”。语音识别、对话、
语音合成都仍然由本仓库的后端完成：

```text
浏览器麦克风
   │ 16 kHz PCM
   ▼
FastAPI 对话桥（豆包 / 百炼 Realtime，或你自己的 ASR+LLM+TTS）
   │ 24 kHz mono s16le PCM + 回复文本
   ▼
Vidu 组件版 WebSocket  ──►  Vidu 云端渲染口型/表情
                              │
                              ▼
                   平台托管 RTC 房间（trtc / artc）
                              │
                              ▼
                    浏览器 RTC SDK 播放画面和声音
```

因此：

- 不再需要 GPU、LiveTalking、MuseTalk、TURN；
- `AVATAR_PROVIDER=vidu` 时，前端从 `/api/v1/avatar/config` 读到 `mode=vidu`，
  改为“按需创建 Vidu 会话 + 加入托管 RTC”；
- `AVATAR_PROVIDER=livetalking`（默认）时，原有 WebRTC 流程完全不变。

> 只实现了 S3 组件版（`model=vidu-s3`，`managed_rtc`）。S2 的旧
> `/live/v1/external-lives` + 自备 RTC 流程不在此实现内。

## 2. 配置

后端 `backend/.env`：

```env
AVATAR_PROVIDER=vidu

VIDU_API_KEY=vda_xxx
VIDU_API_BASE=https://api.vidu.cn
VIDU_MODEL=vidu-s3
VIDU_RESOLUTION=720p

# 三选一：公网图 / 本地图片 / 已处理完成的 Vidu 形象资产 ID
VIDU_IMAGE_URI=https://example.com/avatar.jpg
VIDU_AVATAR_ID=
# 本地开发最方便：后端会把图片读成 base64 data URI 再发给 Vidu
# VIDU_IMAGE_PATH=assets/avatar.jpg

# 可选的人设提示词，用于指导表情和动作
VIDU_PERSONA=你是一名专业、自然的中文数字人讲解员。

# 托管 RTC：artc（阿里云，Vidu 默认且一定可用）或 trtc（腾讯）
VIDU_RTC_PROVIDER=artc
VIDU_ENABLE_RECORDING=false

# 计费保护：空闲/超时自动结束
VIDU_IDLE_TIMEOUT_SECONDS=600
VIDU_MAX_LIVE_SECONDS=3600
VIDU_CONNECT_TIMEOUT_SECONDS=45
# 忽略系统代理直连；如公司网络必须走代理，填 http://host:port
VIDU_WS_PROXY=direct
```

> Vidu 组件版需要**一张单人正脸图**（或控制台里已处理完成的形象资产），不能直接
> 使用 LiveTalking 的待机视频。本地调试可以直接用 `VIDU_IMAGE_PATH` 指向图片文件，
> 后端会转成 base64 data URI；也可以填公网 URL 或 Vidu 控制台里的形象 ID。

多人物部署可以按前端 `VITE_AVATAR_ID` 映射不同形象：

```env
VIDU_AVATAR_MAP={"fengyucai":{"image_uri":"https://example.com/fyc.jpg"},"panyuan":{"avatar_id":"1000123"}}
```

没有映射到的人物会回退到 `VIDU_IMAGE_URI` / `VIDU_AVATAR_ID`。

前端 `frontend/.env` 一般不需要改；Vidu 模式建议保持
`VITE_AVATAR_IDLE_IMAGE=`（空），否则待机图会在不说话时盖住云端实时画面。
如需私有化 SDK 地址：

```env
VITE_TRTC_SDK_URL=https://web.sdk.qcloud.com/trtc/webrtc/v5/dist/trtc.js
VITE_ALIRTC_SDK_URL=https://g.alicdn.com/apsara-media-box/imp-web-rtc/7.1.9/aliyun-rtc-sdk.js
```

## 3. 后端接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/v1/avatar/config` | 前端读取模式、是否配置完整、RTC 供应商 |
| POST | `/api/v1/avatar/lives` | 创建 Vidu live（需先持有对话席位）、等待 `conn_init_ack`、返回 RTC 入会凭证 |
| DELETE | `/api/v1/avatar/lives/{live_id}` | 发送挂断并释放本地连接 |
| GET | `/api/v1/avatar/lives/{live_id}` | 查询当前进程内的会话状态 |

请求体必须带当前页面的 `clientId`（与 presence/席位使用同一个 UUID），后端会校验它
已经持有对话席位，避免公开页面绕过席位反复创建付费会话：

```json
{"clientId": "b0d7...-uuid", "avatarId": "fengyucai"}
```

`POST /avatar/lives` 返回：

```json
{
  "sessionId": "1234567890",
  "liveId": "1234567890",
  "provider": "trtc",
  "appId": "1400000000",
  "channelId": "channel-xxx",
  "userId": "user-xxx",
  "token": "<RTC 凭证>",
  "expiresAt": "1999999999",
  "model": "vidu-s3",
  "source": "managed"
}
```

- `client_secret`、`VIDU_API_KEY` **不会**返回给浏览器；
- 浏览器只拿 RTC 凭证，用于加入平台托管房间；
- 音频上行仍在后端：对话桥把 PCM 写入 Vidu 的 `/live/v1/external-lives/{live_id}/stream`。

## 4. 前端行为

1. 页面加载后先请求 `/avatar/config`；
2. `mode=vidu` 时**不自动连接**，避免一打开页面就按秒计费；
3. 点击“开始实时咨询”后：
   - 申请对话席位；
   - `POST /avatar/lives`（Vidu 冷启动通常 5～15 秒）；
   - 用返回的凭证加载 TRTC / AliRTC Web SDK 入会，渲染远端画面；
   - 对话 WebSocket 连上后把 `liveId` 作为 `avatar.session.attach` 发给后端；
4. 对话结束、页面隐藏或关闭时，前端调用 `DELETE /avatar/lives/{id}` 挂断；
5. 数字人“正在说话”状态由 `session.state=speaking` 推导（组件版没有 LiveTalking 的 SSE）。

`ATTACH` 之后，后端把回复音频按 48 字节/毫秒的节奏写入 Vidu。音频在
`backend/app/providers/pcm.py` 统一转换为 24 kHz 单声道 s16le，因此 TTS 即使输出
16 kHz 也能直接接入。

## 5. 接入自己的 TTS / 对话链路

现有两条链路已经自动适配：

- 豆包旧版 Realtime：`DoubaoRealtimeBridge`，事件 350 的句子文本会作为 type=10 发送；
- 百炼 Realtime：`BailianRealtimeBridge`，`response.audio_transcript.done` 发送 type=10。

如果你使用独立的 ASR → LLM → TTS 编码，只需要拿到 `AvatarAudioSink`：

```python
from app.container import container

sink = container.create_avatar_sink()   # ViduAudioSink 或 LiveTalkingAudioSink
sink.attach(live_id)                    # live_id 来自 /avatar/lives

async for chunk in tts.synthesize(text):
    await sink.append(chunk.pcm, turn_id, chunk.sample_rate)
    # 可选：await sink.send_text(句子, turn_id)

await sink.flush()
```

- `append()` 内部会重采样到 24 kHz、按实时节奏发送；
- `interrupt()` 发送 type=7 并清空未发送音频；
- `close()` 只解绑，不结束 Vidu 会话；会话生命周期归 `/avatar/lives` 管。

## 6. 本地运行与验证

### 6.0 本地双进程

```powershell
# 终端 1
cd backend
uv sync
uv run uvicorn app.main:app --host 127.0.0.1 --port 8001

# 终端 2
cd frontend
npm install
npm run dev
```

打开 <http://localhost:5173>。Vite 会把 `/api` 代理到 `127.0.0.1:8001`。
Vidu 模式不需要 GPU、不需要启动 LiveTalking。

本地图片放到 `backend/assets/avatar.jpg`，`backend/.env` 设置：

```env
AVATAR_PROVIDER=vidu
VIDU_API_KEY=vda_xxx
VIDU_IMAGE_PATH=assets/avatar.jpg
```

待机素材放到 `frontend/public/avatar-idle.mp4` 和 `avatar-poster.jpg`；
不放置也能启动，只是大厅没有待机视频/海报。

只用图片待机（不要本地待机视频）时：

```env
VITE_AVATAR_IDLE_VIDEO=
VITE_AVATAR_POSTER=/avatar-poster.jpg
VITE_AVATAR_IDLE_IMAGE=
```

`VITE_AVATAR_IDLE_VIDEO` 为空时不再渲染待机视频，连接前显示 poster；
连接后显示 Vidu 实时画面。

### 6.1 后端连通性

```powershell
cd backend
uv run python scripts/probe_vidu_component.py
```

期望输出 `live ready in ... ms`，然后发送一段测试音并正常挂断。若失败：

| 错误 | 处理 |
|---|---|
| `缺少配置：VIDU_API_KEY` | 填 `.env` 并重启后端 |
| 401 / `API Key 无效` | 检查 key 是否属于 `api.vidu.cn` 环境 |
| 400 `参数非法或余额不足` | 检查形象图、分辨率；Vidu 创建门槛余额 |
| 429 `同时进行的直播数已达上限` | 结束其他 live，或等待上一条释放 |
| 503 `所选 RTC 供应商暂未开通` | 改用 `VIDU_RTC_PROVIDER=trtc` 或 `artc` |
| `NOT_READY` 持续 | 形象处理未完成；换 `avatar_id`/等待后重试 |
| `Vidu 信令握手失败 409` | 同一 live 已有活跃连接，重启后端或等待释放 |

### 6.2 浏览器联调

1. 后端 `AVATAR_PROVIDER=vidu`，前端 `npm run dev`；
2. 打开页面，点击“开始实时咨询”；
3. 首次会等待 5～15 秒，随后出现数字人画面；
4. 允许麦克风，说话验证：打断、字幕、口型同步；
5. 点击“立即结束”后确认后端日志出现 `Vidu live closed`。

## 7. 画质、细节与“太光滑”

Vidu S3 是生成式实时视频模型，不是把原图逐像素贴到视频上。它会重建人脸、
皮肤和衣物细节，因此和原图不会是 1:1。影响细节的主要因素：

1. **人脸在画面中的像素大小**。9:16 全身像在 720p 下，脸可能只有 60～80 px，
   模型只能“猜”，看起来就会光滑；半身/头像裁切能让人脸占更多像素。
2. **输出分辨率**。组件版支持 `720p`、`1080p`、`2k`；同一张图用 1080p/2k
   会保留更多结构细节，但码率和延迟也更高。
3. **素材本身**。原图如果是全身站姿、脸部占比很小，即使 2K 也有限；建议用
   半身或胸像图。

当前仓库没有“关闭美颜/保留皮肤纹理”的组件版参数；文档里也没有这个开关。
如果业务要求“和原视频完全一致”的皮肤纹理、痣、皱纹、衣物褶皱，Vidu 不适合，
应继续用本地 LiveTalking + MuseTalk（它直接使用原视频/原图，不做生成式重建）。

推荐组合：

| 目标 | 配置 |
|---|---|
| 全身展示 | `mxq.png` + `1080p` 或 `2k`，接受脸部较小 |
| 半身讲解（推荐） | `mxq_half.png` + `1080p` |
| 最大人脸细节 | `mxq_head.png` + `1080p`/`2k` |

## 8. 部署与限制

- **不需要 GPU**；Vidu 渲染在云端。RTC 需要浏览器能访问 `web.sdk.qcloud.com`
  （TRTC）或 `g.alicdn.com`（AliRTC），以及对应的 RTC 媒体域名；如果页面有 CSP，
  需要放行这两个脚本域名和 RTC 的 `connect-src`；
- **单进程部署**：live 注册表在 FastAPI 进程内存中，`uvicorn` 只能 1 个 worker；
  多 worker 时创建 live 的请求和对话 WebSocket 可能落到不同进程；
- **按秒计费**：组件版 1 积分/秒（约 0.03125 元/秒）。前端按需连接、结束即挂断；
  `VIDU_IDLE_TIMEOUT_SECONDS` 与 `VIDU_MAX_LIVE_SECONDS` 是服务端兜底；
- **播放设备选择**：Vidu 模式下声音由 RTC 渲染元素播放，现有“播放设备”下拉不会
  作用到该元素（浏览器/系统默认输出仍可用）；
- **录制**：`VIDU_ENABLE_RECORDING=true` 后可在会话结束后查询录播，当前仓库未提供
  下载接口，按官方 `GET /live/v1/lives/{id}/recording` 自行接入；
- **自定义 RTC**：当前只实现 `managed_rtc`；如必须使用自备频道，需要另外实现
  `customer_rtc` 与 RTC 凭证签发；
- **密钥安全**：`VIDU_API_KEY` 只能放在后端环境变量；不要写入前端或日志；
- **运维脚本**：`deploy/doctor.sh`、`deploy/start-exhibition.*` 仍按 LiveTalking 单机
  部署编写；Vidu 模式只需启动 FastAPI + 前端，不需要 GPU 和 8010 端口。

## 9. 代码位置

| 文件 | 作用 |
|---|---|
| `backend/app/providers/vidu.py` | 创建会话、WS 信令、PCM 节奏发送、打断/挂断、注册表、Sink |
| `backend/app/providers/pcm.py` | 16k/48k → 24k 重采样 |
| `backend/app/api/routes/avatar.py` | `/avatar/config`、`/avatar/lives` |
| `backend/app/container.py` | 根据 `AVATAR_PROVIDER` 选择 Sink |
| `frontend/src/rtc/managedRtc.ts` | TRTC / AliRTC Web SDK 入会与渲染 |
| `frontend/src/hooks/useAvatarSession.ts` | 两种模式的分支、按需连接、挂断 |
| `frontend/src/components/ConsultationV2.tsx` | RTC 画面容器、开始按钮 |
| `backend/scripts/probe_vidu_component.py` | 连通性探针 |
