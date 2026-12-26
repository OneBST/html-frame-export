// Opt-in end-to-end tests. Only synthetic pixels and a private loopback server.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import {once} from 'node:events'
import {avcSource,exportHtml,resolveRuntime,run} from './index.mjs'

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'html export checks-'))
const file=name=>path.join(dir,name)
const encoder=process.env.TEST_ENCODER||'auto'
const rt=resolveRuntime({encoder})
const width=Number(process.env.TEST_WIDTH||3840)
const height=Number(process.env.TEST_HEIGHT||2160)
const fps=Number(process.env.TEST_FPS||60)
const sources=[]
const page=`<!DOCTYPE html><meta charset="utf-8"><style>
body{margin:0;background:#365}canvas{display:block;width:100vw;height:100vh}
footer{position:fixed;inset:auto 0 0;height:6px;background:white}
</style><canvas width="${width}" height="${height}"></canvas><footer></footer>
<script>
const ctx=document.querySelector('canvas').getContext('2d')
window.renderFrame=async n=>{
 await Promise.resolve()
 ctx.fillStyle='#354555'
 ctx.fillRect(0,0,${width},${height})
 for(let i=0;i<16;i++){
  ctx.fillStyle=(n>>i)&1?'white':'black'
  ctx.fillRect(i*${width/16},0,${width/16},100)
 }
}
</script>`
const timeline=page+`<script>
window.siteReady=false
const icon=new Image()
icon.src=URL.createObjectURL(new Blob(['<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>'],{type:'image/svg+xml'}))
const paint=window.renderFrame
delete window.renderFrame
window.seekTo=async(seconds,resume,force,step)=>{
 if(resume||force||!step||!window.siteReady)throw Error('seekTo arguments or readiness')
 window.t=seconds
  await paint(Math.round(${fps}*seconds))
}
window.exportReady=icon.decode().then(()=>{setTimeout(()=>{window.siteReady=true},20)})
</script>`
const server=http.createServer((req,res)=>{
 if(req.url==='/not-found.png'){res.writeHead(404);res.end();return}
 res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','X-Frame-Options':'SAMEORIGIN'})
 res.end(req.url==='/broken'?page+'<img style="position:fixed;top:0;left:0" src="/not-found.png">':timeline+'<img hidden src="/not-found.png">')
})
function verifyPixels(output,expected,settings){
 // Independent of the internal frame number strip, which is cropped before encoding.
 const pixels=run('ffmpeg',['-v','error','-i',output,'-an','-vf','scale=16:'+settings.height+':flags=area,format=gray','-f','rawvideo','pipe:1'])
 const stride=16*settings.height
 assert.equal(pixels.length,stride*expected.length)
 expected.forEach((frame,i)=>{
  let observed=0
  for(let bit=0;bit<16;bit++)if(pixels[i*stride+60*16+bit]>128)observed|=1<<bit
  assert.equal(observed,frame,'wrong frame at output position '+i)
  assert.ok(pixels[i*stride+(settings.height-3)*16+12]>230,'clipped footer at frame '+frame)
 })
}
async function verify(name,opts,expected=Array.from({length:12},(_,i)=>251+i)){
 const output=file(name+'.mp4')
 const settings={encoder,html:file('test file.html'),start:251,end:251+expected.length,width,height,fps,...opts,output}
 const report=await exportHtml(settings)
 assert.equal(report.streams.decodedFrames,expected.length)
 if(opts.backend&&opts.backend!=='auto')assert.equal(report.backend,opts.backend)
 if(report.verifiedMarkers!=null)assert.equal(report.verifiedMarkers,expected.length)
 verifyPixels(output,expected,settings)
 await assert.rejects(exportHtml(settings),/输出应为新的/)
 console.log('PASS',name,report.backend,report.encoder,expected.length+' frames')
 return report
}
async function testAvc(){
 // A small CFR stream with B-frames, sampled out of order including the last frame.
 const frames=96,w=320,h=180,data=Buffer.alloc(frames*w*h,64)
 for(let i=0;i<frames;i++)for(let y=0;y<24;y++)for(let bit=0;bit<16;bit++){
  const start=(i*h+y)*w+bit*20
  data.fill((i>>bit)&1?235:16,start,start+20)
 }
 const input=file('test.mp4')
 run('ffmpeg',['-v','error','-f','rawvideo','-pix_fmt','gray','-s','320x180','-r','60','-i','pipe:0',
  '-c:v','libx264','-pix_fmt','yuv420p','-g','24','-bf','3','-x264-params','scenecut=0:b-adapt=0',input],data)
 const ids=[0,1,2,23,24,47,80,94,95,95,24,25,9,8,0,92]
 const html=file('reader.html')
 fs.writeFileSync(html,page+`<script>
 const ids=${JSON.stringify(ids)}
 const createReader=${avcSource(input)}
 window.exportReady=createReader().then(reader=>{
  if(!reader)throw Error('No AVC WebCodecs decoder')
  window.renderFrame=async i=>{
   await reader.draw(ids[i]/60)
   ctx.drawImage(reader.canvas,0,0,ctx.canvas.width,ctx.canvas.height)
  }
 })
 </script>`)
 await verify('AVC-random-access',{html,start:0,end:ids.length,backend:sources[0],fps:60},ids)
}
try{
 if(rt.shared)sources.push('shared-texture')
 if(rt.canScreenshot)sources.push('screenshot')
 assert.ok(sources.length,'Configure a backend first')
 fs.writeFileSync(file('test file.html'),page)
 server.listen(0,'127.0.0.1')
 await once(server,'listening')
 const url='http://127.0.0.1:'+server.address().port+'/?still=1'
 for(const backend of sources){
  await verify(backend+'-file',{backend})
  await verify(backend+'-url',{backend,url,html:undefined})
  const output=file(backend+'-broken.mp4')
  await assert.rejects(exportHtml({url:new URL('/broken',url).href,output,end:2,encoder,backend}),/Visible image failed to decode/)
  assert.ok(!fs.existsSync(output))
  console.log('PASS',backend,'missing visible image rejected')
 }
 if(rt.shared&&rt.canScreenshot){
  const broken=file('broken.cjs')
  fs.writeFileSync(broken,"throw Error('intentional bridge error')")
  const report=await verify('startup-fallback',{sharedTextureBridge:broken})
  assert.equal(report.backend,'screenshot')
  assert.match(report.fallback,/intentional bridge error/)
 }
 if(process.argv.includes('--avc'))await testAvc()
 for(const [name,body,error] of [
  ['black','<body style="background:black"><script>window.renderFrame=()=>{}</script>',/黑帧/],
  ['partial',page.replace('await Promise.resolve()',"if(n===2)throw Error('intentional frame error')"),/intentional frame error/]
 ]){
  const html=file(name+'.html'),output=file(name+'.mp4')
  fs.writeFileSync(html,body)
  await assert.rejects(exportHtml({html,encoder,output,start:0,end:4}),error)
  assert.ok(!fs.existsSync(output),'invalid output published')
  console.log('PASS',name,'rejected')
 }
}finally{
 server.close()
 fs.rmSync(dir,{recursive:true,force:true})
}
