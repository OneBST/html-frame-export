import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {spawn} from 'node:child_process'
import {fileURLToPath} from 'node:url'

const here=path.dirname(fileURLToPath(import.meta.url))
const must=(ok,why)=>{if(!ok)throw Error(why)}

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
    if(code!==0)throw Error(`Electron shared-texture worker failed (code=${code??'null'}, signal=${signal??'none'})\nstdout:\n${out||'(empty)'}\nstderr:\n${err||'(empty)'}`)
    const lines=out.split(/\r?\n/).filter(Boolean)
    const report=JSON.parse(lines.at(-1)||'{}')
    must(report.backend==='shared-texture'&&report.frames===count,'shared-texture worker returned incomplete output')
    must(fs.statSync(raw).size>0,'shared-texture worker produced no H.264 data')
    return report
  }finally{
    try{fs.rmSync(profile,{recursive:true,force:true})}catch{}
  }
}
