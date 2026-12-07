# 马新强闭嘴待机柔化试用

2026-12-07，仅马新强 36.103.236.213。

- 使用原250帧720×1280闭嘴素材及稳定裁剪坐标，保留原头部/身体动作。
- 口周椭圆中心(0.5,0.76)、半径(0.29,0.18)，边界柔化；高斯sigma 0.85像素，最大混合45%。未调整颜色、眼睛、身体和背景，未生成新嘴型。
- 实时待机使用独立 `idle_soft_v1` 帧的面部小块，模型说话继续使用原 `full_imgs`。帧块缓存在内存，不逐帧读盘。首个会话需要加载一次候选。
- 预加载MP4同步替换，25fps、正反500帧、20秒。public与dist文件SHA256一致。
- 生效配置：`/etc/systemd/system/livetalking@maxinqiang.service.d/zzzzzzz-idle-soft.conf` 的 `LIVETALKING_IDLE_FRAMES_DIR`。口腔平滑仍为0.30，超分和其余参数未改。
- 原版备份：`/data/parameter-backups/maxinqiang-soft-idle-20261207-211451/`。回退时移走该独立conf、恢复备份MP4到public与dist、daemon-reload并重启该人物；停用后不读取候选帧，说话逻辑不受影响。
- 本地候选：`artifacts/maxinqiang-idle-soft-v1.mp4`；对照图 `artifacts/ma-soft-idle-contact.jpg`。
- 抽查五个位置均闭嘴、未见明显模糊边圈；网页待机与回答均正常。第二次公网采样视频丢帧0、冻结0，仍有网络丢包；服务端稳定段约25fps。尚不能据此声称与生成口型质感完全一致，待用户对照验收。

可复用代码为 `backend/scripts/configure_livetalking_idle_frames.py`，默认未配置环境变量时不启用；其他六位未安装或启用此试用。
