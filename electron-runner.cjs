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
const {preparePage}=require('./page.cjs')
const path=require('node:path')
const {pathToFileURL}=require('node:url')
const {performance}=require('node:perf_hooks')

const opts=JSON.parse(process.env.HTML_EXPORT_OPTIONS||'{}')
if(process.env.HTML_EXPORT_PROFILE)app.setPath('userData',process.env.HTML_EXPORT_PROFILE)
const {html,url,raw,width=3840,height=2160,scale=2,start=0,count=1,settleFrames=1,rate,fps=60}=opts
if((!html&&!url)||!raw||!Number.isSafeInteger(width)||width<2||width%2||!Number.isSafeInteger(height)||height<2||height%2||
   !Number.isSafeInteger(scale)||!Number.isSafeInteger(start)||!Number.isSafeInteger(count)||
   !Number.isSafeInteger(fps)||fps<1||fps>1000||count<1||scale<1||scale>4)
  throw Error('Invalid shared-texture options')
const paintRate=Number.isSafeInteger(rate)&&rate>0?rate:Math.max(60,Math.min(240,fps*2))
let bridge,acquire,fastBridge,content,selectedEncoder
function loadBridge(){
  const loaded=require(path.resolve(opts.bridge))
  bridge=typeof loaded.create==='function'?loaded.create(opts):(loaded.default||loaded)
  for(const name of ['submit','drain','abort'])
    if(typeof bridge[name]!=='function')throw Error('Shared texture bridge lacks '+name+'()')
  fastBridge=typeof bridge.acquire!=='function'&&typeof bridge.acquireFast==='function'
  acquire=fastBridge?bridge.acquireFast:bridge.acquire
  if(typeof acquire!=='function')throw Error('Shared texture bridge lacks acquire() or acquireFast()')
  if(!fastBridge&&start+count>0x1000000)throw Error('Frame range exceeds 24-bit marker capacity')
  try{
    const reported=typeof bridge.getEncoder==='function'?bridge.getEncoder():bridge.encoder
    if(typeof reported==='string'&&reported)selectedEncoder=reported
  }catch{}
}

const dir=path.dirname(path.resolve(raw))
if(!fs.existsSync(dir))fs.mkdirSync(dir,{recursive:true})
let fd,win,done=false,pending=null,accepted=0,packets=0,events=0,misses=0,device=null
let firstTime=0,lastTime=0,deadline=0
const sums={holdMs:0,gapMs:0,copyMs:0,encodeMs:0}
const now=()=>performance.now()
function emit(value){process.stdout.write(JSON.stringify(value)+'\n',()=>finish(0))}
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
const exitCode=code=>Number.isInteger(code)?`${code} (0x${(code>>>0).toString(16).padStart(8,'0')})`:'unknown'
app.on('child-process-gone',(_event,details)=>{
  stage(`${details.type} ${details.reason} exitCode=${exitCode(details.exitCode)}`)
})
function writePacket(value){
  if(!value?.packet)return
  if(value.packetIndex!==packets)throw Error('Non-contiguous bridge packet')
  const data=Buffer.isBuffer(value.packet)?value.packet:Buffer.from(value.packet)
  for(let offset=0;offset<data.length;){
    const wrote=fs.writeSync(fd,data,offset,data.length-offset)
    if(!wrote)throw Error('Short write to H.264 stream')
    offset+=wrote
  }
  ++packets
}
function finish(code,error){
  if(done)return
  done=true
  clearInterval(timer)
  if(code){try{bridge?.abort?.()}catch{};process.stderr.write(describe(error)+'\n')}
  if(fd!==undefined){try{fs.closeSync(fd)}catch{};fd=undefined}
  if(win&&!win.isDestroyed()){try{win.webContents.stopPainting()}catch{};try{win.destroy()}catch{}}
  app.exit(code)
}
process.on('uncaughtException',e=>finish(1,e))
process.on('unhandledRejection',e=>finish(1,e))
const timer=setInterval(()=>{
  if(!firstTime&&now()>startupDeadline)finish(1,Error('shared-texture initialization timeout'))
  if(pending!==null&&now()>deadline)finish(1,Error('shared-texture frame timeout at '+pending.id))
},200)
const startupDeadline=now()+45000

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
    const meanMs=Object.fromEntries(Object.entries(sums)
      .map(([key,total])=>[key,+(total/Math.max(1,accepted)).toFixed(3)]))
    emit({backend:'shared-texture',encoder:selectedEncoder||bridge.encoder||opts.encoder||'external',device:device||bridge.device,frames:accepted,packets,
      events,misses,renderFps:accepted*1000/Math.max(1,elapsed),
      performance:{captureMs:Math.round(elapsed),fps:+(accepted*1000/Math.max(1,elapsed)).toFixed(2),meanMs},
      scale,verifiedMarkers:fastBridge?null:accepted})
  }catch(e){finish(1,e)}
}

