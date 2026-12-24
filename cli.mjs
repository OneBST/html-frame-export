#!/usr/bin/env node
import {parseArgs} from 'node:util'
import {fileURLToPath} from 'node:url'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {exportHtml,resolveRuntime,run} from './index.mjs'

const usage=`html-frame-export input.html output.mp4 --end N [--url http://127.0.0.1:8767/] [--start N] [--audio master.wav]
  --backend auto|screenshot|shared-texture     --encoder auto|qsv|nvenc|cpu
  --workers 1..4  --settleFrames 0..2          --chrome FILE
  --electron FILE  --bridge FILE              --ffmpeg-bin DIR
  --sharedTextureScale 1..4                   --sharedTextureSettleFrames 0..2
  --width PX --height PX --fps N              Output dimensions and frame rate
  --adapter LUID-or-bridge-device-id
  --doctor   Check configured tools and export a short test clip`
const strings=['url','audio','start','end','workers','settleFrames','backend','encoder','electron','bridge',
 'sharedTextureScale','sharedTextureSettleFrames','adapter','width','height','fps','chrome','ffmpeg-bin']
async function main(){
 const {values:v,positionals}=parseArgs({allowPositionals:true,options:{
  ...Object.fromEntries(strings.map(key=>[key,{type:'string'}])),
  help:{type:'boolean',short:'h'},doctor:{type:'boolean'}
 }})
 if(v.help){console.log(usage);return}
 if(v['ffmpeg-bin'])process.env.HTML_EXPORT_FFMPEG_BIN=path.resolve(v['ffmpeg-bin'])
 const opts={backend:v.backend,encoder:v.encoder,electron:v.electron,sharedTextureBridge:v.bridge,
  sharedTextureAdapter:v.adapter,chrome:v.chrome}
 for(const key of ['workers','settleFrames','sharedTextureScale','sharedTextureSettleFrames','width','height','fps'])
  if(v[key]!=null)opts[key]=Number(v[key])
 if(v.doctor){
  const rt=resolveRuntime(opts)
  for(const [key,where] of Object.entries({electron:'--electron / HTML_EXPORT_ELECTRON',
   bridge:'--bridge / HTML_EXPORT_SHARED_TEXTURE_BRIDGE',chrome:'--chrome / CHROME_PATH',puppeteer:'PUPPETEER_ROOT / node_modules'})){
   console.log(key,rt[key]?'OK':'未检测到，可设置 '+where)
  }
  for(const tool of ['ffmpeg','ffprobe'])console.log(tool,run(tool,['-version']).toString().split(/\s+/)[2])
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'html-frame-check-'))
  const output=path.join(dir,'test.mp4')
  const report=await exportHtml({...opts,html:fileURLToPath(new URL('example.html',import.meta.url)),output,start:0,end:8})
  console.log('OK',report.backend,report.encoder,report.device||'',report.streams.decodedFrames+' frames')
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
