#include "encoder.h"
// v1 uses a 1-row readback only for the off-picture marker. Mapping this
// staging resource fences the queued texture copy before Electron releases it.
static int acquire(HANDLE nt,unsigned id,unsigned *observed){
 if(!e.started||e.copied)return fail("Acquire outside session or duplicate acquire");
 ID3D11Texture2D *src=NULL;
 CHECK(ID3D11Device1_OpenSharedResource1(e.dev1,nt,&IID_ID3D11Texture2D,(void**)&src));
 D3D11_TEXTURE2D_DESC d;ID3D11Texture2D_GetDesc(src,&d);
 if(d.Width!=e.w||d.Height!=e.h+8*e.s||(d.Format!=DXGI_FORMAT_B8G8R8A8_UNORM&&d.Format!=DXGI_FORMAT_B8G8R8A8_TYPELESS&&d.Format!=DXGI_FORMAT_B8G8R8A8_UNORM_SRGB)){
  RELEASE(src);return fail("D3D11 surface %u x %u, format %u; expected BGRA plus marker",d.Width,d.Height,d.Format);
 }
 D3D11_BOX box={0,0,0,e.w,e.h,1};
 ID3D11DeviceContext_CopySubresourceRegion(e.context,(ID3D11Resource*)e.rgb,0,0,0,0,(ID3D11Resource*)src,0,&box);
 box.top=e.h+4*e.s;box.bottom=box.top+1;box.right=256*e.s;
 ID3D11DeviceContext_CopySubresourceRegion(e.context,(ID3D11Resource*)e.read,0,0,0,0,(ID3D11Resource*)src,0,&box);
 RELEASE(src);
 D3D11_MAPPED_SUBRESOURCE m;
 CHECK(ID3D11DeviceContext_Map(e.context,(ID3D11Resource*)e.read,0,D3D11_MAP_READ,0,&m));
 unsigned code=0;
 for(unsigned bit=0;bit<32;bit++){
   unsigned offset=(8*bit+4)*e.s*4;
   if(((unsigned char*)m.pData)[offset+1]>127)code|=(1u<<bit);
 }
 ID3D11DeviceContext_Unmap(e.context,(ID3D11Resource*)e.read,0);
 *observed=(code>>24)==0xa5 ? code&0xffffffu : 0xffffffffu;
 e.copied=(*observed==id);
 return 0;
}
static int convert(mfxFrameSurface1 *surface){
 mfxHDL texture=NULL; mfxResourceType type=0;
 CALL(surface->FrameInterface->GetNativeHandle(surface,&texture,&type));
 if(type!=MFX_RESOURCE_DX11_TEXTURE||!texture)return fail("oneVPL returned non-D3D11 texture");
 D3D11_TEXTURE2D_DESC t;
 ID3D11Texture2D_GetDesc((ID3D11Texture2D*)texture,&t);
 if(t.Width<e.w||t.Height<e.h||t.Format!=DXGI_FORMAT_NV12||t.ArraySize!=1)
  return fail("Unexpected oneVPL surface %u x %u format %d array %u",t.Width,t.Height,t.Format,t.ArraySize);
 D3D11_VIDEO_PROCESSOR_STREAM stream={0};stream.Enable=TRUE;stream.pInputSurface=e.input;
 CHECK(ID3D11VideoContext_VideoProcessorBlt(e.vctx,e.vp,e.output,e.submitted,1,&stream));
 D3D11_BOX box={0,0,0,e.w,e.h,1};
 ID3D11DeviceContext_CopySubresourceRegion(e.context,(ID3D11Resource*)texture,0,0,0,0,(ID3D11Resource*)e.nv12,0,&box);
 return 0;
}
static int push_frame(int flush){
 if(!e.started||(!flush&&!e.copied))return fail("No valid frame for submit");
 if(e.queued-e.synced>=DEPTH)return fail("Encode queue overflow");
 if(e.drained)return 0;
 Frame *cur=e.ring+e.queued%(DEPTH+1);
 cur->sync=NULL; cur->bits.DataOffset=cur->bits.DataLength=0;
 mfxFrameSurface1 *surface=NULL;
 if(!flush){
   CALL(fn_MFXMemory_GetSurfaceForEncode(e.session,&surface));
   if(convert(surface)<0){surface->FrameInterface->Release(surface);return -1;}
   surface->Data.TimeStamp=90000ull*e.submitted/e.fps;
 }
 mfxStatus st=MFX_ERR_UNKNOWN;
 for(int i=0;i<2000;i++){
   st=fn_MFXVideoENCODE_EncodeFrameAsync(e.session,NULL,surface,&cur->bits,&cur->sync);
   if(st!=MFX_WRN_DEVICE_BUSY||cur->sync)break;
   Sleep(1);
 }
 if(surface)surface->FrameInterface->Release(surface);
 if(st==MFX_ERR_MORE_DATA){if(flush)e.drained=1;}
 else if(st<0||!cur->sync)return fail("EncodeFrameAsync status %d at input %u",st,e.submitted);
 else e.queued++;
 if(!flush){e.copied=0;e.submitted++;}
 return 0;
}
static int get_packet(int flush,unsigned char **bytes,unsigned *size){
 *size=0;*bytes=NULL;
 if(push_frame(flush)<0)return -1;
 if(!flush&&e.queued-e.synced<DEPTH)return 0;
 if(e.queued==e.synced){
   if(flush&&e.synced!=e.submitted)return fail("Missing encoded frames %u of %u",e.synced,e.submitted);
   return 0;
 }
 Frame *cur=e.ring+e.synced%(DEPTH+1);
 mfxStatus st=fn_MFXVideoCORE_SyncOperation(e.session,cur->sync,10000);
 if(st!=MFX_ERR_NONE)return fail("SyncOperation status %d",st);
 if(cur->bits.DataLength==0||cur->bits.DataLength>cur->bits.MaxLength-cur->bits.DataOffset)
  return fail("Invalid bitstream length");
 *size=cur->bits.DataLength;*bytes=cur->bits.Data+cur->bits.DataOffset;e.synced++;
 return 0;
}