function next(){
  if(done||pending!==null)return
  if(accepted===count)return setImmediate(complete)
  const id=start+accepted
  pending={id,ready:!fastBridge};deadline=now()+12000
  content.executeJavaScript('window.__htmlExportStep('+id+')')
    .then(([observed])=>{
      if(observed!==id)throw Error('Invalid frame acknowledgement')
      if(done||pending?.id!==id)return
      pending.ready=true
      if(fastBridge)win.webContents.invalidate()
    })
    .catch(e=>finish(1,e))
}

function onPaint(event){
  const texture=event.texture
  if(!texture)return
  const entered=now();let released=false
  try{
    if(done||!pending?.ready)return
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
    if(!device&&result&&result.vendor!==undefined)
      device={vendor:Number(result.vendor).toString(16),adapter:result.adapter,
        luid:Number(result.luidHi).toString(16)+':'+Number(result.luidLo).toString(16)}
    const observed=Number(result?.observed)
    if(observed!==id){++misses;return}
    const encoded=bridge.submit()
    writePacket(encoded)
    const at=now()
    sums.holdMs+=at-entered
    sums.gapMs+=lastTime?at-lastTime:0
    sums.copyMs+=Number(result?.copyMs||0)
    sums.encodeMs+=Number(encoded?.encodeMs||0)
    lastTime=at
    ++accepted
    pending=null
  }catch(e){pending=null;setImmediate(()=>finish(1,e));return}
  finally{if(texture&&!released){try{texture.release()}catch{}}}
  if(!done&&pending===null)next()
}

