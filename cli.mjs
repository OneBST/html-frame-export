#!/usr/bin/env node
import {parseArgs} from 'node:util'
import {exportHtml} from './index.mjs'
const {values,positionals}=parseArgs({allowPositionals:true,options:{
 start:{type:'string',default:'0'},end:{type:'string'},encoder:{type:'string'},
 workers:{type:'string',default:'1'},audio:{type:'string'},help:{type:'boolean'}
}})
if(values.help||positionals.length!==2||!values.end){
 console.log('html-frame-export input.html output.mp4 --end N [--start N] [--audio master.wav] [--encoder auto|qsv|nvenc|cpu] [--workers 1..4]')
 if(!values.help)process.exitCode=2
}else{
 const [html,output]=positionals
 const {encoder,repeated,streams,performance}=await exportHtml({...values,html,output,start:Number(values.start),end:Number(values.end),workers:Number(values.workers)})
 console.log({encoder,repeated,frames:streams.decodedFrames,samples:streams.decodedSamples,performance})
}
