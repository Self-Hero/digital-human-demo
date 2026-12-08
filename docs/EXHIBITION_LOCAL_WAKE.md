# 展厅本地唤醒

## 行为

- 页面预连接数字人，待机收音在服务器 CPU 上识别，不使用 Edge 微软语音服务。
- 唤醒词为“人物名＋院士您好”，也支持“人物名＋你好/您好”和已知姓名同音字；单独“你好”不唤醒。
- 识别到问候后释放待机麦克风，将完整问候和附带问题交给原对话链路。普通对话不经过本地识别。
- 一分钟无语音的待机逻辑不变，保留视频连接；重新唤醒无需重新建立视频。
- 本地唤醒和对话使用同一所选麦克风。断网、刷新、页面关闭都会释放连接，恢复后自动监听。

## 配置

后端依赖 `sherpa-onnx==2.0.3`。每台服务的 `zz-local-wake.conf` 配置：

```ini
[Service]
Environment="WAKE_MODEL_PATH=/data/wake-asr/sensevoice"
Environment="WAKE_PERSONA_NAME=马新强"
```

目录内需有 `model.int8.onnx`、`tokens.txt`、`vad-community.onnx`，服务账号必须可读。
识别模型来自 `csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17`；
VAD 来自 `onnx-community/silero-vad` 的 `onnx/model.onnx`。
识别模型 SHA256：`c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51`。

未配置本地模型时保留旧浏览器模式，不会自动下载模型。生产展厅应检查 `/api/v1/wake/config` 返回 `local`。
未新增监听端口；沿用 HTTPS/WSS 反向代理。只允许当前会话所有者开一路待机识别，并限制 PCM 大小、速率和无数据超时。待机音频不落盘。

## 验收边界

七个人物的合成问候、简称问候和非唤醒语句已做对照。合成音频验证不等于展厅真人、远场和噪声准确率；正式展陈仍需用现场麦克风验收。
CPU 推理，不占用 MuseTalk/GFPGAN 显存；人物 `.env`、裁剪框、磨皮、时序平滑及待机素材不随此改动修改。
展厅仍需浏览器麦克风权限及允许自动播放的启动环境；本地识别不能绕过浏览器权限。
