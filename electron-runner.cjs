/*
 * Optional Electron shared-texture worker.
 *
 * Electron, the native bridge and its driver are deployment-time inputs.  The
 * npm package only ships this small protocol worker.  The bridge must expose
 * acquire(handle,w,h,scale,id), submit(), drain() and abort(), matching the
 * external native module contract documented in README.md.
 */
'use strict'
const {app,BrowserWindow,session}=require('electron')
const fs=require('node:fs')
const path=require('node:path')
const {pathToFileURL}=require('node:url')
const {performance}=require('node:perf_hooks')

const opts=JSON.parse(process.env.HTML_EXPORT_OPTIONS||'{}')
if(process.env.HTML_EXPORT_PROFILE)app.setPath('userData',process.env.HTML_EXPORT_PROFILE)
const {html,url,raw,width=3840,height=2160,scale=2,start=0,count=1,settleFrames=1,rate=120}=opts
if((!html&&!url)||!raw||!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||
   !Number.isSafeInteger(scale)||!Number.isSafeInteger(start)||!Number.isSafeInteger(count)||
   count<1||scale<1||scale>4)throw Error('Invalid shared-texture options')
const bridgePath=path.resolve(opts.bridge||'')
const loadedBridge=require(bridgePath)
const bridge=typeof loadedBridge.create==='function'
  ?loadedBridge.create(opts)
  :(loadedBridge.default||loadedBridge)
for(const name of ['submit','drain','abort'])
  if(typeof bridge[name]!=='function')throw Error('Shared texture bridge lacks '+name+'()')
const acquire=typeof bridge.acquireFast==='function'?bridge.acquireFast:bridge.acquire
const fastBridge=typeof bridge.acquireFast==='function'
if(typeof acquire!=='function')throw Error('Shared texture bridge lacks acquire() or acquireFast()')

const dir=path.dirname(path.resolve(raw))
if(!fs.existsSync(dir))fs.mkdirSync(dir,{recursive:true})
let fd,win,done=false,pending=null,accepted=0,packets=0,events=0,misses=0,lastPaint=null
let firstTime=0,lastTime=0,deadline=0
const timings=[]
const now=()=>performance.now()
function emit(value){process.stdout.write(JSON.stringify(value)+'\n')}
function describe(error){
  if(error instanceof Error)return error.stack||`${error.name}: ${error.message}`
  if(error&&typeof error==='object'){
    try{
      const names=Object.getOwnPropertyNames(error)
      const fields=Object.fromEntries(names.map(name=>[name,error[name]]))
      return JSON.stringify({type:error.constructor?.name||'Object',...fields},(key,value)=>typeof value==='bigint'?String(value):value,2)
    }catch{}
  }
  return String(error)
}
const stage=label=>process.stderr.write(`[html-frame-export] ${label}\n`)
function writePacket(value){
  if(!value?.packet)return
  if(value.packetIndex!==packets)throw Error('Non-contiguous bridge packet')
  const data=Buffer.isBuffer(value.packet)?value.packet:Buffer.from(value.packet)
  fs.writeSync(fd,data)
  ++packets
}
function finish(code,error){
  if(done)return
  done=true
  clearInterval(timer)
  if(code){try{bridge.abort()}catch{};process.stderr.write(describe(error)+'\n')}
  if(fd!==undefined){try{fs.closeSync(fd)}catch{};fd=undefined}
  if(win&&!win.isDestroyed()){try{win.webContents.stopPainting()}catch{};try{win.destroy()}catch{}}
  app.exit(code)
}
process.on('uncaughtException',e=>finish(1,e))
process.on('unhandledRejection',e=>finish(1,e))
const timer=setInterval(()=>{
  if(pending!==null&&now()>deadline)finish(1,Error('shared-texture frame timeout at '+pending.id))
},200)

async function complete(){
  try{
    for(;;){
      const value=bridge.drain()
      if(value?.packet)writePacket(value)
      else{
        if(value?.count!==accepted||packets!==accepted)throw Error('Truncated shared-texture output')
        break
      }
    }
    fs.fsyncSync(fd)
    const elapsed=now()-firstTime
    const meanMs=Object.fromEntries(['holdMs','gapMs','copyMs','encodeMs']
      .map(key=>[key,+((timings.reduce((sum,row)=>sum+Number(row[key]||0),0)/Math.max(1,timings.length)).toFixed(3))]))
    emit({backend:'shared-texture',encoder:opts.encoder||'external',frames:accepted,packets,
      events,misses,renderFps:accepted*1000/Math.max(1,elapsed),
      performance:{captureMs:Math.round(elapsed),fps:+(accepted*1000/Math.max(1,elapsed)).toFixed(2),meanMs},
      timings})
    finish(0)
  }catch(e){finish(1,e)}
}

