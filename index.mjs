import fs from 'node:fs'
import path from 'node:path'
import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {spawn,execFileSync} from 'node:child_process'
import {once} from 'node:events'
import {exportSharedTexture} from './electron-shared-texture.mjs'
import {mediaTool,resolveRuntime,requireBackend} from './runtime.mjs'
export {resolveRuntime} from './runtime.mjs'
export {avcSource} from './avc.mjs'

const must=(ok,why)=>{if(!ok)throw Error(why)}
const fps=60
export const checkAudio=(a,s)=>must(a&&Number.isFinite(+a.duration)&&Math.abs(+a.duration-s)<=1/fps+.0001,'旁白与时间轴时长相差超过1帧，请先核对完整音轨、停顿和尾音')
export const run=(tool,args,input)=>execFileSync(['ffmpeg','ffprobe'].includes(tool)?mediaTool(tool):tool,args,{input,stdio:['pipe','pipe','pipe'],windowsHide:true,maxBuffer:96*1024*1024})
export const probe=(file,count=false)=>JSON.parse(run('ffprobe',['-v','error',...(count?['-count_frames']:[]),
 '-show_entries','stream=codec_type,codec_name,width,height,field_order,avg_frame_rate,r_frame_rate,pix_fmt,color_space,sample_rate,channels,start_time,duration,duration_ts,time_base,nb_frames,nb_read_frames:format=duration',
 '-of','json','-i',Buffer.isBuffer(file)?'pipe:0':file],Buffer.isBuffer(file)?file:undefined))
// At 48 kHz every 60p frame corresponds to exactly 800 samples.
export function muxArgs(master,opts){
 if(!master)return ['-map','0:v:0','-an']
 return ['-i',master,'-map','0:v:0','-map','1:a:0',
  '-af','aresample=48000:async=0:first_pts=0,apad=whole_len='+(opts.start+opts.count)*800+',atrim=start_sample='+opts.start*800+':end_sample='+(opts.start+opts.count)*800+',asetpts=N/SR/TB',
  '-c:a','aac','-b:a','320k','-ar','48000','-ac','2']
}
export function verifyStreams(info,count,hasAudio,sample=false){
 const list=info.streams
 const v=list.find(s=>s.codec_type==='video'),a=list.find(s=>s.codec_type==='audio')
 must(list.filter(s=>s.codec_type==='video').length===1&&v.codec_name==='h264'&&v.width===3840&&v.height===2160,
  '成片应为单路H.264，3840×2160')
 must(v.field_order==='progressive'&&v.avg_frame_rate==='60/1'&&v.r_frame_rate==='60/1','成片未达到60帧逐行扫描')
 must(+((sample?v.nb_read_frames:v.nb_frames)??v.nb_read_frames)===count,'成片总帧数与清单不同')
 must(v.pix_fmt==='yuv420p','成片像素格式与兼容版预设不同')
 must(list.filter(s=>s.codec_type==='audio').length===(hasAudio?1:0),'成片音轨数量不符')
 if(hasAudio)must(a.codec_name==='aac'&&a.channels===2&&a.sample_rate==='48000','成片音轨应为48kHz双声道AAC')
 if(!sample){
  must(Math.abs(+v.duration*fps-count)<.01&&Math.abs(+v.start_time)<1/fps,'成片视频时长或起点不符')
  if(hasAudio){checkAudio(a,count/fps);must(Math.abs(+a.start_time)<1/fps,'音频起点异常')}
 }
 return {video:v,audio:a||null}
}
export function finishVideo(raw,master,opts,out){
 const tmp=path.join(out,'checking.mp4')
 run('ffmpeg',['-nostdin','-v','error','-xerror','-n','-i',raw,...muxArgs(master,opts),'-c:v','copy','-movie_timescale','48000','-movflags','+faststart',tmp])
 const streams=verifyStreams(probe(tmp),opts.count,!!master)
 const pts=run('ffprobe',['-v','error','-select_streams','v:0','-show_entries','packet=pts','-of','csv=p=0',tmp]).toString().trim().split(/\s+/).filter(Boolean).map(Number).sort((a,b)=>a-b)
 const [n,d]=streams.video.time_base.split('/').map(Number)
 must(pts.length===opts.count&&pts.every((p,i)=>p*n*60===i*d),'视频时间戳不连续')
 const checks=run('ffmpeg',['-nostdin','-v','error','-xerror','-i',tmp,'-map','0:v:0','-vf',
  'blackframe=amount=100:threshold=19,metadata=mode=print:key=lavfi.blackframe.pblack:file=-',
  '-fps_mode','passthrough','-progress','pipe:1','-f','null','-']).toString()
 must(!checks.includes('lavfi.blackframe.pblack'),'检测到纯黑帧，请核对画面')
 streams.decodedFrames=Number([...checks.matchAll(/^frame=(\d+)/gm)].at(-1)?.[1])
 must(streams.decodedFrames===opts.count,'解码帧数不符')
 if(master){
  const samples=opts.count*800
  must(+streams.audio.duration_ts===samples&&streams.audio.time_base==='1/48000'&&+streams.audio.start_time===0,'音频呈现时长错误')
  const decoded=run('ffmpeg',['-nostdin','-v','error','-xerror','-i',tmp,'-map','0:a:0','-c:a','pcm_s16le','-f','framecrc','-'])
  streams.decodedSamples=decoded.toString().split(/\r?\n/).filter(line=>line.startsWith('0,'))
   .reduce((sum,line)=>sum+Number(line.split(',')[4])/4,0)
  must(streams.decodedSamples===samples,'旁白解码采样数不符 '+streams.decodedSamples+' / '+samples)
 }
 return {tmp,streams}
}

