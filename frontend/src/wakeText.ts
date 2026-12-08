export const normalizeWakeText = (value: string) => value.replace(/[\s\p{P}\p{S}]/gu, '');

// Wake address is independent of the displayed biography/title.
const chairmen = new Set(['冯裕才', '杨代常', '闫大鹏', '马新强']);
export const wakePhraseFor = (name: string) => `${name}${chairmen.has(name) ? '董事长' : '院士'}您好`;
export const shortWakePhraseFor = (name: string) => `${name[0]}${chairmen.has(name) ? '董' : '院士'}您好`;

// Only known persona-name homophones: no arbitrary edit-distance matching.
const nameSounds: Record<string, string> = {
  '马新强': '马[新心欣鑫][强墙]',
  '闫大鹏': '[闫阎严颜言]大[鹏彭朋]',
  '赵梓森': '赵[梓子紫籽][森深]',
  '杨代常': '[杨扬阳][代待戴][常长昌]',
  '李德仁': '李[德得][仁人任]',
  '冯裕才': '冯[裕育玉宇][才材财]',
  '潘垣': '[潘攀][垣源原元园圆员]',
};

export function matchesWakeText(text: string, phrase: string) {
  const normalized = normalizeWakeText(text);
  const full = normalizeWakeText(phrase);
  const name = full.replace(/(?:院士|董事长)[您你]好$/, '');
  const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const namePattern = nameSounds[name] ?? escape(name);
  const titlePattern = chairmen.has(name) ? '[董懂]事[长常]' : '院[士仕事式]';
  const surname = namePattern.startsWith('[') ? namePattern.slice(0, namePattern.indexOf(']') + 1) : namePattern[0];
  const shortTitles = chairmen.has(name) ? '[董懂]|老师|总' : '老师|总|教授|院[士仕事式]';
  return new RegExp(`(?:${namePattern}(?:${titlePattern}|老师)?|${surname}(?:${shortTitles}))[您你]好`).test(normalized);
}
