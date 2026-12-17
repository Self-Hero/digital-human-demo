// Only reviewed, actionable copy may reach the public error banner.
const safeMessages = new Set([
  '数字人连接已断开，请重新连接',
  '数字人连接失败，请重新连接',
  '数字人连接超时，请重试',
  '数字人正在被另一个页面使用，请关闭其他页面后重试',
  '收音设备已断开，请选择设备后重新开启麦克风',
  '收音设备已断开，请在音频设备中重新收音',
  '网络发送积压，已暂停收音，请网络恢复后重新开启麦克风',
  '请允许麦克风权限后重试',
  '未找到所选麦克风，请在音频设备中重新选择',
  '麦克风无法使用，请检查设备连接或是否被其他程序占用',
]);

export function userFacingError(message: string | null | undefined): string | null {
  if (!message) return null;
  return safeMessages.has(message) ? message : '暂时无法连接，请稍后重试';
}