export function muxElementaryH264(raw,out){
 run('ffmpeg',['-nostdin','-v','error','-xerror','-n','-framerate','60','-f','h264','-i',raw,
  '-c:v','copy','-bsf:v','setts=pts=N*20000:dts=N*20000:duration=20000:time_base=1/1200000',
  '-video_track_timescale','1200000','-movflags','+faststart',out])
 return out
}

const codecs={
 nvenc:{codec:'h264_nvenc',quality:['-preset','p5','-rc','vbr','-cq','16','-b:v','0']},
 qsv:{codec:'h264_qsv',quality:['-preset','veryfast','-global_quality','20','-look_ahead','0','-async_depth','4']},
 cpu:{codec:'libx264',quality:['-preset','veryfast','-crf','16']}
}
export function videoArgs(name,options={}){
 const {codec,quality}=codecs[name]
 const upload=name==='qsv'&&options.upload!==false?',hwupload':''
 return ['-an','-vf','scale=out_color_matrix=bt709:out_range=tv,format='+(name==='cpu'?'yuv420p':'nv12')+upload+',setsar=1,setfield=prog',
  '-colorspace','bt709','-color_primaries','bt709','-color_trc','bt709','-color_range','tv',
  '-c:v',codec,...quality,'-g','120','-bf','0','-fps_mode','passthrough']
}
// FFmpeg versions disagree on whether -thread_queue_size is an input option.
// Use the same pipe for the probe and export, with backpressure in Node.
export function pipeArgs(encoder){
 const hardware=encoder.name==='qsv'&&encoder.upload?['-init_hw_device','qsv=hw','-filter_hw_device','hw']:[]
 return ['-nostdin','-hide_banner','-loglevel','error','-xerror',...hardware,'-n','-f','image2pipe',
  '-framerate','60','-c:v','png','-i','pipe:0',...videoArgs(encoder.name,encoder),'-video_track_timescale','60000']
}
export function selectEncoder(request='auto'){
 if(request!=='auto'&&!Object.hasOwn(codecs,request))throw Error('编码器应为 auto、nvenc、qsv 或 cpu')
 const ffmpeg=mediaTool('ffmpeg')
 const probeFrame=execFileSync(ffmpeg,['-nostdin','-v','error','-f','lavfi','-i','color=c=gray:s=3840x2160:r=60',
  '-frames:v','1','-pix_fmt','rgb24','-c:v','png','-threads:v','2','-compression_level','1','-f','image2pipe','pipe:1'],
  {timeout:30000,windowsHide:true,stdio:'pipe',maxBuffer:4*1024*1024})
 const input=Buffer.concat(Array(4).fill(probeFrame))
 const failures=[]
 for(const name of request==='auto'?Object.keys(codecs):[request]){
  const variants=name==='qsv'?[true,false]:[false]
  for(const upload of variants)try{
   execFileSync(ffmpeg,[...pipeArgs({name,upload}),'-movflags','frag_keyframe+empty_moov','-f','mp4','pipe:1'],
    {input,timeout:30000,windowsHide:true,stdio:'pipe'})
   return {name,codec:codecs[name].codec,upload,failures}
  }catch(e){failures.push(name+(upload?' hwupload':'')+' '+(e.stderr?.toString().trim()||e.message).slice(0,500))}
 }
 throw Error('4K60 编码实测失败\n'+failures.join('\n'))
}

