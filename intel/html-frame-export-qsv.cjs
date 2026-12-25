'use strict'
const gpu=require('./intel-vpl.node')
const {performance}=require('node:perf_hooks')
exports.create=({width,height,scale,encoder,start,count,fps})=>{
 if(!['qsv','auto'].includes(encoder))throw Error('This external bridge only supports Intel QSV')
 if(start<0||start+count>0x1000000)throw Error('Frame range exceeds marker capacity')
 const rate=Number(fps||60)
 if(!Number.isInteger(rate)||rate<1||rate>1000)throw Error('Invalid fps')
 const quality=Number(process.env.HTML_EXPORT_QSV_QUALITY||18)
 if(!Number.isInteger(quality)||quality<1||quality>51)throw Error('Invalid ICQ quality')
 const device=gpu.start(width,height,scale,quality,rate)
 let packets=0,stopped=false
 function stop(){ if(!stopped){gpu.close_encoder();stopped=true} }
 return {
  device,encoder:'h264_qsv',quality,
  acquire(handle,w,h,dpr,id){
   if(w!==width||h!==height||dpr!==scale)throw Error('Texture dimension mismatch')
   const begin=performance.now()
   const observed=gpu.take(handle,id)
   return {observed,copyMs:performance.now()-begin}
  },
  submit(){
   const begin=performance.now()
   const packet=gpu.submit()
   return {packet,packetIndex:packet?packets++:undefined,encodeMs:performance.now()-begin}
  },
  drain(){
   const packet=gpu.drain()
   if(packet)return {packet,packetIndex:packets++}
   stop()
   return {count:packets}
  },
  abort:stop
 }
}
