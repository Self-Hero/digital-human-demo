# 语音唤醒与待机

- 打开页面播放 `frontend/public/avatar-idle.mp4`（静音循环），不会创建对话会话。实时视频到达后切换；图片只作视频加载失败时的后备。
- 从当前人物的 `full_imgs` 导出原有待机帧，按 LiveTalking 正放、倒放顺序循环，不修改模型和人物参数：

```bash
python3 deploy/export_idle_video.py /data/LiveTalking/data/avatars/人物ID/full_imgs frontend/public/avatar-idle.mp4
npm --prefix frontend run build
```

- 默认唤醒词为“人物姓名院士您好”，同时接受“人物姓名您好”，忽略标点空格。启用中间识别结果，减少等待句尾的延迟。
- 浏览器收到实际收音启动事件后才提示监听。启动超时、权限失败、识别服务网络失败会给出必要提示；普通未匹配语句显示识别内容，方便排查姓名误识别。
- 浏览器自带识别仍可能依赖厂商云服务，不能保证离线可用。2026-12-07 本机真实 Edge 测试：麦克风成功启动，随后识别报 `network`，不能将 API 存在或麦克风授权视为唤醒可用。
- 浏览器模拟测试覆盖唤醒匹配、会话交接、60 秒超时及待机显示，不代表真实语音识别成功。真实验收还需在目标浏览器和网络下说唤醒词。