async function setup(page,source,timing,opts){
 const errors=[]
 page.on('pageerror',e=>errors.push(e.message))
 page.on('requestfailed',r=>{
  if(['script','stylesheet','font','image'].includes(r.resourceType()))errors.push('页面资源加载失败 '+r.resourceType())
 })
 await page.setViewport({width:1920,height:1080,deviceScaleFactor:2})
 await page.setOfflineMode(!opts.url)
 await page.goto(opts.url||pathToFileURL(source).href,{waitUntil:'domcontentloaded',timeout:30000})
 console.log('正在加载本地字体和图片')
 await page.evaluate(async (settleFrames,timelineWidth,timelineHeight,optsUrl)=>{
  await window.exportReady
  await document.fonts.ready
  for(const image of document.images)if(image.src)image.loading='eager'
  for(const v of document.querySelectorAll('video,audio')){v.pause();v.muted=true}
  if(typeof window.renderFrame!=='function'&&typeof window.seekTo==='function'){
   const until=performance.now()+30000
   while('siteReady' in window&&!window.siteReady){
    if(performance.now()>until)throw Error('Page siteReady timeout')
    await new Promise(resolve=>setTimeout(resolve,50))
   }
   const imageRoot=document.querySelector('#stage')||document.body
   const stageImages=[...imageRoot.querySelectorAll('img')].filter(image=>image.src&&!image.closest('.bannerCat'))
   if(document.querySelector('#screen')&&document.querySelector('#stage')){
    const screen=document.querySelector('#screen');screen.classList.add('wide','idle')
    if('muted' in window)window.muted=true
    const style=document.createElement('style');style.textContent='#screen.wide{position:fixed!important;left:0!important;top:0!important;height:'+timelineHeight+'px!important;width:100vw!important;border:none!important;border-radius:0!important;box-shadow:none!important}#stage{border-radius:0!important}#strip,#dock,#steps,#bufferNote,.tools{display:none!important}html,body{overflow:hidden!important}*,*::before,*::after{transition:none!important}';document.head.appendChild(style)
   }
   const exportAnimations=document.getAnimations();for(const animation of exportAnimations)animation.pause()
   window.renderFrame=async(frame,seconds)=>{
    if('siteReady' in window&&!window.siteReady)throw Error('Page siteReady is false')
    await window.seekTo(seconds,false,false,true)
    if(window.playing||window.stalled)throw Error('Page is still playing or stalled')
    if(typeof window.t==='number'&&Math.abs(window.t-seconds)>1e-6)throw Error('Page time did not reach '+seconds)
    const animationTime=(typeof window.active?.start==='number'?seconds-window.active.start:seconds)*1000
    for(const animation of exportAnimations)animation.currentTime=animationTime
    await Promise.all(stageImages.filter(image=>!image.complete).map(image=>image.decode().catch(()=>{})))
    const broken=stageImages.find(image=>image.complete&&image.naturalWidth===0&&image.getClientRects().length)
    if(broken)throw Error('Visible image failed to decode at '+seconds)
   }
  }else if(!optsUrl){
   await Promise.all([...document.images].filter(i=>i.src).map(i=>i.decode()))
  }
  if(typeof window.renderFrame!=='function')throw Error('HTML must define window.renderFrame(frame, seconds) or window.seekTo(seconds)')
  window.seekExport=async n=>{
   const start=performance.now()
   await window.renderFrame(n,n/60)
   const drawn=performance.now()
   for(let i=0;i<settleFrames;i++)await new Promise(resolve=>requestAnimationFrame(resolve))
   return [drawn-start,performance.now()-drawn]
  }
 },opts.settleFrames??1,1920,1080,!!opts.url)
 const session=await page.createCDPSession()
 await session.send('Emulation.setDeviceMetricsOverride',{width:1920,height:1080,deviceScaleFactor:2,mobile:false})
 return async n=>{
  const [draw,paint]=await page.evaluate(n=>window.seekExport(n),n)
  timing.render+=draw
  timing.paintWait+=paint
  const start=performance.now()
  let data
  const screenshot={format:'png',fromSurface:true,clip:{x:0,y:0,width:1920,height:1080,scale:1}}
  try{
   ({data}=await session.send('Page.captureScreenshot',{...screenshot,optimizeForSpeed:true}))
  }catch(e){
   if(!/optimizeForSpeed|unknown parameter/i.test(String(e)))throw e
   ;({data}=await session.send('Page.captureScreenshot',screenshot))
  }
  timing.screenshot+=performance.now()-start
  if(errors.length)throw Error(errors[0])
  const png=Buffer.from(data,'base64')
  if(png.readUInt32BE(16)!==3840||png.readUInt32BE(20)!==2160)throw Error('截图尺寸错误 '+png.readUInt32BE(16)+'x'+png.readUInt32BE(20))
  return png
 }
}

