import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {execFileSync} from 'node:child_process'
import {exportHtml,selectEncoder,verifyStreams,muxArgs,videoArgs,pipeArgs,resolveRuntime} from './index.mjs'
import {mediaTool,requireBackend} from './runtime.mjs'
import {integrityLabel,workerHint} from './electron-shared-texture.mjs'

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
 const env={PATH:tmp,HTML_FRAME_EXPORT_RUNTIME:tmp}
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

function fixture(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'导出 tools-'))
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
 const put=(file,data='')=>{
  fs.mkdirSync(path.dirname(file),{recursive:true})
  fs.writeFileSync(file,data,{mode:0o700})
  return file
 }
 const exe=name=>process.platform==='win32'?name+'.exe':name
 function tools(root){
  return {
   electron:put(path.join(root,'electron',exe('electron'))),
   bridge:put(path.join(root,'intel','html-frame-export-qsv.cjs')),
   chrome:put(path.join(root,'chrome',exe('chrome'))),
   ffmpeg:put(path.join(root,'ffmpeg','bin',exe('ffmpeg'))),
   ffprobe:put(path.join(root,'ffmpeg','bin',exe('ffprobe')))
  }
 }
 return {dir,put,exe,tools}
}

test('an isolated copy uses its own runtime, ignoring the caller’s config and binaries',t=>{
 const {dir,put,tools}=fixture(t)
 const copy=path.join(dir,'exporter')
 const cwd=path.join(dir,'other project')
 const cli=path.join(copy,'cli.mjs')
 const expected=tools(path.join(copy,'runtime'))
 tools(path.join(cwd,'runtime'))
 put(path.join(cwd,'runtime.local.json'),'not JSON')
 const pkg=JSON.parse(fs.readFileSync(new URL('package.json',import.meta.url)))
 for(const file of pkg.files)put(path.join(copy,file),fs.readFileSync(new URL(file,import.meta.url)))
 const env={...process.env,PATH:''}
 for(const key of Object.keys(env))if(/^(HTML_EXPORT_|HTML_FRAME_EXPORT_|CHROME_PATH|PUPPETEER_ROOT)/i.test(key))delete env[key]
 const inspect=(...args)=>JSON.parse(execFileSync(process.execPath,[cli,'--print-runtime',...args],{cwd,env,windowsHide:true}))
 const rt=inspect()
 assert.equal(rt.config,null)
 assert.equal(rt.selected,'shared-texture')
 for(const [key,file] of Object.entries(expected))assert.equal(rt[key],file)
 const config=put(path.join(copy,'runtime.local.json'),'{"runtimeRoot":"../other project/runtime"}')
 const linked=inspect()
 assert.equal(linked.config,config)
 assert.equal(linked.runtimeRoot,path.join(cwd,'runtime'))
 assert.equal(inspect('--runtime-root','../exporter/runtime').ffmpeg,expected.ffmpeg)
})

