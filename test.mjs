import test from 'node:test'
import assert from 'node:assert/strict'
import {exportHtml,selectEncoder,verifyStreams,muxArgs,videoArgs} from './index.mjs'

const video={codec_type:'video',codec_name:'h264',width:3840,height:2160,
 field_order:'progressive',avg_frame_rate:'60/1',r_frame_rate:'60/1',
 nb_frames:'60',pix_fmt:'yuv420p',duration:'1',start_time:'0'}
const audio={codec_type:'audio',codec_name:'aac',channels:2,sample_rate:'48000',duration:'1',start_time:'0'}

test('accept 60p with or without audio',()=>{
 assert.equal(verifyStreams({streams:[video]},60,false).audio,null)
 assert.equal(verifyStreams({streams:[video,audio]},60,true).video,video)
})
test('reject missing frames, incorrect resolution and audio mismatch',()=>{
 for(const override of [{nb_frames:'59'},{width:1920},{start_time:'1'},{r_frame_rate:'30/1'}]){
  assert.throws(()=>verifyStreams({streams:[{...video,...override}]},60,false))
 }
 assert.throws(()=>verifyStreams({streams:[video]},60,true))
 assert.throws(()=>verifyStreams({streams:[video,{...audio,channels:1}]},60,true))
})
test('audio selection is sample accurate',()=>{
 const args=muxArgs('master.wav',{start:60,count:120})
 assert.match(args[args.indexOf('-af')+1],/start_sample=48000:end_sample=144000/)
 assert.ok(muxArgs(null,{}).includes('-an'))
})

test('qsv uses a bounded hardware upload queue and settleFrames is configurable',()=>{
 assert.match(videoArgs('qsv',{upload:true}).join(' '),/hwupload/)
 assert.match(videoArgs('qsv',{upload:true}).join(' '),/extra_hw_frames/)
 assert.doesNotMatch(videoArgs('qsv',{upload:false}).join(' '),/hwupload/)
})
test('fail invalid requests before launching the browser',async()=>{
 for(const options of [{end:0},{end:1.5},{end:5,start:5},{end:1,workers:0},{end:1,workers:5}]){
  await assert.rejects(exportHtml(options),/帧区间|workers/)
 }
 assert.throws(()=>selectEncoder('unknown'),/编码器/)
})