// Each worker owns its page. Bound memory to one batch and commit in frame order.
async function encodeScreenshot(env,source,raw,opts,log){
 const started=performance.now()
 const timing={render:0,paintWait:0,screenshot:0,pipe:0}
 const puppeteer=createRequire(import.meta.url)(env.puppeteer)
 const browsers=[]
 const gpuArgs=process.platform==='win32'
  ?['--enable-gpu-rasterization','--enable-zero-copy','--use-angle=d3d11','--disable-gpu-vsync']
  :['--enable-gpu-rasterization','--enable-zero-copy']
 const launch=()=>puppeteer.launch({executablePath:env.chrome,headless:true,protocolTimeout:45000,args:[
  '--mute-audio','--disable-background-networking','--disable-extensions','--no-first-run',
   '--disable-background-timer-throttling','--disable-backgrounding-occluded-windows','--disable-renderer-backgrounding',
   ...gpuArgs,'--force-color-profile=srgb']})
 let child,done,error
 try{
  const pages=[]
  // A hidden tab may suspend requestAnimationFrame even with timer throttling
  // disabled. Give each worker a foreground page in its own browser.
  for(let i=0;i<Math.min(opts.workers,opts.count);i++){
   const browser=await launch()
   browsers.push(browser)
   pages.push(await setup(await browser.newPage(),source,timing,opts))
  }
  const args=[...pipeArgs(env.encoder),raw]
  fs.writeFileSync(log,JSON.stringify(args.slice(0,-1))+'\n',{flag:'wx'})
  child=spawn(mediaTool('ffmpeg'),args,{windowsHide:true,stdio:['pipe','ignore','pipe']})
  child.stderr.on('data',b=>fs.appendFileSync(log,b))
  child.stdin.on('error',e=>{error=e})
  done=once(child,'close').then(([code])=>{if(code!==0)error=Error('编码失败，请查看 '+log)},e=>{error=e})
  let last,repeats=0
  const ready=performance.now()
  for(let i=0;i<opts.count;i+=pages.length){
   const batch=await Promise.all(pages.slice(0,opts.count-i).map((get,k)=>get(opts.start+i+k)))
   for(const png of batch){
    if(error)throw error
    if(last&&png.length===last.length&&png.equals(last))repeats++
    last=png
    const sent=performance.now()
    await new Promise((ok,fail)=>child.stdin.write(png,e=>e?fail(e):ok()))
    timing.pipe+=performance.now()-sent
   }
   if(i%120===0)console.log(env.encoder.codec,i+batch.length,'/',opts.count)
  }
  child.stdin.end()
  await done
  if(error)throw error
  const elapsed=performance.now()-ready
  const meanMs=Object.fromEntries(Object.entries(timing).map(([k,v])=>[k,+(v/opts.count).toFixed(2)]))
  return {backend:'screenshot',encoder:env.encoder.codec,upload:env.encoder.upload,args,identicalAdjacentScreenshots:repeats,performance:{
   startupMs:Math.round(ready-started),captureMs:Math.round(elapsed),fps:+(1000*opts.count/elapsed).toFixed(2),meanMs
  }}
 }finally{
  if(child&&child.exitCode===null)child.kill()
  await done
  await Promise.all(browsers.map(b=>b.close()))
 }
}


