#define COBJMACROS
#define INITGUID
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <d3d11_4.h>
#include <vpl/mfxdispatcher.h>
#include <vpl/mfxvideo.h>
#include <vpl/mfxmemory.h>
#include <stdio.h>
#include <stdlib.h>
#include <stdint.h>
#include <string.h>
#include <stdarg.h>
#define MFXFUNCS(X) X(MFXLoad) X(MFXCreateConfig) X(MFXSetConfigFilterProperty) X(MFXCreateSession) X(MFXUnload) X(MFXClose) X(MFXVideoENCODE_Init) X(MFXVideoENCODE_GetVideoParam) X(MFXVideoENCODE_Close) X(MFXVideoENCODE_EncodeFrameAsync) X(MFXVideoCORE_SyncOperation) X(MFXMemory_GetSurfaceForEncode) X(MFXVideoCORE_SetHandle) X(MFXQueryVersion)
#define FN_DECL(n) static __typeof__(&n) fn_##n;
MFXFUNCS(FN_DECL)

#define DEPTH 4
typedef struct { mfxSyncPoint sync; mfxBitstream bits; } Frame;
static struct {
  HMODULE dll;
  mfxLoader loader;
  mfxSession session;
  mfxVideoParam par;
  mfxExtVideoSignalInfo signal;
  mfxExtBuffer *extras[1];
  int started,drained;
  ID3D11Device *device;
  ID3D11Device1 *dev1;
  ID3D11DeviceContext *context;
  ID3D11VideoDevice *vdev;
  ID3D11VideoContext *vctx;
  ID3D11VideoProcessorEnumerator *enumerator;
  ID3D11VideoProcessor *vp;
  ID3D11Texture2D *rgb,*read,*nv12;
  ID3D11VideoProcessorInputView *input;
  ID3D11VideoProcessorOutputView *output;
  UINT w,h,s,fps;
  int copied;
  unsigned submitted,queued,synced;
  Frame ring[DEPTH+1];
  char deviceName[200];
} e;
static char problem[512];
static int fail(const char *fmt,...){
 va_list args;va_start(args,fmt);vsnprintf(problem,sizeof problem,fmt,args);va_end(args);
 return -1;
}
#define CHECK(expr) do{HRESULT hr_=(expr);if(FAILED(hr_))return fail("%s: HRESULT 0x%08lx",#expr,(unsigned long)hr_);}while(0)
#define CALL(expr) do{mfxStatus sts_=(expr);if(sts_<0)return fail("%s: oneVPL %d",#expr,sts_);}while(0)
#define RELEASE(p) do{if(p){IUnknown_Release((IUnknown*)p);p=NULL;}}while(0)
#define LOAD_VPL(n) fn_##n=(__typeof__(&n))GetProcAddress(e.dll,#n); if(!fn_##n)return fail("Missing " #n);
static int filter(const char *name,mfxU32 value){
 mfxConfig config=fn_MFXCreateConfig(e.loader);
 if(!config)return fail("MFXCreateConfig failed");
 mfxVariant val={0};val.Version.Version=MFX_VARIANT_VERSION;val.Type=MFX_VARIANT_TYPE_U32;val.Data.U32=value;
 CALL(fn_MFXSetConfigFilterProperty(config,(const mfxU8*)name,val));return 0;
}
static void stop_encoder(void){
 if(e.started)fn_MFXVideoENCODE_Close(e.session);
 if(e.session)fn_MFXClose(e.session);
 if(e.loader)fn_MFXUnload(e.loader);
 for(int i=0;i<=DEPTH;i++)free(e.ring[i].bits.Data);
 RELEASE(e.input);RELEASE(e.output);RELEASE(e.rgb);RELEASE(e.nv12);RELEASE(e.read);
 RELEASE(e.vp);RELEASE(e.enumerator);RELEASE(e.vctx);RELEASE(e.vdev);
 RELEASE(e.context);RELEASE(e.dev1);RELEASE(e.device);
 if(e.dll)FreeLibrary(e.dll);
 memset(&e,0,sizeof e);
}
static int start_device(void){
 IDXGIFactory1 *fac=NULL; IDXGIAdapter1 *adapter=NULL;
 CHECK(CreateDXGIFactory1(&IID_IDXGIFactory1,(void**)&fac));
 DXGI_ADAPTER_DESC1 desc={0};
 for(UINT i=0;IDXGIFactory1_EnumAdapters1(fac,i,&adapter)==S_OK;i++){
  if(SUCCEEDED(IDXGIAdapter1_GetDesc1(adapter,&desc))&&desc.VendorId==0x8086&&!(desc.Flags&DXGI_ADAPTER_FLAG_SOFTWARE))break;
  RELEASE(adapter);
 }
 RELEASE(fac);
 if(!adapter)return fail("No Intel DXGI adapter");
 char buf[140]={0};WideCharToMultiByte(CP_UTF8,0,desc.Description,-1,buf,sizeof buf,NULL,NULL);
 snprintf(e.deviceName,sizeof e.deviceName,"%s [LUID %08lx:%08lx]",buf,(unsigned long)desc.AdapterLuid.HighPart,(unsigned long)desc.AdapterLuid.LowPart);
 HRESULT hr=D3D11CreateDevice((IDXGIAdapter*)adapter,D3D_DRIVER_TYPE_UNKNOWN,NULL,D3D11_CREATE_DEVICE_VIDEO_SUPPORT|D3D11_CREATE_DEVICE_BGRA_SUPPORT,NULL,0,D3D11_SDK_VERSION,&e.device,NULL,&e.context);
 RELEASE(adapter);CHECK(hr);
 CHECK(ID3D11Device_QueryInterface(e.device,&IID_ID3D11Device1,(void**)&e.dev1));
 CHECK(ID3D11Device_QueryInterface(e.device,&IID_ID3D11VideoDevice,(void**)&e.vdev));
 CHECK(ID3D11DeviceContext_QueryInterface(e.context,&IID_ID3D11VideoContext,(void**)&e.vctx));
 ID3D11Multithread *mt=NULL;
 CHECK(ID3D11DeviceContext_QueryInterface(e.context,&IID_ID3D11Multithread,(void**)&mt));
 ID3D11Multithread_SetMultithreadProtected(mt,TRUE);RELEASE(mt);
 return 0;
}
static int start_processor(void){
 D3D11_VIDEO_PROCESSOR_CONTENT_DESC desc={0};
 desc.InputFrameFormat=D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE;
 desc.InputFrameRate=desc.OutputFrameRate=(DXGI_RATIONAL){e.fps,1};
 desc.InputWidth=desc.OutputWidth=e.w;desc.InputHeight=desc.OutputHeight=e.h;
 desc.Usage=D3D11_VIDEO_USAGE_OPTIMAL_SPEED;
 CHECK(ID3D11VideoDevice_CreateVideoProcessorEnumerator(e.vdev,&desc,&e.enumerator));
 CHECK(ID3D11VideoDevice_CreateVideoProcessor(e.vdev,e.enumerator,0,&e.vp));
 D3D11_TEXTURE2D_DESC t={0}; t.Width=e.w;t.Height=e.h;t.MipLevels=t.ArraySize=t.SampleDesc.Count=1;
 t.Format=DXGI_FORMAT_B8G8R8A8_UNORM;t.BindFlags=D3D11_BIND_RENDER_TARGET|D3D11_BIND_SHADER_RESOURCE;
 CHECK(ID3D11Device_CreateTexture2D(e.device,&t,NULL,&e.rgb));
 t.Format=DXGI_FORMAT_NV12;t.BindFlags=D3D11_BIND_RENDER_TARGET;
 CHECK(ID3D11Device_CreateTexture2D(e.device,&t,NULL,&e.nv12));
 t.Width=256*e.s;t.Height=1;t.Format=DXGI_FORMAT_B8G8R8A8_UNORM;
 t.Usage=D3D11_USAGE_STAGING;t.BindFlags=0;t.CPUAccessFlags=D3D11_CPU_ACCESS_READ;
 CHECK(ID3D11Device_CreateTexture2D(e.device,&t,NULL,&e.read));
 D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC in={0};in.ViewDimension=D3D11_VPIV_DIMENSION_TEXTURE2D;
 CHECK(ID3D11VideoDevice_CreateVideoProcessorInputView(e.vdev,(ID3D11Resource*)e.rgb,e.enumerator,&in,&e.input));
 D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC out={0};out.ViewDimension=D3D11_VPOV_DIMENSION_TEXTURE2D;
 CHECK(ID3D11VideoDevice_CreateVideoProcessorOutputView(e.vdev,(ID3D11Resource*)e.nv12,e.enumerator,&out,&e.output));
 ID3D11VideoContext_VideoProcessorSetStreamFrameFormat(e.vctx,e.vp,0,D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE);
 ID3D11VideoContext_VideoProcessorSetStreamAutoProcessingMode(e.vctx,e.vp,0,FALSE);
 ID3D11VideoContext1 *vc1=NULL;
 CHECK(ID3D11VideoContext_QueryInterface(e.vctx,&IID_ID3D11VideoContext1,(void**)&vc1));
 ID3D11VideoContext1_VideoProcessorSetStreamColorSpace1(vc1,e.vp,0,DXGI_COLOR_SPACE_RGB_FULL_G22_NONE_P709);
 ID3D11VideoContext1_VideoProcessorSetOutputColorSpace1(vc1,e.vp,DXGI_COLOR_SPACE_YCBCR_STUDIO_G22_LEFT_P709);
 RELEASE(vc1);
 RECT rect={0,0,(LONG)e.w,(LONG)e.h};
 ID3D11VideoContext_VideoProcessorSetStreamSourceRect(e.vctx,e.vp,0,TRUE,&rect);
 ID3D11VideoContext_VideoProcessorSetStreamDestRect(e.vctx,e.vp,0,TRUE,&rect);
 ID3D11VideoContext_VideoProcessorSetOutputTargetRect(e.vctx,e.vp,TRUE,&rect);
 return 0;
}
static int start_encoder(unsigned w,unsigned h,unsigned scale,unsigned quality,unsigned fps){
 if(e.started||w<2||h<2||(w&1)||(h&1)||scale<1||scale>4||quality<1||quality>51||fps<1||fps>1000)
   return fail("Unsupported encoder settings");
 e.w=w;e.h=h;e.s=scale;e.fps=fps;
 if(start_device()<0||start_processor()<0)return -1;
 e.dll=LoadLibraryExW(L"libvpl.dll",NULL,LOAD_LIBRARY_SEARCH_SYSTEM32);
 if(!e.dll)return fail("oneVPL dispatcher not found in System32");
 MFXFUNCS(LOAD_VPL)
 e.loader=fn_MFXLoad();if(!e.loader)return fail("MFXLoad failed");
 if(filter("mfxImplDescription.Impl",MFX_IMPL_TYPE_HARDWARE)<0||
    filter("mfxImplDescription.AccelerationMode",MFX_ACCEL_MODE_VIA_D3D11)<0)return -1;
 CALL(fn_MFXCreateSession(e.loader,0,&e.session));
 CALL(fn_MFXVideoCORE_SetHandle(e.session,MFX_HANDLE_D3D11_DEVICE,e.device));
 mfxVideoParam *p=&e.par;
 p->AsyncDepth=DEPTH;p->IOPattern=MFX_IOPATTERN_IN_VIDEO_MEMORY;
 p->mfx.CodecId=MFX_CODEC_AVC;p->mfx.CodecProfile=MFX_PROFILE_AVC_HIGH;
 p->mfx.TargetUsage=MFX_TARGETUSAGE_BALANCED;
 p->mfx.RateControlMethod=MFX_RATECONTROL_ICQ;p->mfx.ICQQuality=quality;
 p->mfx.GopPicSize=(mfxU16)(fps*2);p->mfx.GopRefDist=1;p->mfx.IdrInterval=0;
 mfxFrameInfo *f=&p->mfx.FrameInfo;
 f->FourCC=MFX_FOURCC_NV12; f->Width=f->CropW=w; f->Height=f->CropH=h;
 f->ChromaFormat=MFX_CHROMAFORMAT_YUV420;f->PicStruct=MFX_PICSTRUCT_PROGRESSIVE;
 f->FrameRateExtN=(mfxU32)fps;f->FrameRateExtD=1;f->AspectRatioW=f->AspectRatioH=1;
 e.signal.Header.BufferId=MFX_EXTBUFF_VIDEO_SIGNAL_INFO;e.signal.Header.BufferSz=sizeof e.signal;
 e.signal.VideoFormat=5;e.signal.VideoFullRange=0;e.signal.ColourDescriptionPresent=1;
 e.signal.ColourPrimaries=e.signal.TransferCharacteristics=e.signal.MatrixCoefficients=1;
 e.extras[0]=(mfxExtBuffer*)&e.signal;p->NumExtParam=1;p->ExtParam=e.extras;
 CALL(fn_MFXVideoENCODE_Init(e.session,p));e.started=1;
 mfxVideoParam actual={0};CALL(fn_MFXVideoENCODE_GetVideoParam(e.session,&actual));
 if(actual.mfx.GopRefDist>1)return fail("Encoder produced reordered frames");
 unsigned bytes=(unsigned)actual.mfx.BufferSizeInKB*1000;
 if(bytes<8u*1024*1024)bytes=8u*1024*1024;
 for(int i=0;i<=DEPTH;i++){
   e.ring[i].bits.Data=malloc(bytes);e.ring[i].bits.MaxLength=bytes;
   if(!e.ring[i].bits.Data)return fail("Bitstream allocation failed");
 }
 return 0;
}
