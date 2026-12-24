import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {exportHtml,selectEncoder,verifyStreams,muxArgs,videoArgs,pipeArgs,resolveRuntime} from './index.mjs'
import {mediaTool,requireBackend} from './runtime.mjs'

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

test('QSV bounds async depth without passing decoder options to the encoder',()=>{
 assert.match(videoArgs('qsv',{upload:true}).join(' '),/hwupload/)
 for(const upload of [true,false]){
  const args=videoArgs('qsv',{upload})
  assert.ok(!args.includes('-extra_hw_frames'))
  assert.equal(args[args.indexOf('-async_depth')+1],'4')
 }
 assert.doesNotMatch(videoArgs('qsv',{upload:false}).join(' '),/hwupload/)
})
test('fail invalid requests before launching the browser',async()=>{
 for(const options of [{end:0},{end:1.5},{end:5,start:5},{end:1,workers:0},{end:1,workers:5}]){
  await assert.rejects(exportHtml(options),/帧区间|workers/)
 }
 assert.throws(()=>selectEncoder('unknown'),/编码器/)
})

test('probe and capture share a version-safe PNG pipe',()=>{
 for(const name of ['qsv','cpu','nvenc']){
  const args=pipeArgs({name,upload:true})
  assert.equal(args[args.indexOf('-i')+1],'pipe:0')
  assert.equal(args.includes('-filter_hw_device'),name==='qsv')
  assert.ok(!args.includes('-thread_queue_size'))
  assert.ok(!args.includes('-extra_hw_frames'))
 }
})

test('only configured files and exact names directly on PATH qualify',t=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'export paths-'))
 const sub=path.join(tmp,'sub')
 fs.mkdirSync(sub)
 const exe=name=>process.platform==='win32'?name+'.exe':name
 const electron=path.join(tmp,exe('electron'))
 const bridge=path.join(sub,'html-frame-export-qsv.cjs')
 const ffmpeg=path.join(sub,exe('ffmpeg'))
 const files=[electron,bridge,ffmpeg,path.join(tmp,'bridge.cjs')]
 t.after(()=>{for(const file of files)fs.unlinkSync(file);fs.rmdirSync(sub);fs.rmdirSync(tmp)})
 for(const file of files)fs.writeFileSync(file,'',{mode:0o700})
 const env={PATH:tmp}
 assert.equal(resolveRuntime({},env).selected,'screenshot')
 assert.throws(()=>mediaTool('ffmpeg',env),/HTML_EXPORT_FFMPEG_BIN/)
 assert.equal(mediaTool('ffmpeg',{...env,HTML_EXPORT_FFMPEG_BIN:sub}),ffmpeg)
 assert.equal(resolveRuntime({sharedTextureBridge:bridge},env).selected,'shared-texture')
 env.PATH+=path.delimiter+sub
 assert.equal(resolveRuntime({encoder:'qsv'},env).bridge,bridge)
 assert.equal(resolveRuntime({encoder:'nvenc'},env).bridge,null)
 assert.equal(resolveRuntime({encoder:'cpu'},env).selected,'screenshot')
 assert.equal(resolveRuntime({backend:'screenshot'},env).selected,'screenshot')
 const stale=path.join(tmp,'missing')
 assert.equal(resolveRuntime({electron:stale},env).selected,'screenshot')
 assert.throws(()=>requireBackend(resolveRuntime({backend:'shared-texture',electron:stale},env)),/--electron/)
 assert.throws(()=>resolveRuntime({backend:'typo'},env),/backend/)
})


test('output dimensions, frame rate and audio sampling are configurable',()=>{
 const custom={...video,width:1280,height:720,avg_frame_rate:'30/1',r_frame_rate:'30/1',nb_frames:'30',duration:'1'}
 assert.equal(verifyStreams({streams:[custom]},30,false,false,{width:1280,height:720,fps:30}).video,custom)
 const audioArgs=muxArgs('master.wav',{start:15,count:30,fps:30})
 assert.match(audioArgs[audioArgs.indexOf('-af')+1],/start_sample=24000:end_sample=72000/)
 assert.equal(videoArgs('cpu',{fps:30})[videoArgs('cpu',{fps:30}).indexOf('-g')+1],'60')
 assert.equal(pipeArgs({name:'cpu',upload:false},{fps:24})[pipeArgs({name:'cpu',upload:false},{fps:24}).indexOf('-framerate')+1],'24')
 assert.equal(pipeArgs({name:'cpu',upload:false},{fps:120})[pipeArgs({name:'cpu',upload:false},{fps:120}).indexOf('-video_track_timescale')+1],'120000')
 assert.match(pipeArgs({name:'qsv',upload:true,qsvDevice:'d3d11va'}).join(' '),/child_device_type=d3d11va/)
})

test('rejects invalid output dimensions and frame rates before runtime lookup',async()=>{
 for(const options of [{width:1279},{height:0},{fps:0},{fps:1001},{fps:1.5}])
  await assert.rejects(exportHtml({...options,end:1}),/width|height|fps/)
})