// Also used by hosts that supply their own timeline, audio and validation.
export async function encodeOffline(env,source,raw,opts,log){
 const backend=opts.backend??env.backend??'auto'
 const encoder=opts.encoder??env.encoder?.name??'auto'
 const runtime=resolveRuntime({...env,backend,encoder})
 requireBackend(runtime)
 let fallback
 if(runtime.selected==='shared-texture'){
  const h264=raw+'.h264'
  const start=performance.now()
  must(!fs.existsSync(h264)&&!fs.existsSync(raw),'临时输出已存在')
  let report
  try{
   report=await exportSharedTexture({html:source,url:opts.url,raw:h264,start:opts.start,count:opts.count,
    settleFrames:opts.sharedTextureSettleFrames??0,scale:opts.sharedTextureScale??2,
    encoder,electron:runtime.electron,bridge:runtime.bridge})
  }catch(error){
   // Do not hide a failed frame or a partial hardware bitstream by re-rendering.
   if(backend!=='auto'||!runtime.canScreenshot||fs.existsSync(h264))throw error
   fallback=error.message
   console.warn('共享纹理初始化失败，改用截图。',fallback)
  }
  if(report){
   muxElementaryH264(h264,raw)
   fs.unlinkSync(h264)
   report.performance.withLaunchAndMuxMs=Math.round(performance.now()-start)
   fs.writeFileSync(log,JSON.stringify(report,null,2)+'\n',{flag:'wx'})
   return report
  }
 }
 const profile=env.encoder?.codec?env.encoder:selectEncoder(encoder)
 if(profile.name==='cpu'&&encoder==='auto')console.warn('硬编不可用，改用 CPU',profile.failures)
 const result=await encodeScreenshot({...runtime,encoder:profile},source,raw,opts,log)
 return {...result,...(fallback?{fallback}:{})}
}

/** Export a half-open interval. Only publish an MP4 after full validation. */
export async function exportHtml({html,url,output,start=0,end,audio,encoder='auto',workers=1,settleFrames=1,
 backend='auto',electron,sharedTextureBridge,sharedTextureScale=2,sharedTextureSettleFrames=0,chrome,moduleRoot}){
 const began=performance.now()
 must(Number.isSafeInteger(start)&&Number.isSafeInteger(end)&&start>=0&&end>start,'无效帧区间')
 must(Number.isInteger(workers)&&workers>=1&&workers<=4,'workers 取值 1 到 4')
 must((url&&/^https?:\/\//i.test(url))||(html&&fs.existsSync(html)&&fs.statSync(html).isFile()),'缺少 HTML 或 URL')
 must(output.endsWith('.mp4')&&!fs.existsSync(output),'输出应为新的 .mp4 文件')
 must(Number.isInteger(settleFrames)&&settleFrames>=0&&settleFrames<=2,'settleFrames must be 0, 1 or 2')
 must(Number.isInteger(sharedTextureScale)&&sharedTextureScale>=1&&sharedTextureScale<=4,'sharedTextureScale must be 1..4')
 must(Number.isInteger(sharedTextureSettleFrames)&&sharedTextureSettleFrames>=0&&sharedTextureSettleFrames<=2,'sharedTextureSettleFrames must be 0..2')
 mediaTool('ffmpeg')
 mediaTool('ffprobe')
 const env={chrome,moduleRoot,electron,sharedTextureBridge}
 requireBackend(resolveRuntime({...env,backend,encoder}))
 if(audio){
  const stream=probe(audio).streams.find(s=>s.codec_type==='audio')
  must(stream&&Number(stream.duration)*60>=end-1,'音轨未覆盖导出区间')
 }
 const opts={url,start,count:end-start,workers,settleFrames,backend,encoder,sharedTextureScale,sharedTextureSettleFrames}
 const dir=path.dirname(path.resolve(output))
 fs.mkdirSync(dir,{recursive:true})
 const job=fs.mkdtempSync(path.join(dir,'.html-export-'))
 const raw=path.join(job,'rendering.mp4'),log=path.join(job,'render.log')
 try{
  const capture=await encodeOffline(env,html&&path.resolve(html),raw,opts,log)
  const {tmp,streams}=finishVideo(raw,audio&&path.resolve(audio),opts,job)
  fs.copyFileSync(tmp,output,fs.constants.COPYFILE_EXCL)
  for(const file of [tmp,raw,log])fs.unlinkSync(file)
  fs.rmdirSync(job)
  const totalMs=Math.round(performance.now()-began)
  return {backend:capture.backend,encoder:capture.encoder,device:capture.device,upload:capture.upload,
   repeated:capture.identicalAdjacentScreenshots??capture.repeated??null,
   verifiedMarkers:capture.verifiedMarkers,misses:capture.misses,fallback:capture.fallback,
   performance:{...capture.performance,totalMs,totalFps:+(opts.count*1000/totalMs).toFixed(2)},streams}
 }catch(e){
  console.error('检查临时目录',job)
  throw e
 }
}
