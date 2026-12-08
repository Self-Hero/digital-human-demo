# 潘垣传输试调已回退

2026-12-08，按用户要求暂停传输优化，仅保留服务器/前后端稳定性修复。

- 线上码率恢复：初始3Mbps、最低1Mbps、上限6Mbps。
- 临时覆盖文件已改名为 `zzzzzzz-video-bitrate-trial.conf.disabled-20261208-162356`，systemd不会加载，原配置重新生效。文件保留便于核对，未删除素材。
- 已在无活动会话时重启潘垣LiveTalking；核对运行进程环境，只有初始和上限码率回退，其他LIVETALKING参数及后端.env不变。
- 超分会话线程退出/图像引用释放修复继续保留，共享模型仍常驻。
- 三轮传输对照测试已完成，当前没有运行中的码率试验，不再继续调整传输参数。

回退证据：`artifacts/panyuan-bitrate-restored.json`。七台前后端检查：`artifacts/release-stability-after-rollback.json`。
