const assert = require('node:assert/strict');
(async () => {
  const { matchesWakeText } = await import('../src/wakeText.ts');
  const cases = [
    ['马新强', '马新墙院士你好'], ['闫大鹏', '严大彭院士您好'],
    ['赵梓森', '赵子森您好'], ['杨代常', '杨待长院士你好'],
    ['李德仁', '李德人你好'], ['冯裕才', '冯玉才院士您好'], ['潘垣', '潘源院士你好'],
  ];
  for (const [name, heard] of cases) {
    const phrase = name + '院士您好';
    assert.ok(matchesWakeText(heard, phrase), heard);
    assert.ok(matchesWakeText(name + '，院士，你好，请介绍自己', phrase));
    for (const wrong of ['你好', '院士您好', name, name + '在吗', '张三院士你好', name + '今天来了吗你好'])
      assert.equal(matchesWakeText(wrong, phrase), false, wrong);
    for (const [other] of cases) if (other !== name)
      assert.equal(matchesWakeText(other + '院士你好', phrase), false);
  }
  console.log('PASS: all seven names, bounded homophones, greeting required, other personas rejected');
})();
