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
   const devices = new EventTarget();
   window.testState.inputs = [];
   window.testState.devices = [
     {kind:'audioinput',deviceId:'default',label:'Default microphone'},
     {kind:'audioinput',deviceId:'communications',label:'Communications microphone'},
     {kind:'audioinput',deviceId:'display-mic',label:'Display microphone'},
     {kind:'audioinput',deviceId:'display-mic',label:'Display microphone'},
     {kind:'audioinput',deviceId:'usb-mic',label:'USB microphone'},
     {kind:'audiooutput',deviceId:'display-speaker',label:'Display speaker'},
     {kind:'audiooutput',deviceId:'usb-speaker',label:'USB speaker'}
   ];
   devices.enumerateDevices = async () =>
     location.search.includes('hide-device-names') && !window.testState.micRequests
       ? []
       : [...window.testState.devices];
   devices.getUserMedia = async constraints => {
     window.testState.micRequests++;
     const id = constraints.audio?.deviceId?.exact || '';
     if (id && !window.testState.devices.some(device => device.deviceId === id)) {
       throw new DOMException('Missing microphone','OverconstrainedError');
     }
     const track = {id, stopped:false, stop(){this.stopped=true;window.testState.tracksStopped++}};
     window.testState.inputs.push(track);
     return {getTracks:()=>[track],getAudioTracks:()=>[track]};
   };
   window.unplug = id => {
     window.testState.devices = window.testState.devices.filter(device => device.deviceId !== id);
     for (const track of window.testState.inputs) {
       if (track.id === id && !track.stopped) track.onended?.();
     }
     devices.dispatchEvent(new Event('devicechange'));
   };
   Object.defineProperty(navigator,'mediaDevices',{value:devices});
   HTMLMediaElement.prototype.setSinkId = async function(id){
     if (id && !window.testState.devices.some(device => device.deviceId === id)) {
       throw new DOMException('Missing speaker','NotFoundError');
     }
     this.testSink = id;
   };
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
     constructor(url){this.url=String(url);window.testState.sockets.push(this);setTimeout(()=>{this.onopen?.();this.onmessage?.({data:JSON.stringify(this.url.includes('/presence/')?{onlineClients:1,conversationActive:false,ownsConversation:false}:{type:'realtime.ready'})})},40)}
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
   const play=HTMLMediaElement.prototype.play;
   HTMLMediaElement.prototype.play=function(){
     return this.classList.contains('avatar-idle-video') ? play.call(this) : Promise.resolve();
   };
 });
 await page.route('**/api/v1/**',async route=>{
   const req=route.request();await page.evaluate(r=>window.testState.requests.push(r),req.method()+' '+req.url()).catch(()=>{});
   if (req.url().includes('/wake/config')) {
     await route.fulfill({json:{mode:page.url().includes('mode=local')?'local':'browser'}});
     return;
   }
   const owned=req.method()!=='DELETE';
   await route.fulfill({json:req.url().includes('/access/')?{onlineClients:1,conversationActive:owned,ownsConversation:owned}:{sessionId:'voice-test'}});
 });
 let avatarOffers=0;
 await page.route('**/avatar-api/**',route=>{
   if (route.request().url().endsWith('/offer')) avatarOffers++;
   return route.fulfill({json:{sdp:'test',type:'answer',sessionid:'avatar-test'}});
 });
 const start = page.getByRole('button',{name:'轻触屏幕 与数字人实时对话'});
 const end = page.getByRole('button',{name:'立即结束通话'});
 const assertWakeHidden = async () => {
   assert.doesNotMatch(await page.locator('main').innerText(), /请说|语音唤醒|语音监听/);
 };
 await page.goto(baseUrl);
 await page.waitForFunction(()=>window.testState.recognitions.some(r=>r.active));
 await assertWakeHidden();
 assert.equal(await page.evaluate(()=>window.testState.recognitions.findLast(r=>r.active).maxAlternatives),5);
 const idle=page.locator('.avatar-idle-video');
 assert.equal(await idle.getAttribute('loop'),'');
 assert.equal(await idle.getAttribute('src')?.then(s=>s.endsWith('avatar-idle.mp4')),true);
 assert.equal(await idle.evaluate(e=>e.muted),true);
 await idle.dispatchEvent('playing');
 assert.equal(await page.locator('.stage-poster').isVisible(),false);
 assert.equal(await start.isEnabled(),true);
 assert.equal(await page.getByRole('button',{name:'启用语音',exact:true}).count(),0);
 assert.equal(await page.getByRole('button',{name:/开启.*声音|关闭播报声音/}).count(),0);
 assert.equal(await page.locator('audio').count(),0);
 assert.equal(await page.locator('.avatar-live-video').evaluate(e=>!e.muted&&e.srcObject.getAudioTracks().length===1&&e.srcObject.getVideoTracks().length===1),true);
 assert.equal(await page.locator('main').getAttribute('data-media-connected'),'true');
 const initialOffers=avatarOffers;
 assert.ok(initialOffers>=1);
 const live=page.locator('.avatar-live-video');
 const initialVideo=await live.elementHandle();
 assert.equal(await page.evaluate(()=>window.testState.sends.some(s=>s.includes('input_audio.append'))),false);
 assert.equal(await page.evaluate(()=>window.testState.tracksStopped),0);
 const initialPosts=await page.evaluate(()=>window.testState.requests.filter(r=>r.startsWith('POST')).length);
 assert.ok(initialPosts>=1);
 assert.equal(await page.evaluate(()=>window.testState.requests.filter(r=>r.startsWith('POST')&&r.endsWith('/sessions')).length),0);
 const trigger=page.getByRole('button',{name:'音频设备',exact:true});
 await trigger.click();
 const closeDevices = page.getByRole('button',{name:'关闭设备设置'});
 const panelBounds = await page.locator('#audio-device-panel').boundingBox();
 const closeBounds = await closeDevices.boundingBox();
 assert.ok(closeBounds.x > panelBounds.x + panelBounds.width / 2);
 assert.equal(await closeDevices.innerText(),'');
 await closeDevices.click();
 assert.equal(await page.locator('#audio-device-panel').count(),0);
 await trigger.click();await page.keyboard.press('Escape');assert.equal(await page.locator('#audio-device-panel').count(),0);
 await trigger.click();await page.mouse.click(10,650);assert.equal(await page.locator('#audio-device-panel').count(),0);
 await page.evaluate(()=>window.say('普通问题'));await page.waitForTimeout(300);
 assert.equal(await page.evaluate(()=>window.testState.requests.filter(r=>r.startsWith('POST')).length),initialPosts);
 await page.setViewportSize({width:1080,height:3840});
 const bounds=await page.locator('main').boundingBox();
 assert.deepEqual(bounds,{x:0,y:0,width:1080,height:3840});
 assert.deepEqual(await page.locator('.stage').boundingBox(),{x:0,y:920,width:1080,height:1500});
 assert.deepEqual(await start.boundingBox(),{x:190,y:2200,width:700,height:184});
 await start.click();
 await page.waitForSelector('.consulting');
 const name=await page.evaluate(()=>JSON.parse(window.testState.sends.find(s=>s.includes('conversation.start'))).text);
 assert.match(name,/^(?:\p{Script=Han}+)(?:董事长|院士)您好$/u);
 assert.equal(await idle.isVisible(),false);
 await page.evaluate(()=>window.emit({type:'transcript.user.partial',turnId:'first',text:'这是访客的'}));
 await page.getByRole('log').getByText('这是访客的',{exact:true}).waitFor();
 await page.evaluate(()=>window.emit({type:'transcript.user',turnId:'first',text:'这是访客的问题'}));
 await page.getByRole('log').getByText('这是访客的问题',{exact:true}).waitFor();
 await page.evaluate(()=>{
   window.emit({type:'assistant.delta',turnId:'first',delta:'这是数字人的回答。'.repeat(40)});
   window.emit({type:'session.state',state:'speaking'});
 });
 const transcript = page.getByRole('log');
 await transcript.getByText('这是数字人的回答。'.repeat(40),{exact:true}).waitFor({timeout:1000});
 assert.ok(await transcript.evaluate(el=>el.scrollTop<5));
 assert.equal(await transcript.evaluate(el=>getComputedStyle(el).scrollbarWidth),'none');
 await page.waitForFunction(()=>document.querySelector('.messages')?.scrollTop>0);
 const scrollTop = await transcript.evaluate(el=>el.scrollTop);
 await page.evaluate(()=>window.emit({type:'assistant.delta',turnId:'first',delta:'这是回复的后续内容。'}));
 await page.waitForFunction(()=>document.querySelector('.messages')?.textContent.endsWith('这是回复的后续内容。'));
 await page.waitForFunction(top=>document.querySelector('.messages')?.scrollTop>top,scrollTop);
 await page.evaluate(()=>window.emit({type:'assistant.delta',turnId:'second',delta:'这是下一条回复。'.repeat(40)}));
 await page.waitForFunction(()=>document.querySelector('.messages')?.textContent.startsWith('这是下一条回复。'));
 assert.ok(await transcript.evaluate(el=>el.scrollTop<5));
 assert.equal(await page.locator('.messages .message').count(),1);
 assert.equal(await page.locator('.transcript-state').innerText(),'正在回复');
 assert.deepEqual(await page.locator('.conversation').boundingBox(),{x:120,y:2190,width:840,height:404});
 assert.equal(await live.evaluate((video,original)=>video===original,initialVideo),true);
 await end.click();
 await start.waitFor();
 await page.waitForFunction(()=>window.testState.recognitions.some(r=>r.active));
 assert.equal(await idle.isVisible(),true);
 assert.equal(await page.locator('main').getAttribute('data-media-connected'),'true');
 await page.setViewportSize({width:1280,height:800});
 await page.waitForFunction(()=>{
   const {x,height}=document.querySelector('main').getBoundingClientRect();
   return x>0 && Math.abs(height-800)<1;
 });
 assert.equal(await page.locator('body').evaluate(body=>getComputedStyle(body).backgroundColor),'rgb(11, 18, 32)');
 await page.evaluate(p=>window.say(p,false),name);
 await page.waitForTimeout(350);
 assert.equal(await page.evaluate(()=>window.testState.sends.filter(s=>s.includes('conversation.start')).length),1);
 const fullGreeting=name.replace('您好','你好')+'，请介绍一下自己';
 await page.evaluate(p=>{
   const r=window.testState.recognitions.findLast(r=>r.active);
   const result=[{transcript:'不匹配的第一候选'},{transcript:p}];result.isFinal=true;
   r.onresult({resultIndex:0,results:[result]});
 },fullGreeting);
 await page.waitForSelector('.consulting');
 assert.equal(avatarOffers,initialOffers);
 assert.equal(await page.evaluate(()=>window.testState.sends.filter(s=>s.includes('conversation.start')).length),2);
 assert.equal(await page.evaluate(()=>JSON.parse(window.testState.sends.filter(s=>s.includes('conversation.start')).at(-1)).text),fullGreeting);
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
 const [ , personName, title ]=name.match(/^(.*?)(院士|董事长)您好$/u);
 await page.evaluate(([person,title])=>{window.say(person);window.testState.offset+=4000;window.say(title+'您好')},[personName,title]);
 await page.waitForTimeout(350);
 assert.equal(await page.locator('.consulting').count(),0);
 await page.evaluate(([person,title])=>{window.say(person);window.say(title+'你好')},[personName,title]);
 await page.waitForSelector('.consulting');
 assert.equal(await page.evaluate(()=>JSON.parse(window.testState.sends.filter(s=>s.includes('conversation.start')).at(-1)).text),personName+title+'你好');
 await end.click();
 await page.waitForFunction(()=>!document.querySelector('.consulting'));
 assert.equal(await page.locator('main').getAttribute('data-media-connected'),'true');
   assert.deepEqual(errors,[]);
 await page.goto(baseUrl+'?permission=prompt');
 await page.waitForFunction(()=>window.testState.recognitions.some(r=>r.active));
 assert.equal(await page.evaluate(()=>window.testState.micRequests),1);
 assert.equal(await page.getByRole('button',{name:'启用语音',exact:true}).count(),0);
 await page.evaluate(()=>window.testState.recognitions.findLast(r=>r.active).onerror({error:'network'}));
 await assertWakeHidden();
 // A network error need not produce onend: recovery must still create exactly one listener.
 await page.waitForFunction(()=>window.testState.recognitions.length===2&&window.testState.recognitions.at(-1).active);
 assert.equal(await page.evaluate(()=>window.testState.recognitions.filter(r=>r.active).length),1);
 await page.evaluate(()=>window.testState.recognitions.findLast(r=>r.active).onerror({error:'network'}));
 await page.waitForFunction(()=>window.testState.recognitions.length===3&&window.testState.recognitions.at(-1).active);
 await page.evaluate(()=>window.testState.recognitions.findLast(r=>r.active).onerror({error:'network'}));
 await assertWakeHidden();
 await page.waitForFunction(()=>window.testState.recognitions.length===4&&window.testState.recognitions.at(-1).active);
 await page.evaluate(()=>window.say('普通话测试',false));
 await assertWakeHidden();
 await page.evaluate(()=>window.testState.recognitions.findLast(r=>r.active).onerror({error:'network'}));
 await page.waitForFunction(()=>window.testState.recognitions.length===5&&window.testState.recognitions.at(-1).active,{},{timeout:2500});
 assert.equal(await page.evaluate(()=>window.testState.recognitions.filter(r=>r.active).length),1);
 await page.goto(baseUrl+'?delayed');
 await page.waitForFunction(()=>window.testState.recognitions.some(r=>r.active));
 await assertWakeHidden();
 await page.evaluate(()=>window.testState.recognitions.findLast(r=>r.active).onaudiostart());
 await assertWakeHidden();
 assert.equal(await page.getByRole('button',{name:'启用语音',exact:true}).count(),0);
 await page.evaluate(()=>{const r=window.testState.recognitions.findLast(r=>r.active);r.active=false;r.onend()});
 await page.waitForFunction(()=>window.testState.recognitions.some(r=>r.active));
 await page.goto(baseUrl+'?unsupported');
 await start.waitFor();
 await assertWakeHidden();
 assert.equal(await page.getByRole('button',{name:'启用语音',exact:true}).count(),0);
 assert.equal(await page.evaluate(()=>window.testState.sends.some(s=>s.includes('input_audio.append'))),false);
 await page.goto(baseUrl+'?delayed-media');
 await page.waitForFunction(()=>window.testFrameReady);
 await page.waitForTimeout(100);
 assert.equal(await page.evaluate(()=>window.testState.recognitions.length),0);
 await page.evaluate(()=>window.testFrameReady());
 await page.waitForFunction(()=>window.testState.recognitions.some(r=>r.active));
 await page.goto(baseUrl+'?delayed-attach');
 await page.waitForFunction(()=>window.testState.recognitions.some(r=>r.active));
 await page.evaluate(p=>window.say(p),name);
 await page.waitForFunction(()=>window.testAttachReady);
 await page.waitForTimeout(100);
 assert.equal(await page.locator('.consulting').count(),0);
 await page.evaluate(()=>window.testAttachReady());
 await page.waitForSelector('.consulting');
 await page.goto(baseUrl+'?mode=local');
 await page.waitForFunction(()=>window.testState.sockets.some(s=>s.url.includes('/wake/audio')));
 await assertWakeHidden();
 await trigger.click();
 const input = page.getByLabel('收音设备');
 const output = page.getByLabel('播放设备');
 const confirm = page.getByRole('button',{name:'确定',exact:true});
 await input.locator('option[value="display-mic"]').waitFor({state:'attached'});
 assert.equal(await input.locator('option').count(),3);
 assert.equal(await page.getByRole('button',{name:'允许麦克风'}).count(),0);
 await page.evaluate(()=>{
   window.testState.devices.push({kind:'audioinput',deviceId:'added-mic',label:'Exhibition USB microphone'});
   navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
 });
 const added = input.getByRole('option',{name:'Exhibition USB microphone'});
 await added.waitFor({state:'attached'});
 await page.evaluate(()=>window.unplug('added-mic'));
 await added.waitFor({state:'detached'});
 const waitForMic = id => page.waitForFunction(id => {
   const tracks = window.testState.inputs.filter(track => !track.stopped);
   return tracks.length === 1 && tracks[0].id === id;
 },id);
 const waitForSpeaker = id => live.evaluate((video,id) => video.testSink === id,id);
 await input.selectOption('display-mic');
 await output.selectOption('display-speaker');
 await waitForMic('');
 assert.ok(await waitForSpeaker(''));
 await closeDevices.click();
 await trigger.click();
 assert.equal(await input.inputValue(),'');
 assert.equal(await output.inputValue(),'');
 await input.selectOption('display-mic');
 await output.selectOption('display-speaker');
 await confirm.click();
 await confirm.waitFor({state:'detached'});
 await waitForMic('display-mic');
 await page.waitForFunction(()=>localStorage.getItem('audio-output-device')==='display-speaker');
 assert.ok(await waitForSpeaker('display-speaker'));
 const beforeWake = await page.evaluate(()=>window.testState.inputs.length);
 await page.evaluate(phrase=>{
   const socket=window.testState.sockets.findLast(s=>s.url.includes('/wake/audio'));
   socket.onmessage?.({data:JSON.stringify({type:'wake.ready'})});
   socket.onmessage?.({data:JSON.stringify({type:'wake.detected',text:phrase})});
 },name);
 await page.waitForSelector('.consulting');
 await page.waitForFunction(count=>window.testState.inputs.length>count,beforeWake);
 await waitForMic('display-mic');
 const offersBeforeSwitch = avatarOffers;
 await trigger.click();
 await input.selectOption('usb-mic');
 await output.selectOption('usb-speaker');
 await confirm.click();
 await waitForMic('usb-mic');
 await page.waitForFunction(()=>localStorage.getItem('audio-output-device')==='usb-speaker');
 assert.ok(await waitForSpeaker('usb-speaker'));
 await page.evaluate(()=>window.unplug('usb-speaker'));
 await page.waitForFunction(()=>localStorage.getItem('audio-output-device')===null);
 await trigger.click();
 assert.equal(await output.inputValue(),'');
 assert.ok(await waitForSpeaker(''));
 await page.evaluate(()=>window.unplug('usb-mic'));
 await waitForMic('');
 assert.equal(await input.inputValue(),'');
 assert.equal(avatarOffers,offersBeforeSwitch);
 assert.equal(await end.isVisible(),true);
 await page.evaluate(()=>{
   const track = window.testState.inputs.findLast(track => !track.stopped);
   track.onended();
 });
 await confirm.click();
 await waitForMic('');
 await trigger.click();
 await input.selectOption('display-mic');
 await output.selectOption('display-speaker');
 await confirm.click();
 await waitForMic('display-mic');
 await page.waitForFunction(()=>localStorage.getItem('audio-output-device')==='display-speaker');
 await page.reload();
 await waitForMic('display-mic');
 await page.waitForFunction(()=>document.querySelector('.avatar-live-video').testSink==='display-speaker');
 await page.evaluate(()=>window.unplug('display-mic'));
 await waitForMic('');
 await page.evaluate(()=>localStorage.setItem('audio-input-device','missing-mic'));
 await page.reload();
 await waitForMic('');
 assert.equal(await page.evaluate(()=>localStorage.getItem('audio-input-device')),null);
 await page.goto(baseUrl+'?permission=prompt&delayed-media');
 await trigger.click();
 await input.selectOption('usb-mic');
 assert.equal(await page.evaluate(()=>window.testState.micRequests),0);
 assert.equal(await page.getByRole('button',{name:'允许麦克风'}).count(),0);
 await confirm.click();
 await confirm.waitFor({state:'detached'});
 assert.equal(await page.evaluate(()=>window.testState.inputs[0]?.id),'usb-mic');
 assert.equal(await page.evaluate(()=>localStorage.getItem('audio-input-device')),'usb-mic');
 await page.evaluate(()=>localStorage.removeItem('audio-input-device'));
 await page.goto(baseUrl+'?permission=prompt&delayed-media&hide-device-names');
 await trigger.click();
 assert.equal(await input.locator('option').count(),1);
 assert.equal(await page.evaluate(()=>window.testState.micRequests),0);
 await confirm.click();
 await page.waitForFunction(()=>window.testState.inputs[0]?.stopped);
 await input.selectOption('usb-mic');
 await confirm.click();
 await confirm.waitFor({state:'detached'});
 assert.equal(await page.evaluate(()=>window.testState.micRequests),1);
 assert.equal(await page.evaluate(()=>localStorage.getItem('audio-input-device')),'usb-mic');
 assert.deepEqual(errors,[]);
 console.log('PASS: activation, transcript, device switching in standby and in conversation, disconnect fallback, retry and persistence');
 } finally {await browser.close()}
})().catch(e=>{console.error(e);process.exit(1)});
