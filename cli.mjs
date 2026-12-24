#!/usr/bin/env node
import {parseArgs} from 'node:util'
import {exportHtml} from './index.mjs'
const {values,positionals}=parseArgs({allowPositionals:true,options:{
 start:{type:'string',default:'0'},end:{type:'string'},encoder:{type:'string'},
 workers:{type:'string',default:'1'},settleFrames:{type:'string',default:'1'},audio:{type:'string'},
 backend:{type:'string',default:'auto'},electron:{type:'string'},bridge:{type:'string'},url:{type:'string'},sharedTextureScale:{type:'string',default:'3'},sharedTextureSettleFrames:{type:'string',default:'0'},help:{type:'boolean'}
}})
if(values.help||positionals.length!==2||!values.end){
 console.log('html-frame-export input.html output.mp4 --end N [--url http://127.0.0.1:8767/] [--start N] [--audio master.wav] [--encoder auto|qsv|nvenc|cpu] [--backend auto|screenshot|shared-texture] [--electron path] [--bridge path] [--sharedTextureScale 1..4] [--sharedTextureSettleFrames 0..2] [--workers 1..4] [--settleFrames 0..2]')
 if(!values.help)process.exitCode=2
}else{
 const [input,output]=positionals
 const html=values.url&&input==='-'?undefined:input
 const {encoder,repeated,backend,streams,performance}=await exportHtml({...values,html,output,
  sharedTextureBridge:values.bridge,sharedTextureScale:Number(values.sharedTextureScale),sharedTextureSettleFrames:Number(values.sharedTextureSettleFrames),start:Number(values.start),end:Number(values.end),workers:Number(values.workers),settleFrames:Number(values.settleFrames)})
 console.log({backend,encoder,repeated,frames:streams.decodedFrames,samples:streams.decodedSamples,performance})
}