function next(){
  if(done||pending!==null)return
  if(accepted===count)return setImmediate(complete)
  const id=start+accepted
  pending={id,at:now()};deadline=now()+12000
  win.webContents.executeJavaScript('window.__htmlExportStep('+id+','+(id/60)+','+settleFrames+')')
    .then(result=>{if(result!==id)throw Error('Invalid frame acknowledgement')})
    .catch(e=>finish(1,e))
}

function onPaint(event){
  const texture=event.texture
  if(!texture)return
  const entered=now();let released=false
  try{
    if(done||pending===null)return
    const info=texture.textureInfo
    const handle=info?.handle?.ntHandle
    if(!handle||handle.length!==8||info.widgetType!=='frame'||info.pixelFormat!=='bgra')
      throw Error('Missing BGRA shared texture handle')
    if(info.codedSize.width!==width||
       (info.codedSize.height!==height&&info.codedSize.height!==height+scale*8))
      throw Error('Shared texture size mismatch '+JSON.stringify(info.codedSize)+' expected '+width+'x'+(height+scale*8))
    ++events
    const id=pending.id
    const result=acquire.call(bridge,handle,width,height,scale,id)
    released=true
    texture.release()
    const observed=Number(result?.observed)
    if(observed!==id){++misses;return}
    const encoded=bridge.submit()
    writePacket(encoded)
    const at=now()
    timings.push({id,observed,paint:info.metadata?.frameCount??null,
      holdMs:+(at-entered).toFixed(3),gapMs:lastTime?+(at-lastTime).toFixed(3):0,
      copyMs:result?.copyMs??null,encodeMs:encoded?.encodeMs??null})
    lastTime=at
    ++accepted
    pending=null
  }catch(e){pending=null;setImmediate(()=>finish(1,e))}
  finally{if(texture&&!released){try{texture.release()}catch{}}}
  if(!done&&pending===null)next()
}

