# LiveTalking 会话安全修复

修复 WHEP 自定义 session ID 可进入录制 shell 命令，以及 SDP 协商失败后会话残留的问题。

- session ID 限制为 1–64 个安全字符，拒绝重复 ID。
- 创建失败和 SDP 协商失败时释放会话及 PeerConnection。
- 录制合成使用参数数组调用 FFmpeg，不再经过 shell。

新部署由 `deploy/bootstrap_server.sh` 自动应用。已有部署在更新项目后执行：

```bash
sudo python3 backend/scripts/configure_livetalking_session_security.py --livetalking-dir /data/LiveTalking
```

随后重启对应的 `livetalking@人物ID.service`。脚本保留原文件备份，可重复执行；遇到不支持的代码布局会在写入前停止。未启用数字人服务的机器只修补文件，无需启动。

验收：非法 ID 返回 400；合法 ID 配合非法 SDP 即使返回 500，也不应残留会话。健康检查通过不能代替浏览器音视频验证，也不能证明曾发生命令执行的主机没有其他入侵影响。
