import fs from 'node:fs'
import path from 'node:path'
import {createRequire} from 'node:module'

const win=process.platform==='win32'
const exe=name=>win?name+'.exe':name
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
 const dirs=search.split(path.delimiter).map(s=>s.replace(/^"|"$/g,'')).filter(s=>path.isAbsolute(s))
 for(const dir of new Set(dirs)){
  for(const name of names){
   const file=path.join(dir,name)
   if(usable(file,executable))return file
  }
 }
 return null
}
export function mediaTool(name,env=process.env){
 const file=exe(name)
 const found=locate([file],env.HTML_EXPORT_FFMPEG_BIN&&path.join(env.HTML_EXPORT_FFMPEG_BIN,file),env.PATH)
 if(!found)throw Error('找不到 '+name+'，请设置 HTML_EXPORT_FFMPEG_BIN 或 PATH')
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
 const names=['bridge',...(encoder==='auto'?['nvenc','qsv']:[encoder])]
 const bridges=names.flatMap(s=>['cjs','node'].map(ext=>'html-frame-export-'+s+'.'+ext))
 const electron=locate([exe('electron')],options.electron||env.HTML_EXPORT_ELECTRON,env.PATH)
 const bridge=locate(bridges,options.sharedTextureBridge||env.HTML_EXPORT_SHARED_TEXTURE_BRIDGE,env.PATH,false)
 const chrome=locate(['chrome','msedge','chromium','google-chrome','chromium-browser'].map(exe),options.chrome||env.CHROME_PATH,env.PATH)
 const puppeteer=puppeteerPath(options.moduleRoot||env.PUPPETEER_ROOT)
 const shared=!!(electron&&bridge&&encoder!=='cpu')
 const selected=backend==='auto'?(shared?'shared-texture':'screenshot'):backend
 return {electron,bridge,chrome,puppeteer,shared,selected,canScreenshot:!!(chrome&&puppeteer)}
}
export function requireBackend(runtime){
 if(runtime.selected==='shared-texture'&&!runtime.shared)
  throw Error('共享纹理需要 Electron 和匹配的硬件桥，请设置 --electron 与 --bridge 并选择 qsv、nvenc 或 auto')
 if(runtime.selected==='screenshot'&&!runtime.canScreenshot)
  throw Error('截图模式缺少 '+[!runtime.chrome&&'Chrome/Edge（--chrome 或 CHROME_PATH）',!runtime.puppeteer&&'puppeteer-core（PUPPETEER_ROOT）'].filter(Boolean).join('、'))
}