app.commandLine.appendSwitch('no-proxy-server')
app.commandLine.appendSwitch('mute-audio')
app.commandLine.appendSwitch('disable-background-timer-throttling')
app.commandLine.appendSwitch('disable-renderer-backgrounding')
app.commandLine.appendSwitch('force-color-profile','srgb')
app.whenReady().then(async()=>{
  stage('electron ready')
  const ses=session.fromPartition('html-frame-export-'+process.pid)
  await ses.setProxy({mode:'direct'})
  ses.setPermissionRequestHandler((_wc,_permission,callback)=>callback(false))
  ses.webRequest.onBeforeRequest((details,callback)=>{
    const u=new URL(details.url)
    const local=u.origin==='http://127.0.0.1:8767'&&details.method==='GET'&&
      !/\/(proxy|media|video|stream|audio)(\/|\?|$)/i.test(u.pathname)
    const allow=local||u.protocol==='data:'||u.protocol==='blob:'||(u.protocol==='file:'&&!url)
    callback({cancel:!allow})
  })
  win=new BrowserWindow({show:false,frame:false,useContentSize:true,enableLargerThanScreen:true,
    width:width/scale,height:height/scale+8,
    webPreferences:{session:ses,offscreen:{useSharedTexture:true,deviceScaleFactor:scale},
      backgroundThrottling:false,contextIsolation:true,nodeIntegration:false,sandbox:true}})
  win.webContents.setAudioMuted(true)
  win.webContents.on('render-process-gone',(_event,details)=>finish(1,Error('Renderer '+details.reason)))
  win.webContents.on('paint',onPaint)
  win.webContents.setFrameRate(rate)
  win.webContents.startPainting()
  stage('loading '+(url||html))
  await win.loadURL(url||pathToFileURL(path.resolve(html)).href)
  stage('page loaded')
  stage('installing frame adapter')
  await win.webContents.executeJavaScript(`(async (settleFrames,drawMarker,timelineWidth,timelineHeight)=>{try{
    await window.exportReady
    await document.fonts.ready
    for(const image of document.images)if(image.src)image.loading='eager'
    for(const media of document.querySelectorAll('video,audio')){media.pause();media.muted=true}
    const needsSeekAdapter=typeof window.renderFrame!=='function'&&typeof window.seekTo==='function'
    if(needsSeekAdapter){
      const until=performance.now()+30000
      while('siteReady' in window&&!window.siteReady){
        if(performance.now()>until)throw Error('Page siteReady timeout')
        await new Promise(resolve=>setTimeout(resolve,50))
      }
      window.renderFrame=async(_frame,seconds)=>{
        if('siteReady' in window&&!window.siteReady)throw Error('Page siteReady is false')
        window.seekTo(seconds,false,false,true)
        if(window.playing||window.stalled)throw Error('Page is still playing or stalled')
        if(typeof window.t==='number'&&Math.abs(window.t-seconds)>1e-6)
          throw Error('Page time did not reach '+seconds)
        const animationTime=(typeof window.active?.start==='number'?seconds-window.active.start:seconds)*1000
        for(const animation of exportAnimations)animation.currentTime=animationTime
        await Promise.all(stageImages.filter(image=>!image.complete).map(image=>image.decode().catch(()=>{})))
        const broken=stageImages.find(image=>image.complete&&image.naturalWidth===0&&image.getClientRects().length)
        if(broken){const r=broken.getBoundingClientRect();throw Error('Visible image failed to decode at '+seconds+' id='+broken.id+' src='+String(broken.currentSrc||broken.src).slice(0,240)+' rect='+[r.x,r.y,r.width,r.height].join(',')+' parent='+broken.parentElement?.id+' class='+broken.parentElement?.className+' outer='+broken.parentElement?.outerHTML?.slice(0,300))}
      }
    }
    if(typeof window.renderFrame!=='function')throw Error('HTML must define window.renderFrame(frame,seconds) or window.seekTo(seconds)')
    const imageRoot=document.querySelector('#stage')||document.body
    const stageImages=[...imageRoot.querySelectorAll('img')].filter(image=>image.src&&!image.closest('.bannerCat'))
    let exportAnimations=[]
    if(needsSeekAdapter&&document.querySelector('#screen')&&document.querySelector('#stage')){
      const screen=document.querySelector('#screen')
      screen.classList.add('wide','idle')
      if('muted' in window)window.muted=true
      const style=document.createElement('style')
      style.textContent='#screen.wide{position:fixed!important;left:0!important;top:0!important;height:'+timelineHeight+'px!important;width:100vw!important;border:none!important;border-radius:0!important;box-shadow:none!important}#stage{border-radius:0!important}#strip,#dock,#steps,#bufferNote,.tools{display:none!important}html,body{overflow:hidden!important}*,*::before,*::after{transition:none!important}'
      document.head.appendChild(style)
      exportAnimations=document.getAnimations()
      for(const animation of exportAnimations)animation.pause()
    }
    const mark=drawMarker?document.createElement('canvas'):null
    if(mark){
      mark.width=256*devicePixelRatio;mark.height=8*devicePixelRatio
      mark.style.cssText='display:block;position:fixed;left:0;bottom:0;width:256px;height:8px;z-index:2147483647;pointer-events:none'
      document.body.appendChild(mark)
    }
    const ctx=mark?.getContext('2d',{alpha:false})
    window.__htmlExportStep=async(id,seconds,settle)=>{
      await window.renderFrame(id,seconds)
      if(drawMarker){
        const code=0xa5000000|id,cell=8*devicePixelRatio
        for(let bit=0;bit<32;bit++){ctx.fillStyle=(code>>>bit)&1?'#fff':'#000';ctx.fillRect(cell*bit,0,cell,8*devicePixelRatio)}
      }
      for(let i=0;i<settle;i++)await new Promise(resolve=>requestAnimationFrame(resolve))
      return id
    }
    return true
    }catch(error){
      const detail=error?.stack||error?.message||(()=>{try{return JSON.stringify(error)}catch{return String(error)}})()
      throw Error('Page adapter setup failed: '+detail)
    }
  })(${JSON.stringify(settleFrames)},${JSON.stringify(!fastBridge)},${JSON.stringify(width/scale)},${JSON.stringify(height/scale)})`)
  stage('frame adapter ready')
  fd=fs.openSync(raw,'w')
  firstTime=now()
  next()
}).catch(e=>finish(1,e))
