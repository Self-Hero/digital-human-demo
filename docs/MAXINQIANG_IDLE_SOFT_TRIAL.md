# 马新强闭嘴待机柔化试用

## 当前线上：v8（2026-12-07）

- 保留v7磨皮，只降低闭嘴深色唇线的局部对比度：按局部亮度差45%提亮，最多7/255，限制在唇部柔边椭圆内。没有对输出整体模糊或改变嘴型几何。
- 250帧检查调整区域外像素不变，抽查六个位置；实时待机和预加载视频同步替换至 `idle_lip_v8`。
- 生成脚本 `artifacts/make-ma-idle-lip-v8.py`；对照 `artifacts/ma-idle-lip-v8.jpg`。回退备份位于服务器 `/data/parameter-backups/maxinqiang-idle-v8-*`，只改马新强待机。

## 已替换：v7（2026-12-07）

- 按用户要求加强磨皮；基于v5去胡青帧，口周椭圆范围保持不变，取消v6对整条唇带的大范围保护，只保护窄嘴缝并抑制强边缘处理。
- 双边滤波两次：直径9，颜色阈值32/24，空间尺度4/3，最大混合95%。这次明显降低嘴周细纹；不是模型生成替换。
- 250帧校验窄嘴缝和处理范围外像素不变；抽查六个位置。目录 `data/avatars/maxinqiang/idle_smooth_v7`，预加载MP4同步替换。
- 生成脚本 `artifacts/make-ma-idle-smooth-v7.py`；对照 `artifacts/ma-idle-smooth-v7.jpg`；回退备份位于服务器 `/data/parameter-backups/maxinqiang-idle-v7-*`。只改马新强待机。

## 已替换：v6（2026-12-07）

- 在v5去胡青基础上，仅对嘴周皮肤做保边平滑：双边滤波直径5、颜色阈值16、空间尺度2、最大混合70%；强梯度边缘降低处理量。
- 唇线、嘴缝及嘴角保护区域逐帧保持原像素，不做整块嘴部高斯模糊。250帧均校验保护区域和处理范围之外像素不变，抽查六个位置。
- 线上目录 `data/avatars/maxinqiang/idle_smooth_v6`，public/dist待机MP4同步替换。只改马新强待机素材。
- 回退v5备份：`/data/parameter-backups/maxinqiang-idle-v6-5Fr4L3YZ/`。本地生成脚本 `artifacts/make-ma-idle-smooth-v6.py`，对照 `artifacts/ma-idle-smooth-v6.jpg`。

## 已替换：v5（2026-12-07）

- 用户反馈v4嘴部模糊，已撤掉模糊处理与静音模型口周拼合。使用原片闭嘴帧，仅对上唇胡青、下唇下方皮肤做局部色调和亮度修正。
- 不对输出做模糊；只平滑计算色调修正量。原片唇线及保护区域像素保持不变，保留原有皮肤细节。250帧全部校验保护区域与原片一致。
- 线上待机帧目录 `data/avatars/maxinqiang/idle_debeard_v5`，前端public/dist待机MP4同步替换。模型说话参数及首句准备修复未变。
- 回退v4备份：`/data/parameter-backups/maxinqiang-idle-v5-AegXYJzx/`。生成脚本：本地 `artifacts/make-ma-idle-debeard.py`，远端 `/tmp/make-ma-idle-debeard.py`；对照 `artifacts/ma-idle-debeard-v5.jpg`。

## 已替换：v4（2026-12-07 22:11）

- v1 的轻微柔化被用户确认不足，已替换。当前目录为 `data/avatars/maxinqiang/idle_matched_v4`，仍通过同一个独立 systemd 配置启用。
- 使用当前 MuseTalk、GFPGAN 和口周合成参数离线生成250帧静音参考。静音预测仍有微张嘴，不能直接作为闭嘴待机。
- v4 保留模型生成的周边皮肤质感；唇部恢复原片闭嘴形状，在原有口周区域内部使用100%混合、sigma 1.0像素柔化，唇部覆盖边缘柔化。没有修改眼睛、身体、背景、原始模型输入和说话参数。
- 实时待机缓存和前端预加载MP4一起更新；720×1280、25fps、20秒。只影响马新强。
- 上一版备份：`/data/parameter-backups/maxinqiang-idle-v4-t0jC36XL/`（idle.conf 和 avatar-idle.mp4）。恢复这两个文件、daemon-reload、重启该人物可回退v1。
- 本地结果：`artifacts/maxinqiang-idle-matched-v4.mp4`、`artifacts/ma-idle-matched-v4.jpg`。抽查闭嘴和边缘通过；主观质感仍须实际验收，不能承诺与任意说话嘴型完全一致。

## 已替换：v1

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
