const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const baseUrl = process.env.TEST_BASE_URL || 'http://127.0.0.1:5179/';
(async () => {
 const browser = await chromium.launch({ ...(process.platform === 'win32' ? {channel:'msedge'} : {}), headless:true });
 try {
 const page = await browser.newPage({ viewport:{width:390,height:844} });
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.addInitScript(() => {
   window.testState={requests:[], sends:[], recognitions:[], sockets:[], offset:0, tracksStopped:0, micRequests:0};
   const realNow=Date.now;Date.now=()=>realNow()+window.testState.offset;
   navigator.permissions.query=async()=>({state:location.search.includes('permission=prompt')?'prompt':'granted',addEventListener(){},removeEventListener(){}});
   Object.defineProperty(navigator,'mediaDevices',{value:{
     getUserMedia:async()=>{window.testState.micRequests++;return {getTracks:()=>[{stop(){window.testState.tracksStopped++}}],getAudioTracks:()=>[{}]}},
     enumerateDevices:async()=>[],addEventListener(){},removeEventListener(){}
   }});
   window.AudioContext=class {state='running';sampleRate=48000;resume(){return Promise.resolve()}close(){return Promise.resolve()}createMediaStreamSource(){return {connect(){},disconnect(){}}}createScriptProcessor(){return {connect(){},disconnect(){}}}createGain(){return {gain:{value:0},connect(){},disconnect(){}}}};
   window.MediaStream=class {constructor(tracks){this.tracks=tracks}getTracks(){return this.tracks}getVideoTracks(){return this.tracks.filter(t=>t.kind==='video')}getAudioTracks(){return this.tracks.filter(t=>t.kind==='audio')}};
   Object.defineProperty(HTMLMediaElement.prototype,'srcObject',{get(){return this.testStream},set(value){this.testStream=value}});
   Object.defineProperty(HTMLMediaElement.prototype,'readyState',{get(){return this.testStream?2:0}});
   HTMLVideoElement.prototype.requestVideoFrameCallback=function(callback){window.testFrameReady=callback;if(!location.search.includes('delayed-media'))return setTimeout(callback,15);return 0};
   HTMLVideoElement.prototype.cancelVideoFrameCallback=id=>clearTimeout(id);
   window.SpeechRecognition=class {
     start(){this.active=true;window.testState.recognitions.push(this);if(!location.search.includes('delayed'))setTimeout(()=>this.active&&this.onaudiostart?.(),10)}
     abort(){this.active=false;this.onend?.()}
   };
   if(location.search.includes('unsupported')) { window.SpeechRecognition=undefined;window.webkitSpeechRecognition=undefined; }
   window.say=(text,final=true)=>{const r=window.testState.recognitions.findLast(r=>r.active);if(!r)throw Error('No active wake listener');const result=[{transcript:text}];result.isFinal=final;r.onresult({resultIndex:0,results:[result]})};
   window.emit=e=>window.testState.sockets.filter(s=>s.url.includes('/realtime')&&s.readyState===1).forEach(s=>s.onmessage?.({data:JSON.stringify(e)}));
   window.WebSocket=class {
     static OPEN=1;readyState=1;bufferedAmount=0;
     constructor(url){this.url=url;window.testState.sockets.push(this);setTimeout(()=>{this.onopen?.();this.onmessage?.({data:JSON.stringify(url.includes('/presence/')?{onlineClients:1,conversationActive:false,ownsConversation:false}:{type:'realtime.ready'})})},40)}
     send(raw){window.testState.sends.push(raw);if(raw.includes('avatar.session.attach')){const m=JSON.parse(raw);window.testAttachReady=()=>this.onmessage?.({data:JSON.stringify({type:'avatar.session.ready',sessionId:m.sessionId})});if(!location.search.includes('delayed-attach'))setTimeout(window.testAttachReady,10)}if(raw.includes('realtime.stop'))setTimeout(()=>this.close(),20)} close(){this.readyState=3;this.onclose?.(new CloseEvent('close',{code:1000,wasClean:true}))}
   };
   window.RTCPeerConnection=class extends EventTarget {
     iceGatheringState='complete';connectionState='new';
     addTransceiver(){}createOffer(){return Promise.resolve({type:'offer',sdp:'test'})}
     setLocalDescription(d){this.localDescription=d;return Promise.resolve()}
     setRemoteDescription(){setTimeout(()=>{const tracks=['video','audio'].map(kind=>({kind,stop(){}}));const stream=new MediaStream(tracks);for(const track of tracks){const event=new Event('track');Object.assign(event,{track,streams:[stream]});this.dispatchEvent(event)}this.connectionState='connected';this.dispatchEvent(new Event('connectionstatechange'))},20);return Promise.resolve()}
     close(){this.connectionState='closed'}
   };
   window.EventSource=class{close(){}};
   HTMLMediaElement.prototype.play=()=>Promise.resolve();
 });
 await page.route('**/api/v1/**',async route=>{
   const req=route.request();await page.evaluate(r=>window.testState.requests.push(r),req.method()+' '+req.url()).catch(()=>{});
   const owned=req.method()!=='DELETE';
   await route.fulfill({json:req.url().includes('/access/')?{onlineClients:1,conversationActive:owned,ownsConversation:owned}:{sessionId:'voice-test'}});
 });
 await page.route('**/avatar-api/**',route=>route.fulfill({json:{sdp:'test',type:'answer',sessionid:'avatar-test'}}));
 await page.goto(baseUrl);
 const sessionPosts = () => page.evaluate(() => window.testState.requests.filter(r => r.startsWith('POST') && r.endsWith('/sessions')).length);
 await page.waitForFunction(()=>window.testState.recognitions.some(r=>r.active));
 await page.waitForFunction(()=>document.querySelector('.wake-prompt')?.textContent.includes('请说'));
 assert.equal(await page.evaluate(()=>window.testState.recognitions.findLast(r=>r.active).maxAlternatives),5);
 const idle=page.locator('.avatar-idle-video');
 assert.equal(await idle.getAttribute('loop'),'');
 assert.equal(await idle.getAttribute('src')?.then(s=>s.endsWith('avatar-idle.mp4')),true);
 assert.equal(await idle.evaluate(e=>e.muted),true);
 await idle.dispatchEvent('playing');
 assert.equal(await page.locator('.stage-poster').isVisible(),false);
 await page.getByRole('button',{name:'开始实时咨询'}).waitFor();
 assert.equal(await page.getByRole('button',{name:'启用语音',exact:true}).count(),0);
 assert.equal(await page.getByRole('button',{name:/开启.*声音|关闭播报声音/}).count(),0);
 assert.equal(await page.locator('audio').count(),0);
 assert.equal(await page.locator('.avatar-live-video').evaluate(e=>!e.muted&&e.srcObject.getAudioTracks().length===1&&e.srcObject.getVideoTracks().length===1),true);
 assert.equal(await page.locator('main').getAttribute('data-media-connected'),'true');
 assert.equal(await page.evaluate(()=>window.testState.sends.some(s=>s.includes('input_audio.append'))),false);
 assert.equal(await page.evaluate(()=>window.testState.tracksStopped),0);
 const initialPosts=await page.evaluate(()=>window.testState.requests.filter(r=>r.startsWith('POST')).length);
 assert.ok(initialPosts>=1);
 assert.equal(await sessionPosts(),0);
 const trigger=page.getByRole('button',{name:'音频设备',exact:true});
 await trigger.click();await page.getByRole('button',{name:'关闭设备设置'}).click();
 assert.equal(await page.locator('#audio-device-panel').count(),0);
 await trigger.click();await page.keyboard.press('Escape');assert.equal(await page.locator('#audio-device-panel').count(),0);
 await trigger.click();await page.mouse.click(10,650);assert.equal(await page.locator('#audio-device-panel').count(),0);
 await page.evaluate(()=>window.say('普通问题'));await page.waitForTimeout(300);
 assert.equal(await page.evaluate(()=>window.testState.requests.filter(r=>r.startsWith('POST')).length),initialPosts);
 const personName=await page.locator('.intro-heading h1').innerText();
 const name=personName+'院士您好';
 await page.evaluate(p=>window.say(p,false),name);
 await page.waitForTimeout(350);
 assert.equal(await page.evaluate(()=>window.testState.sends.filter(s=>s.includes('conversation.start')).length),0);
 const fullGreeting=name.replace('您好','你好')+'，请介绍一下自己';
 await page.evaluate(p=>{
   const r=window.testState.recognitions.findLast(r=>r.active);
   const result=[{transcript:'不匹配的第一候选'},{transcript:p}];result.isFinal=true;
   r.onresult({resultIndex:0,results:[result]});
 },fullGreeting);
 await page.waitForSelector('.consulting');
 assert.equal(await sessionPosts(),1);
 assert.equal(await page.evaluate(()=>window.testState.sends.filter(s=>s.includes('conversation.start')).length),1);
 assert.equal(await page.evaluate(()=>JSON.parse(window.testState.sends.find(s=>s.includes('conversation.start'))).text),fullGreeting);
 const transcript = page.getByRole('log');
 await page.evaluate(()=>window.emit({type:'transcript.user.partial',turnId:'speech',text:'初步识别'}));
 await transcript.getByText('初步识别').waitFor();
 await page.evaluate(()=>{window.questionBubble=document.querySelector('.messages .message');window.emit({type:'transcript.user',turnId:'speech',text:'最终识别'});});
 await transcript.getByText('最终识别').waitFor();
 assert.ok(await page.evaluate(()=>window.questionBubble===document.querySelector('.messages .message')));
 await page.evaluate(()=>window.emit({type:'assistant.delta',turnId:'speech',delta:'答复'}));
 await transcript.getByText('答复',{exact:true}).waitFor({timeout:1000});
 await page.evaluate(()=>window.emit({type:'assistant.delta',turnId:'speech',delta:'更新'}));
 await transcript.getByText('答复更新',{exact:true}).waitFor();
 await page.waitForTimeout(300);
 assert.equal(await page.evaluate(()=>window.testState.recognitions.some(r=>r.active)),false);
 assert.equal(await page.getByRole('button',{name:'打断回答',exact:true}).count(),0);
 await page.evaluate(()=>{window.emit({type:'input.speech.started'});window.testState.offset+=61000});
 await page.waitForTimeout(1100);assert.equal(await page.locator('.consulting').count(),1);
 await page.evaluate(()=>window.emit({type:'input.speech.stopped'}));
 await page.evaluate(()=>{window.emit({type:'session.state',state:'speaking'});window.testState.offset+=61000});
 await page.waitForTimeout(1100);assert.equal(await page.locator('.consulting').count(),1);
 await page.evaluate(()=>{window.emit({type:'session.state',state:'idle'});window.emit({type:'conversation.sleep'});window.testState.sockets.filter(s=>s.url.includes('/realtime')&&s.readyState===1).forEach(s=>s.close())});
 await page.waitForFunction(()=>!document.querySelector('.consulting'));
 assert.equal(await page.locator('main').getAttribute('data-media-connected'),'true');
 assert.equal(await page.evaluate(()=>window.testState.requests.some(r=>r.startsWith('DELETE')&&r.includes('/avatar-api/'))),false);
 await page.waitForFunction(()=>window.testState.recognitions.some(r=>r.active));
 assert.ok(await page.evaluate(()=>window.testState.tracksStopped>0));
 await page.evaluate(p=>{window.say(p);window.testState.offset+=4000;window.say('院士您好')},personName);
 await page.waitForTimeout(350);
 assert.equal(await page.locator('.consulting').count(),0);
 await page.evaluate(p=>{window.say(p);window.say('院士你好')},personName);
 await page.waitForSelector('.consulting');
 assert.equal(await page.evaluate(()=>JSON.parse(window.testState.sends.filter(s=>s.includes('conversation.start')).at(-1)).text),personName+'院士你好');
 await page.getByRole('button',{name:'立即结束通话'}).click();
 await page.waitForFunction(()=>!document.querySelector('.consulting'));
 assert.equal(await page.locator('main').getAttribute('data-media-connected'),'true');
   assert.deepEqual(errors,[]);
 await page.goto(baseUrl+'?permission=prompt');
 await page.waitForFunction(()=>window.testState.recognitions.some(r=>r.active));
 assert.equal(await page.evaluate(()=>window.testState.micRequests),1);
 assert.equal(await page.getByRole('button',{name:'启用语音',exact:true}).count(),0);
 await page.evaluate(()=>window.testState.recognitions.findLast(r=>r.active).onerror({error:'network'}));
 await page.getByText('语音监听正在重连…').waitFor();
 assert.equal(await page.locator('.wake-prompt').innerText().then(s=>s.includes('请说')),false);
 // A network error need not produce onend: recovery must still create exactly one listener.
 await page.waitForFunction(()=>window.testState.recognitions.length===2&&window.testState.recognitions.at(-1).active);
 assert.equal(await page.evaluate(()=>window.testState.recognitions.filter(r=>r.active).length),1);
 await page.evaluate(()=>window.testState.recognitions.findLast(r=>r.active).onerror({error:'network'}));
 await page.waitForFunction(()=>window.testState.recognitions.length===3&&window.testState.recognitions.at(-1).active);
 await page.evaluate(()=>window.testState.recognitions.findLast(r=>r.active).onerror({error:'network'}));
 await page.getByText('语音唤醒暂不可用，正在自动重试；请检查网络或重新打开展厅入口').waitFor();
 await page.waitForFunction(()=>window.testState.recognitions.length===4&&window.testState.recognitions.at(-1).active);
 await page.evaluate(()=>window.say('普通话测试',false));
 await page.waitForFunction(()=>document.querySelector('.wake-prompt')?.textContent.includes('请说'));
 await page.evaluate(()=>window.testState.recognitions.findLast(r=>r.active).onerror({error:'network'}));
 await page.waitForFunction(()=>window.testState.recognitions.length===5&&window.testState.recognitions.at(-1).active,{},{timeout:2500});
 assert.equal(await page.evaluate(()=>window.testState.recognitions.filter(r=>r.active).length),1);
 await page.goto(baseUrl+'?delayed');
 await page.waitForFunction(()=>window.testState.recognitions.some(r=>r.active));
 assert.equal(await page.locator('.wake-prompt').innerText().then(s=>s.includes('请说')),false);
 await page.evaluate(()=>window.testState.recognitions.findLast(r=>r.active).onaudiostart());
 await page.waitForFunction(()=>document.querySelector('.wake-prompt')?.textContent.includes('请说'));
 assert.equal(await page.getByRole('button',{name:'启用语音',exact:true}).count(),0);
 await page.evaluate(()=>{const r=window.testState.recognitions.findLast(r=>r.active);r.active=false;r.onend()});
 await page.waitForFunction(()=>window.testState.recognitions.some(r=>r.active));
 await page.goto(baseUrl+'?unsupported');
 await page.getByText('此浏览器不支持语音唤醒，请使用支持语音识别的浏览器').waitFor();
 assert.equal(await page.getByRole('button',{name:'启用语音',exact:true}).count(),0);
 assert.equal(await page.evaluate(()=>window.testState.sends.some(s=>s.includes('input_audio.append'))),false);
 await page.goto(baseUrl+'?delayed-media');
 await page.waitForFunction(()=>window.testFrameReady);
 await page.waitForTimeout(100);
 assert.equal(await page.evaluate(()=>window.testState.recognitions.length),0);
 await page.evaluate(()=>window.testFrameReady());
 await page.waitForFunction(()=>window.testState.recognitions.some(r=>r.active));
 assert.equal(await sessionPosts(),0);
 await page.goto(baseUrl+'?delayed-attach');
 await page.waitForFunction(()=>window.testState.recognitions.some(r=>r.active));
 await page.evaluate(p=>window.say(p),name);
 await page.waitForFunction(()=>window.testAttachReady);
 await page.evaluate(()=>document.querySelector('.start-consultation').click());
 await page.waitForTimeout(100);
 assert.equal(await sessionPosts(),1);
 assert.equal(await page.locator('.consulting').count(),0);
 await page.evaluate(()=>window.testAttachReady());
 await page.waitForSelector('.consulting');
 assert.equal(await page.evaluate(()=>window.testState.sends.filter(s=>s.includes('conversation.start')).length),1);
 await page.goto(baseUrl+'?delayed-attach');
 await page.waitForFunction(()=>window.testState.recognitions.some(r=>r.active));
 await page.evaluate(p=>window.say(p),name);
 await page.waitForFunction(()=>window.testAttachReady);
 await page.evaluate(()=>window.testState.sockets.findLast(s=>s.url.includes('/realtime')).onerror());
 await page.waitForFunction(()=>window.testState.requests.some(r=>r.startsWith('DELETE')&&r.endsWith('/sessions/voice-test')));
 await page.waitForFunction(()=>window.testState.recognitions.some(r=>r.active));
 await page.evaluate(p=>window.say(p),name);
 await page.waitForFunction(()=>window.testState.sockets.filter(s=>s.url.includes('/realtime')).length===2&&window.testAttachReady);
 await page.waitForFunction(()=>window.testState.sends.filter(s=>s.includes('avatar.session.attach')).length===2);
 await page.evaluate(()=>window.testAttachReady());
 await page.waitForSelector('.consulting');
 assert.deepEqual(errors,[]);
 console.log('PASS: lazy realtime, streamed captions, retry and release, keyword variants, and audio device panel');
 } finally {await browser.close()}
})().catch(e=>{console.error(e);process.exit(1)});
