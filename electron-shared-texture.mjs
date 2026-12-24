import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {fileURLToPath} from 'node:url'

const here=path.dirname(fileURLToPath(import.meta.url))
const must=(ok,why)=>{if(!ok)throw Error(why)}

/**
 * Run the optional Electron shared-texture backend.
 *
 * Electron and the native bridge are deployment-time inputs.  The bridge is
 * intentionally outside this package because it is GPU/vendor/driver specific.
 */
export async function exportSharedTexture({html,raw,start,count,width=3840,height=2160,scale=2,
  settleFrames=1,rate=120,electron,bridge,encoder='auto'}){
  must(electron,'shared-texture backend needs an Electron executable')
  must(bridge,'shared-texture backend needs an external native bridge')
  must(fs.statSync(html).isFile(),'HTML file does not exist')
  must(fs.statSync(bridge).isFile(),'shared-texture bridge does not exist')
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'html-frame-export-'))
  const options={html:path.resolve(html),raw:path.resolve(raw),bridge:path.resolve(bridge),
    start,count,width,height,scale,settleFrames,rate,encoder}
  const env={...process.env,HTML_EXPORT_OPTIONS:JSON.stringify(options),HTML_EXPORT_PROFILE:profile}
  delete env.ELECTRON_RUN_AS_NODE
  const child=spawn(electron,[path.join(here,'electron-runner.cjs')],{
    cwd:here,env,windowsHide:true,stdio:['ignore','pipe','pipe']
  })
  const stdout=[];const stderr=[]
  child.stdout.on('data',chunk=>stdout.push(chunk))
  child.stderr.on('data',chunk=>stderr.push(chunk))
  const [code,signal]=await once(child,'close')
  try{
    if(code!==0)throw Error(`Electron shared-texture worker failed (${code??signal}): ${Buffer.concat(stderr).toString().trim()}`)
    const lines=Buffer.concat(stdout).toString().trim().split(/\r?\n/).filter(Boolean)
    const report=JSON.parse(lines.at(-1)||'{}')
    must(report.backend==='shared-texture'&&report.frames===count,'shared-texture worker returned incomplete output')
    must(fs.statSync(raw).size>0,'shared-texture worker produced no H.264 data')
    return report
  }finally{
    try{fs.rmSync(profile,{recursive:true,force:true})}catch{}
  }
}