app.commandLine.appendSwitch('no-proxy-server')
app.commandLine.appendSwitch('mute-audio')
app.commandLine.appendSwitch('disable-background-timer-throttling')
app.commandLine.appendSwitch('disable-renderer-backgrounding')
app.commandLine.appendSwitch('force-color-profile','srgb')
app.commandLine.appendSwitch('enable-gpu-rasterization')
app.commandLine.appendSwitch('enable-zero-copy')
app.commandLine.appendSwitch('disable-gpu-vsync')
// Keep the hidden window independent of the desktop DPI. The OSR scale
// below controls pixel density, including the verification strip.
if(process.platform==='win32')app.commandLine.appendSwitch('force-device-scale-factor','1')
if(process.platform==='win32')app.commandLine.appendSwitch('use-angle','d3d11')
app.whenReady().then(async()=>{
  stage('electron ready')
  // Load after installing the error handlers. An uncaught native module
  // load failure otherwise opens a modal dialog in headless Electron.
  loadBridge()
  const ses=session.fromPartition('html-frame-export-'+process.pid)
  await ses.setProxy({mode:'direct'})
  ses.setPermissionRequestHandler((_wc,_permission,callback)=>callback(false))
  const origin=url?new URL(url).origin:null
  if(url&&!['127.0.0.1','localhost','[::1]'].includes(new URL(url).hostname))
    throw Error('Expected a loopback timeline URL')
  const hostFile=path.join(app.getPath('userData'),'capture.html')
  const hostURL=pathToFileURL(hostFile).href
  ses.webRequest.onBeforeRequest((details,callback)=>{
    const u=new URL(details.url)
    const local=!!url&&u.origin===origin&&details.method==='GET'&&
      !/\/(proxy|media|video|stream|audio)(\/|\?|$)/i.test(u.pathname)
    const allow=local||u.protocol==='data:'||u.protocol==='blob:'||(u.protocol==='file:'&&(!url||u.href===hostURL))
    callback({cancel:!allow})
  })
  // The trusted loopback timeline may send X-Frame-Options: DENY. Electron's
  // offscreen renderer treats the page as an embedded document, so remove only
  // that header for the explicitly supplied local origin. Keep all other
  // response headers and external requests unchanged.
  ses.webRequest.onHeadersReceived((details,callback)=>{
    const u=new URL(details.url)
    if(url&&u.origin===origin&&details.responseHeaders){
      const responseHeaders={...details.responseHeaders}
      for(const key of Object.keys(responseHeaders))
        if(key.toLowerCase()==='x-frame-options')delete responseHeaders[key]
      callback({responseHeaders})
    }else callback({})
  })
  win=new BrowserWindow({show:false,frame:false,useContentSize:true,enableLargerThanScreen:true,
    width:width/scale,height:height/scale+(fastBridge?0:8),
    webPreferences:{session:ses,offscreen:{useSharedTexture:true,deviceScaleFactor:scale},
      backgroundThrottling:false,contextIsolation:true,nodeIntegration:false,sandbox:true}})
  win.webContents.setAudioMuted(true)
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}))
  win.webContents.on('render-process-gone',(_event,details)=>
    finish(1,Error('Renderer '+details.reason+' exitCode='+exitCode(details.exitCode))))
  win.webContents.on('paint',onPaint)
  win.webContents.setFrameRate(paintRate)
  win.webContents.startPainting()
  const target=url||pathToFileURL(path.resolve(html)).href
  stage('loading page')
  if(fastBridge){
    await win.loadURL(target)
    content=win.webContents.mainFrame
  }else{
    // Keep the barcode outside the page viewport. Adding 8px to the page
    // itself moves fixed footers, vh units and responsive canvas drawings.
    const shell=`<!doctype html><meta charset="utf-8"><style>
      *{margin:0;border:0;display:block}head,script{display:none}body{overflow:hidden}
      iframe{width:${width/scale}px;height:${height/scale}px}
      canvas{width:256px;height:8px}</style>
      <iframe></iframe><canvas width="${256*scale}" height="${8*scale}"></canvas>
      <script>
      const ctx=document.querySelector('canvas').getContext('2d',{alpha:false})
      window.drawExportMarker=id=>{
        const code=0xa5000000|id,cell=8*devicePixelRatio
        for(let bit=0;bit<32;bit++){ctx.fillStyle=(code>>>bit)&1?'#fff':'#000';ctx.fillRect(cell*bit,0,cell,8*devicePixelRatio)}
      }
      </script>`
    if(url){
      const scheme=new URL(url).protocol.slice(0,-1)
      const shellURL=origin+'/.html-frame-export-'+process.pid
      ses.protocol.handle(scheme,req=>req.url===shellURL
        ?new Response(shell,{headers:{'Content-Type':'text/html','Cache-Control':'no-store'}})
        :new Response(null,{status:404}))
      try{await win.loadURL(shellURL)}finally{ses.protocol.unhandle(scheme)}
    }else{
      fs.writeFileSync(hostFile,shell,{flag:'wx'})
      await win.loadURL(hostURL)
    }
    await win.webContents.executeJavaScript(`new Promise(resolve=>{
      const frame=document.querySelector('iframe')
      frame.onload=()=>resolve(true)
      frame.src=${JSON.stringify(target)}
    })`)
    content=win.webContents.mainFrame.frames[0]
    if(!content)throw Error('No capture frame in offscreen window')
  }
  stage('page loaded')
  stage('installing frame adapter')
  const config={height:height/scale,fps,localFile:!url,settle:settleFrames,mark:!fastBridge}
  await content.executeJavaScript('('+preparePage.toString()+')('+JSON.stringify(config)+')')
  stage('frame adapter ready')
  fd=fs.openSync(raw,'wx')
  firstTime=now()
  next()
}).catch(e=>finish(1,e))
