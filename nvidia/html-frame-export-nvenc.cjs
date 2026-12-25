'use strict'

// Deployment wrapper for the optional NVIDIA D3D11/NVENC bridge.
// Keep nvenc-bridge.node beside this file. The binary is intentionally not
// part of the npm package because it is built for one host's Node-API setup.
const path=require('node:path')
const native=require(path.join(__dirname,'nvenc-bridge.node'))

function requireMethod(name){
  if(typeof native[name]!=='function')throw Error('NVIDIA bridge lacks '+name+'()')
}

exports.create=function create(options={}){
  if(!['auto','nvenc'].includes(options.encoder||'auto'))
    throw Error('NVIDIA bridge only supports encoder nvenc or auto')
  if(Number(options.fps||60)!==60)
    throw Error('This NVIDIA bridge currently supports 60 fps only')
  if(options.adapter!=null)
    throw Error('This NVIDIA bridge does not yet support explicit adapter selection')
  for(const name of ['acquire','submit','drain','abort'])requireMethod(name)
  return {
    encoder:'h264_nvenc',
    acquire:(...args)=>native.acquire(...args),
    submit:(...args)=>native.submit(...args),
    drain:(...args)=>native.drain(...args),
    abort:(...args)=>native.abort(...args)
  }
}
