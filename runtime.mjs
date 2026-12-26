import fs from 'node:fs'
import path from 'node:path'
import {createRequire} from 'node:module'
import {fileURLToPath} from 'node:url'

const win=process.platform==='win32'
const exe=name=>win?name+'.exe':name
const here=fileURLToPath(new URL('.',import.meta.url))
const localConfig=path.join(here,'runtime.local.json')
const pathKeys=['runtimeRoot','electron','bridge','ffmpegBin','chrome','moduleRoot']
function usable(file,executable){
 try{
  if(!fs.statSync(file).isFile())return false
  if(executable&&!win)fs.accessSync(file,fs.constants.X_OK)
  return true
 }catch{return false}
}

// Check exact filenames only. Never recurse, consult the registry, execute a
// shell, or implicitly load native code from the current working directory.
export function locate(names,override,search=process.env.PATH||'',executable=true){
 if(override){
  const file=path.resolve(override)
  return usable(file,executable)?file:null
 }
 const dirs=Array.isArray(search)?search:search.split(path.delimiter).map(s=>s.replace(/^"|"$/g,'')).filter(s=>path.isAbsolute(s))
 for(const dir of new Set(dirs)){
  for(const name of names){
   const file=path.join(dir,name)
   if(usable(file,executable))return file
  }
 }
 return null
}
// Only load an implicit config next to this module. The caller's directory and
// the input document are not trusted locations for executables or native code.
function readConfig(explicit){
 const file=explicit?path.resolve(explicit):localConfig
 if(!explicit&&!fs.existsSync(file))return {}
 try{
  const values=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''))
  if(!values||typeof values!=='object'||Array.isArray(values))throw Error('需要 JSON 对象')
  for(const [key,value] of Object.entries(values)){
   if(!pathKeys.includes(key))throw Error('未知配置项 '+key)
   if(typeof value!=='string'||!value.trim())throw Error(key+' 应为非空路径')
   values[key]=path.resolve(path.dirname(file),value)
  }
  return {file,...values}
 }catch(e){throw Error('运行时配置 '+file+' 无效，'+e.message,{cause:e})}
}
function locations(options,env){
 const config=readConfig(options.config||env.HTML_EXPORT_CONFIG)
 const root=options.runtimeRoot||env.HTML_FRAME_EXPORT_RUNTIME||config.runtimeRoot
 const runtimeRoot=root?path.resolve(root):path.join(here,'runtime')
 if(root&&!fs.statSync(runtimeRoot,{throwIfNoEntry:false})?.isDirectory())
  throw Error('运行时根目录不存在或无效 '+runtimeRoot+'，请检查 --runtime-root 或 HTML_FRAME_EXPORT_RUNTIME')
 // A root selected for this invocation supersedes stale component paths in
 // lower-priority settings. Paths in the same layer can split the installation.
 function component(arg,variable,key){
  if(arg||options.runtimeRoot)return arg
  if(env[variable]||env.HTML_FRAME_EXPORT_RUNTIME)return env[variable]
  return config[key]
 }
 const bin=component(options.ffmpegBin,'HTML_EXPORT_FFMPEG_BIN','ffmpegBin')
 const localBin=path.join(runtimeRoot,'ffmpeg','bin')
 return {
  config:config.file||null,runtimeRoot,
  electron:component(options.electron,'HTML_EXPORT_ELECTRON','electron'),
  bridge:component(options.sharedTextureBridge,'HTML_EXPORT_SHARED_TEXTURE_BRIDGE','bridge'),
  // Do not silently mix ffprobe from PATH with a partial portable FFmpeg pair.
  ffmpegBin:bin?path.resolve(bin):fs.existsSync(localBin)?localBin:null,
  chrome:component(options.chrome,'CHROME_PATH','chrome'),
  moduleRoot:options.moduleRoot||env.PUPPETEER_ROOT||config.moduleRoot
 }
}
function findMedia(name,paths,env){
 const file=exe(name)
 return locate([file],paths.ffmpegBin&&path.join(paths.ffmpegBin,file),env.PATH||'')
}
export function mediaTool(name,env=process.env,options={}){
 const paths=locations(options,env)
 const found=findMedia(name,paths,env)
 if(!found)throw Error('找不到 '+name+(paths.ffmpegBin?'，目录 '+paths.ffmpegBin:'')+'，请设置 --ffmpeg-bin、HTML_EXPORT_FFMPEG_BIN 或 PATH')
 return found
}
export function puppeteerPath(root=process.env.PUPPETEER_ROOT){
 const base=root?path.resolve(root,'package.json'):import.meta.url
 try{return createRequire(base).resolve('puppeteer-core')}catch{return null}
}
export function resolveRuntime(options={},env=process.env){
 const {encoder='auto',backend='auto'}=options
 if(!['auto','qsv','nvenc','cpu'].includes(encoder))throw Error('编码器应为 auto、nvenc、qsv 或 cpu')
 if(!['auto','shared-texture','screenshot'].includes(backend))throw Error('backend must be auto, screenshot or shared-texture')
 const paths=locations(options,env)
 const {config,runtimeRoot}=paths
 const search=env.PATH||''
 const names=['bridge',...(encoder==='auto'?['nvenc','qsv']:[encoder])]
 const folders={bridge:'',qsv:'intel',nvenc:'nvidia'}
 const files=s=>['cjs','node'].map(ext=>'html-frame-export-'+s+'.'+ext)
 const portable=names.flatMap(s=>files(s).map(file=>path.join(folders[s]||'',file)))
 function find(override,folder,names,localNames=names,executable=true){
  if(override)return locate(names,override,'',executable)
  return locate(localNames,null,[path.join(runtimeRoot,folder)],executable)||locate(names,null,search,executable)
 }
 const electron=find(paths.electron,'electron',[exe('electron')])
 const bridge=find(paths.bridge,'',names.flatMap(files),portable,false)
 const chrome=find(paths.chrome,'chrome',['chrome','msedge','chromium','google-chrome','chromium-browser'].map(exe))
 const puppeteer=puppeteerPath(paths.moduleRoot||null)
 const ffmpeg=findMedia('ffmpeg',paths,env),ffprobe=findMedia('ffprobe',paths,env)
 const shared=!!(electron&&bridge&&encoder!=='cpu')
 const selected=backend==='auto'?(shared?'shared-texture':'screenshot'):backend
 return {config,runtimeRoot,ffmpeg,ffprobe,electron,bridge,chrome,puppeteer,shared,selected,
  canScreenshot:!!(chrome&&puppeteer),requested:paths}
}
export function requireBackend(runtime){
 if(runtime.selected==='shared-texture'&&!runtime.shared){
  const missing=['electron','bridge'].filter(k=>!runtime[k]).map(k=>'--'+k+' '+(runtime.requested?.[k]||'未找到'))
  throw Error('共享纹理需要 Electron 和匹配的硬件桥，请设置 --electron 与 --bridge 并选择 qsv、nvenc 或 auto'+
   (missing.length?'。'+missing.join('，'):''))
 }
 if(runtime.selected==='screenshot'&&!runtime.canScreenshot)
  throw Error('截图模式缺少 '+[!runtime.chrome&&'Chrome/Edge（--chrome 或 CHROME_PATH）',!runtime.puppeteer&&'puppeteer-core（PUPPETEER_ROOT）'].filter(Boolean).join('、'))
}
