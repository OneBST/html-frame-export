import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {spawn,execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'

const here=path.dirname(fileURLToPath(import.meta.url))
const must=(ok,why)=>{if(!ok)throw Error(why)}

// A Windows desktop shell and a restricted tool runner may both be non-admin.
// Report the label of this process, never infer access from directory ACEs.
export function integrityLabel(sid){
  if(sid==='S-1-16-8192')return 'Medium ('+sid+')'
  if(sid==='S-1-16-4096')return 'Low ('+sid+')，当前进程受限。若使用 agent，请通过平台审批在工具沙箱外用普通用户 PowerShell 复测，保留 Electron 沙箱。'
  if(sid)return sid+'，请在普通权限 PowerShell 中复测'
  return '无法读取完整性级别'
}
export function windowsIntegrity(){
  if(process.platform!=='win32')return null
  try{
    const groups=execFileSync(path.join(process.env.SystemRoot,'System32','whoami.exe'),
      ['/groups','/fo','csv','/nh'],{windowsHide:true,timeout:3000,stdio:'pipe'}).toString()
    return integrityLabel(groups.match(/\bS-1-16-\d+\b/)?.[0])
  }catch{return integrityLabel()}
}

export function workerHint(log){
  if(/install_dir_access\.cc|Sandboxed processes cannot read/i.test(log))
    return 'Electron 沙箱无法读取运行目录中的 icudtl.dat。请在普通权限 PowerShell 中用同一配置运行 --doctor，检查完整的 Electron 目录和实际访问权限。'
  if(/0xc0000135|-1073741515|3221225781|DLL not found/i.test(log))
    return 'Windows 子进程无法加载所需的 DLL。仅凭退出码不能确认缺少哪个文件。请核对进程权限、驱动和 Electron 发行包。'
  if(/Renderer launch-failed|GPU.*(?:crashed|launch-failed|failed to launch)/i.test(log))
    return 'Electron 子进程启动失败。请在普通权限 PowerShell 复测 --doctor，并核对 GPU 和渲染进程退出码。'
  return ''
}

/**
 * Run the optional Electron shared-texture backend.
 *
 * Electron and the native bridge are deployment-time inputs.  The bridge is
 * intentionally outside this package because it is GPU/vendor/driver specific.
 */
export async function exportSharedTexture({html,url,raw,start,count,width=3840,height=2160,scale=2,
  settleFrames=1,rate,fps=60,electron,bridge,encoder='auto',adapter}){
  must(electron,'shared-texture backend needs an Electron executable')
  must(bridge,'shared-texture backend needs an external native bridge')
  must((url&&/^https?:\/\//i.test(url))||(html&&fs.statSync(html).isFile()),'HTML file or URL does not exist')
  must(fs.statSync(bridge).isFile(),'shared-texture bridge does not exist')
  must(['auto','nvenc','qsv','cpu'].includes(encoder),
    'encoder must be auto, nvenc, qsv or cpu')
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'html-frame-export-'))
  const options={html:html&&path.resolve(html),url,raw:path.resolve(raw),bridge:path.resolve(bridge),
    start,count,width,height,scale,settleFrames,rate,fps,encoder,adapter}
  const env={...process.env,HTML_EXPORT_OPTIONS:JSON.stringify(options),HTML_EXPORT_PROFILE:profile}
  delete env.ELECTRON_RUN_AS_NODE
  const sandboxArgs=env.HTML_EXPORT_NO_SANDBOX==='1'?['--no-sandbox']:[]
  const child=spawn(electron,[...sandboxArgs,path.join(here,'electron-runner.cjs')],{
    cwd:here,env,windowsHide:true,stdio:['ignore','pipe','pipe']
  })
  const stdout=[];const stderr=[]
  child.stdout.on('data',chunk=>stdout.push(chunk))
  child.stderr.on('data',chunk=>stderr.push(chunk))
  const spawnError=await new Promise(resolve=>{
    let settled=false
    const finish=value=>{if(!settled){settled=true;resolve(value)}}
    child.once('error',error=>finish(error))
    child.once('close',(code,signal)=>finish({code,signal}))
  })
  try{
    if(spawnError instanceof Error)throw Error(`Electron shared-texture worker could not start: ${spawnError.stack||spawnError}`)
    const {code,signal}=spawnError
    const out=Buffer.concat(stdout).toString().trim()
    const err=Buffer.concat(stderr).toString().trim()
    if(code!==0){
      const hint=workerHint(code+'\n'+err)
      const integrity=windowsIntegrity()
      throw Error([`Electron shared-texture worker failed (code=${code??'null'}, signal=${signal??'none'})`,
        'Electron '+electron,'Bridge '+bridge,integrity&&'Windows '+integrity,hint,
        'stdout:',out||'(empty)','stderr:',err||'(empty)'].filter(Boolean).join('\n'))
    }
    const lines=out.split(/\r?\n/).filter(Boolean)
    const report=JSON.parse(lines.at(-1)||'{}')
    must(report.backend==='shared-texture'&&report.frames===count,'shared-texture worker returned incomplete output')
    must(fs.statSync(raw).size>0,'shared-texture worker produced no H.264 data')
    return report
  }finally{
    try{fs.rmSync(profile,{recursive:true,force:true})}catch{}
  }
}
