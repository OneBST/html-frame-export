'use strict'

// Both renderers inject this self-contained function into the export page.
async function preparePage({width,height,fps=60,localFile,settle,mark}){
  await window.exportReady
  const timeline=typeof window.renderFrame!=='function'&&typeof window.seekTo==='function'
  if(timeline){
    const deadline=performance.now()+30000
    while('siteReady' in window&&!window.siteReady){
      if(performance.now()>deadline)throw Error('Page siteReady timeout')
      await new Promise(resolve=>setTimeout(resolve,50))
    }
  }
  if(!timeline&&typeof window.renderFrame!=='function')throw Error('HTML must define window.renderFrame(frame,seconds) or window.seekTo(seconds)')
  for(const media of document.querySelectorAll('video,audio')){media.pause();media.muted=true}
  const screen=document.querySelector('#screen')
  const stage=document.querySelector('#stage')
  if(timeline&&screen&&stage){
    screen.classList.add('wide','idle')
    if('muted' in window)window.muted=true
    const style=document.createElement('style')
    style.textContent='#screen.wide{position:fixed!important;left:0!important;top:0!important;height:'+height+'px!important;width:100vw!important;border:none!important;border-radius:0!important;box-shadow:none!important}#stage{border-radius:0!important}#strip,#dock,#steps,#bufferNote,.tools{display:none!important}html,body{overflow:hidden!important}*,*::before,*::after{transition:none!important}'
    document.head.appendChild(style)
  }
  const animations=timeline?document.getAnimations():[]
  for(const animation of animations)animation.pause()
  for(const image of document.images)if(image.src||image.srcset)image.loading='eager'
  await document.fonts.ready
  if(!timeline&&localFile){
    await Promise.all([...document.images].filter(image=>image.src||image.srcset).map(image=>image.decode().catch(()=>{})))
  }
  async function checkImages(id){
    // The active scene may replace its images at any time. Completed valid
    // images need neither a style query nor an extra decode.
    const images=timeline&&stage?stage.getElementsByTagName('img'):document.images
    for(const image of images){
      if(image.complete&&image.naturalWidth>0)continue
      if(!image.src&&!image.srcset)continue
      if(timeline&&image.closest('.bannerCat'))continue
      if(!image.getClientRects().length||image.checkVisibility?.({opacityProperty:true,visibilityProperty:true})===false)continue
      if(!image.complete){
        image.loading='eager'
        try{await image.decode()}catch{}
      }
      if(!image.complete||!image.naturalWidth)throw Error('Visible image failed to decode at frame '+id)
    }
  }
  if(timeline)window.renderFrame=async(_frame,seconds)=>{
    if('siteReady' in window&&!window.siteReady)throw Error('Page siteReady is false')
    await window.seekTo(seconds,false,false,true)
    if(window.playing||window.stalled)throw Error('Page is still playing or stalled')
    if(typeof window.t==='number'&&Math.abs(window.t-seconds)>1e-6)throw Error('Page time did not reach '+seconds)
    const animationTime=(typeof window.active?.start==='number'?seconds-window.active.start:seconds)*1000
    for(const animation of animations)animation.currentTime=animationTime
  }
  window.__htmlExportStep=async id=>{
    const start=performance.now()
    await window.renderFrame(id,id/fps)
    const drawn=performance.now()
    for(let i=0;i<settle;i++)await new Promise(resolve=>requestAnimationFrame(resolve))
    await checkImages(id)
    if(mark)window.parent.drawExportMarker(id)
    return [id,drawn-start,performance.now()-drawn]
  }
  return true
}

module.exports={preparePage}
