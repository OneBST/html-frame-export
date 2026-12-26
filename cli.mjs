#!/usr/bin/env node
import {parseArgs} from 'node:util'
import {fileURLToPath} from 'node:url'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {exportHtml,resolveRuntime,run} from './index.mjs'
import {windowsIntegrity} from './electron-shared-texture.mjs'

const usage=`html-frame-export input.html output.mp4 --end N [--url http://127.0.0.1:8767/] [--start N] [--audio master.wav]
  --backend auto|screenshot|shared-texture     --encoder auto|qsv|nvenc|cpu
  --workers 1..4  --settleFrames 0..2          --chrome FILE
  --electron FILE  --bridge FILE              --ffmpeg-bin DIR
  --runtime-root DIR  --config FILE           --module-root DIR
  --sharedTextureScale 1..4                   --sharedTextureSettleFrames 0..2
  --width PX --height PX --fps N              Output dimensions and frame rate
  --adapter LUID-or-bridge-device-id
  --print-runtime   Print resolved paths as JSON without starting a worker
  --doctor          Show runtime paths and verify an 8-frame export`
const strings=['url','audio','start','end','workers','settleFrames','backend','encoder','electron','bridge',
 'sharedTextureScale','sharedTextureSettleFrames','adapter','width','height','fps','chrome','ffmpeg-bin',
 'config','runtime-root','module-root']
async function main(){
 const {values:v,positionals}=parseArgs({allowPositionals:true,options:{
  ...Object.fromEntries(strings.map(key=>[key,{type:'string'}])),
  help:{type:'boolean',short:'h'},doctor:{type:'boolean'},'print-runtime':{type:'boolean'}
 }})
 if(v.help){console.log(usage);return}
 const opts={backend:v.backend,encoder:v.encoder,electron:v.electron,sharedTextureBridge:v.bridge,
  sharedTextureAdapter:v.adapter,chrome:v.chrome,config:v.config,runtimeRoot:v['runtime-root'],
  ffmpegBin:v['ffmpeg-bin'],moduleRoot:v['module-root']}
 for(const key of ['workers','settleFrames','sharedTextureScale','sharedTextureSettleFrames','width','height','fps'])
  if(v[key]!=null)opts[key]=Number(v[key])
 if(v['print-runtime']){
  if(v.doctor)throw Error('--print-runtime 只解析路径，请单独运行 --doctor 验证导出')
  console.log(JSON.stringify({...resolveRuntime(opts),windowsIntegrity:windowsIntegrity()},null,2))
  return
 }
 if(v.doctor){
  const rt=resolveRuntime(opts)
  console.log('Node',process.version,process.platform,process.arch)
  const integrity=windowsIntegrity()
  if(integrity)console.log('Windows integrity',integrity)
  if(process.env.HTML_EXPORT_NO_SANDBOX==='1')console.warn('HTML_EXPORT_NO_SANDBOX=1，当前未启用浏览器沙箱')
  if(rt.config)console.log('config',rt.config)
  console.log('runtimeRoot',rt.runtimeRoot)
  console.log('backend',rt.selected,'encoder',opts.encoder||'auto')
  for(const [key,where] of Object.entries({electron:'--electron / HTML_EXPORT_ELECTRON',
   bridge:'--bridge / HTML_EXPORT_SHARED_TEXTURE_BRIDGE',chrome:'--chrome / CHROME_PATH',puppeteer:'--module-root / PUPPETEER_ROOT'})){
   const requested=rt.requested[key==='puppeteer'?'moduleRoot':key]
   const optional=(rt.selected==='shared-texture')===['chrome','puppeteer'].includes(key)
   console.log(key,rt[key]||[(optional?'可选':'缺少'),requested,where].filter(Boolean).join(' '))
  }
  for(const tool of ['ffmpeg','ffprobe']){
   const version=run(tool,['-version'],undefined,opts).toString().split(/\s+/)[2]
   console.log(tool,rt[tool],version)
  }
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'html-frame-check-'))
  const output=path.join(dir,'test.mp4')
  const report=await exportHtml({...opts,html:fileURLToPath(new URL('example.html',import.meta.url)),output,start:0,end:8})
  console.log('OK',report.backend,report.encoder,report.device||'',report.streams.decodedFrames+' frames',
   report.verifiedMarkers==null?'':report.verifiedMarkers+' markers')
  fs.unlinkSync(output)
  fs.rmdirSync(dir)
  return
 }
 if(positionals.length!==2||!v.end)throw Error(usage)
 const [input,output]=positionals
 const html=v.url&&input==='-'?undefined:input
 const {encoder,repeated,backend,device,verifiedMarkers,misses,streams,performance}=await exportHtml({
  ...opts,html,url:v.url,output,audio:v.audio,start:Number(v.start??0),end:Number(v.end)
 })
 console.log({backend,encoder,device,repeated,verifiedMarkers,misses,frames:streams.decodedFrames,samples:streams.decodedSamples,performance})
}
main().catch(e=>{console.error(e.message);process.exitCode=1})