test('JSON paths are file-relative, explicit components and roots have defined priority',t=>{
 const {dir,put,tools}=fixture(t)
 const root=path.join(dir,'完整 runtime')
 const kit=tools(root)
 const other=tools(path.join(dir,'alternate'))
 const config=put(path.join(dir,'settings','paths.json'),'\uFEFF'+JSON.stringify({
  runtimeRoot:'../完整 runtime',electron:'../alternate/electron/'+path.basename(other.electron),
  bridge:'../alternate/intel/html-frame-export-qsv.cjs',ffmpegBin:'../alternate/ffmpeg/bin',
  chrome:'../alternate/chrome/'+path.basename(other.chrome),moduleRoot:'../packages'
 }))
 const puppeteer=put(path.join(dir,'packages','node_modules','puppeteer-core','index.js'))
 const env={PATH:'',HTML_EXPORT_CONFIG:config}
 const configured=resolveRuntime({encoder:'qsv'},env)
 assert.equal(configured.config,config)
 assert.equal(configured.runtimeRoot,root)
 assert.equal(configured.puppeteer,puppeteer)
 for(const [key,file] of Object.entries(other))assert.equal(configured[key],file)
 assert.equal(mediaTool('ffprobe',env),other.ffprobe)
 assert.equal(mediaTool('ffmpeg',{PATH:''},{config}),other.ffmpeg)
 const override={...env,HTML_EXPORT_ELECTRON:kit.electron,HTML_EXPORT_FFMPEG_BIN:path.dirname(kit.ffmpeg)}
 assert.equal(resolveRuntime({},override).electron,kit.electron)
 assert.equal(resolveRuntime({electron:other.electron},override).electron,other.electron)
 assert.equal(mediaTool('ffprobe',override),kit.ffprobe)
 assert.equal(mediaTool('ffmpeg',override,{ffmpegBin:path.dirname(other.ffmpeg)}),other.ffmpeg)
 assert.equal(resolveRuntime({},{...env,HTML_FRAME_EXPORT_RUNTIME:root}).electron,kit.electron)
 const stale={...env,HTML_EXPORT_ELECTRON:other.electron,HTML_EXPORT_SHARED_TEXTURE_BRIDGE:other.bridge}
 const selected=resolveRuntime({runtimeRoot:root},stale)
 for(const [key,file] of Object.entries(kit))assert.equal(selected[key],file)
 assert.equal(resolveRuntime({runtimeRoot:root,electron:other.electron},stale).electron,other.electron)
})

test('vendor matching, invalid paths and incomplete FFmpeg pairs never silently switch tools',t=>{
 const {dir,tools,put}=fixture(t)
 const root=path.join(dir,'vendor; runtime')
 const kit=tools(root)
 const spare=tools(path.join(dir,'fallback'))
 const env={HTML_FRAME_EXPORT_RUNTIME:root,PATH:path.dirname(spare.ffprobe)}
 assert.equal(resolveRuntime({encoder:'auto'},env).bridge,kit.bridge)
 assert.equal(resolveRuntime({encoder:'nvenc'},env).bridge,null)
 const nvenc=put(path.join(root,'nvidia','html-frame-export-nvenc.cjs'))
 assert.equal(resolveRuntime({encoder:'nvenc'},env).bridge,nvenc)
 assert.equal(resolveRuntime({encoder:'qsv'},env).bridge,kit.bridge)
 assert.equal(resolveRuntime({encoder:'cpu'},env).selected,'screenshot')
 const missing=path.join(dir,'missing')
 assert.equal(resolveRuntime({sharedTextureBridge:missing},env).bridge,null)
 assert.equal(resolveRuntime({electron:missing},env).electron,null)
 fs.unlinkSync(kit.ffprobe)
 assert.equal(resolveRuntime({},env).ffprobe,null)
 assert.throws(()=>mediaTool('ffprobe',env),/ffprobe.*ffmpeg/)
 assert.throws(()=>resolveRuntime({runtimeRoot:missing},env),/--runtime-root/)
 assert.throws(()=>resolveRuntime({config:missing},env),/运行时配置/)
 for(const value of ['[', 'null', '[]','{"typo":1}','{"electron":2}','{"bridge":"  "}']){
  const config=put(path.join(dir,'invalid.json'),value)
  assert.throws(()=>resolveRuntime({config},env),/invalid.json/)
 }
})

test('worker diagnostics distinguish sandbox permissions, DLLs and generic launch errors',()=>{
 assert.match(workerHint('FATAL: install_dir_access.cc:52'),/icudtl.dat/)
 assert.match(workerHint('GPU crashed exitCode=-1073741515 (0xc0000135)'),/DLL/)
 assert.match(workerHint('Renderer launch-failed'),/退出码/)
 assert.equal(workerHint('Error: invalid frame'),'')
})

test('integrity diagnostics distinguish restricted agent and normal Windows sessions',()=>{
 assert.match(integrityLabel('S-1-16-4096'),/Low .*平台审批.*普通用户.*保留 Electron 沙箱/)
 assert.equal(integrityLabel('S-1-16-8192'),'Medium (S-1-16-8192)')
 assert.doesNotMatch(integrityLabel('S-1-16-12288'),/Medium/)
 assert.match(integrityLabel(),/无法读取/)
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
