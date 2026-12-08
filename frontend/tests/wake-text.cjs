const assert = require('node:assert/strict');
(async () => {
  const { matchesWakeText, wakePhraseFor } = await import('../src/wakeText.ts');
  const cases = [
    ['马新强', '马新墙董事长你好'], ['闫大鹏', '严大彭董事长您好'],
    ['赵梓森', '赵子森您好'], ['杨代常', '杨待长懂事长你好'],
    ['李德仁', '李德人你好'], ['冯裕才', '冯玉才董事常您好'], ['潘垣', '潘源院士你好'],
  ];
  for (const [name, heard] of cases) {
    const phrase = wakePhraseFor(name);
    assert.ok(matchesWakeText(heard, phrase), heard);
    assert.ok(matchesWakeText(phrase.replace('您好', '，你好，请介绍自己'), phrase));
    assert.ok(matchesWakeText(name + '您好', phrase));
    const titles = phrase.includes('董事长') ? ['董', '老师', '总'] : ['老师', '总', '教授', '院士'];
    for (const address of [name + '老师', ...titles.map(title => name[0] + title)]) {
      for (const greeting of ['您好', '你好'])
        assert.ok(matchesWakeText(address + greeting + '，请介绍自己', phrase), address);
      assert.equal(matchesWakeText(address + '的介绍', phrase), false);
      for (const [other] of cases) if (other !== name)
        assert.equal(matchesWakeText(address + '您好', wakePhraseFor(other)), false);
    }
    if (phrase.includes('董事长')) assert.equal(matchesWakeText(name + '院士您好', phrase), false);
    for (const wrong of ['你好', '院士您好', name, name + '在吗', '张三院士你好', name + '今天来了吗你好'])
      assert.equal(matchesWakeText(wrong, phrase), false, wrong);
    for (const [other] of cases) if (other !== name)
      assert.equal(matchesWakeText(wakePhraseFor(other), phrase), false);
  }
  console.log('PASS: all seven names, bounded homophones, greeting required, other personas rejected');
})();
