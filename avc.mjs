import fs from 'node:fs'
import {execFileSync} from 'node:child_process'
import {mediaTool} from './runtime.mjs'

// Opt-in helper for a trusted host staging small local constant-rate AVC clips.
// Return a JS expression for the host's private HTML, never a public asset.
export function avcSource(file,options={}){
 const {maxBytes=64*1024*1024}=options
 const size=fs.statSync(file).size
 if(!size||size>maxBytes)throw Error('Clip exceeds the inline AVC budget')
 const probe=(args)=>JSON.parse(execFileSync(mediaTool('ffprobe',process.env,options),
  ['-v','error','-select_streams','v:0',...args,'-of','json','-i',file],
  {maxBuffer:16*1024*1024,timeout:30000,windowsHide:true,stdio:'pipe'}))
 const {streams:[s]}=probe(['-show_entries','stream=codec_name,width,height,start_time,avg_frame_rate,time_base,extradata,sample_aspect_ratio,field_order:stream_side_data=rotation','-show_data'])
 if(s?.codec_name!=='h264'||Number(s.start_time)!==0||s.field_order!=='progressive'||!['1:1','N/A',undefined].includes(s.sample_aspect_ratio)
    ||s.side_data_list?.some(v=>v.rotation))throw Error('Expected unrotated AVC with square pixels and zero start')
 const hex=s.extradata.trim().split('\n').map(line=>line.slice(10,49).replaceAll(' ','')).join('')
 const header=Buffer.from(hex,'hex')
 if(header.length<7||header[0]!==1)throw Error('No avcC decoder configuration')
 const rate=text=>{const [n,d]=text.split('/').map(Number);return n/d}
 const fps=rate(s.avg_frame_rate),timeBase=rate(s.time_base)
 const {packets}=probe(['-show_entries','packet=pts,pos,size,flags'])
 const ids=new Set()
 if(!(fps>0&&fps<=240)||!packets?.length||!packets[0].flags.includes('K'))throw Error('Expected seekable AVC')
 let total=0
 const frames=packets.map(p=>{
  const pts=p.pts*timeBase*fps,id=Math.round(pts),pos=Number(p.pos),bytes=Number(p.size)
  if(!Number.isSafeInteger(id)||Math.abs(id-pts)>.001||id<0||id>=packets.length||ids.has(id)||
     !Number.isSafeInteger(pos)||!Number.isSafeInteger(bytes)||pos<0||bytes<=0||pos+bytes>size)
    throw Error('Expected continuous constant-rate samples')
  total+=bytes
  if(total>size)throw Error('Overlapping or invalid MP4 samples')
  ids.add(id)
  return [id,pos,bytes,p.flags.includes('K')?1:0]
 })
 const body=fs.readFileSync(file)
 // Only embed the selected video packets. Do not copy container tags, audio or other tracks.
 let offset=0
 const payload=Buffer.concat(frames.map(frame=>{
  const data=body.subarray(frame[1],frame[1]+frame[2])
  frame[1]=offset;offset+=frame[2]
  return data
 }))
 const data={codec:'avc1.'+header.subarray(1,4).toString('hex'),width:s.width,height:s.height,
  fps,frames,header:header.toString('base64'),payload:payload.toString('base64')}
 return '('+makeSource.toString()+')('+JSON.stringify(data)+')'
}

// Browser-side code. Each reader owns a decoder, a canvas and a bounded
// display-order window. No media clock, per-frame seek or lossy proxy.
function makeSource(data){
 const {width,height,codec,fps,frames}=data
 const bytes=s=>Uint8Array.fromBase64?Uint8Array.fromBase64(s):Uint8Array.from(atob(s),c=>c.charCodeAt(0))
 const config={codec,codedWidth:width,codedHeight:height,description:bytes(data.header),optimizeForLatency:true}
 let payload
 return async function createReader(){
  if(!globalThis.VideoDecoder||!(await VideoDecoder.isConfigSupported(config)).supported)return null
  payload??=bytes(data.payload)
  const canvas=document.createElement('canvas')
  canvas.width=width;canvas.height=height
  const ctx=canvas.getContext('2d',{alpha:false})
  const ts=i=>Math.round(i*1e6/fps)
  let next=0,last=-1,want=0,decoder,issue,wake,timer
  const pool=new Map()
  function close(){
   if(decoder&&decoder.state!=='closed')decoder.close()
   decoder=null;last=-1;issue=null
   for(const frame of pool.values())frame.close()
   pool.clear()
   clearTimeout(timer)
  }
  function open(){
   close()
   next=0
   for(let k=0;k<frames.length;k++)if(frames[k][3]&&frames[k][0]<=want)next=k
   decoder=new VideoDecoder({
    output(frame){
     const id=Math.round(frame.timestamp*fps/1e6)
     if(id<want)frame.close()
     else pool.set(id,frame)
     if(id===want)wake?.()
    },
    error(e){issue=e;wake?.()}
   })
   decoder.configure(config)
  }
  async function draw(seconds){
   const id=Math.min(frames.length-1,Math.max(0,Math.floor(seconds*fps+1e-6)))
   if(!Number.isFinite(id))throw Error('Invalid frame time')
   if(last===id)return
   want=id
   if(!decoder||id<last||id>last+32)open()
   for(const [key,frame] of pool)if(key<want){frame.close();pool.delete(key)}
   while(next<frames.length&&next<want+12){
    const [index,offset,size,key]=frames[next++]
    decoder.decode(new EncodedVideoChunk({type:key?'key':'delta',timestamp:ts(index),
     duration:ts(index+1)-ts(index),data:payload.subarray(offset,offset+size)}))
    if(next===frames.length){
     const active=decoder
     active.flush().catch(e=>{if(active===decoder){issue=e;wake?.()}})
    }
   }
   if(!pool.has(want)&&!issue)await new Promise(resolve=>{
    wake=resolve
    timer=setTimeout(resolve,3000)
   })
   clearTimeout(timer);wake=null
   if(issue)throw issue
   const frame=pool.get(want)
   if(!frame)throw Error('Missing decoded frame '+want)
   ctx.drawImage(frame,0,0,width,height)
   frame.close();pool.delete(want);last=want
  }
  return {canvas,draw,close,duration:frames.length/fps}
 }
}
