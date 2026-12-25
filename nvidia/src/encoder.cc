// Electron 45, Windows x64. A BGRA view and a small frame-ID strip are painted
// together. Only one scan line of the strip and the compressed stream reach CPU.
#define NOMINMAX
#include <windows.h>
#include <dxgi1_2.h>
#include <d3d11_1.h>
#include <node_api.h>
#include "nvEncodeAPI.h"
#include <cstdio>
#include <cstring>
#include <stdexcept>
#include <string>
#include <memory>
#include <array>

namespace {
struct Clock {
  static long long now() {
    LARGE_INTEGER ticks;
    QueryPerformanceCounter(&ticks);
    return ticks.QuadPart;
  }
};
double ms(long long t) {
  static const double scale=[]() {
    LARGE_INTEGER frequency;
    QueryPerformanceFrequency(&frequency);
    return 1000.0 / frequency.QuadPart;
  }();
  return (Clock::now() - t)*scale;
}
void require(bool ok, const char* name) {
  if (!ok) throw std::runtime_error(name);
}
void check(HRESULT hr, const char* name) {
  if (FAILED(hr)) {
    char text[128];
    std::snprintf(text, sizeof(text), "%s failed 0x%08lx", name, (unsigned long)hr);
    throw std::runtime_error(text);
  }
}
template <typename T> struct Com {
  T* p = nullptr;
  Com() = default;
  Com(const Com&) = delete;
  Com& operator=(const Com&) = delete;
  T* operator->() const { return p; }
  ~Com() { if(p) p->Release(); }
};
void js(napi_status s) { require(s == napi_ok, "Node API error"); }
void number(napi_env env, napi_value obj, const char* key, double n) {
  napi_value value;
  js(napi_create_double(env, n, &value));
  js(napi_set_named_property(env, obj, key, value));
}
uint32_t arg(napi_env env, napi_value v) {
  uint32_t n;
  js(napi_get_value_uint32(env, v, &n));
  return n;
}
struct Slot {
  Com<ID3D11Texture2D> image;
  NV_ENC_REGISTERED_PTR reg = nullptr;
  NV_ENC_INPUT_PTR input = nullptr;
  NV_ENC_OUTPUT_PTR bits = nullptr;
};
struct Export {
  static constexpr unsigned depth = 3;
  unsigned w, h, scale, vendor = 0, adapterIndex = 0;
  unsigned sent = 0, received = 0;
  bool pending = false;
  LUID luid{};
  Com<ID3D11Device> device;
  Com<ID3D11Device1> d1;
  Com<ID3D11DeviceContext> ctx;
  Com<ID3D11Texture2D> stamp;
  Com<ID3D11Query> copied;
  std::array<Slot,depth> slots;
  HMODULE lib = nullptr;
  NV_ENCODE_API_FUNCTION_LIST fn{};
  void* session = nullptr;
  bool initialized = false;
  Export(unsigned w_, unsigned h_, unsigned scale_) : w(w_), h(h_), scale(scale_) {
    require(w >= 256*scale && w<=4096 && h>=128 && h<=4096 && scale>=1 && scale<=4, "invalid frame dimensions");
  }
  ~Export() {
    if (session) {
      for(auto& s : slots) {
        if(s.input) fn.nvEncUnmapInputResource(session,s.input);
        if(s.reg) fn.nvEncUnregisterResource(session,s.reg);
        if(s.bits) fn.nvEncDestroyBitstreamBuffer(session,s.bits);
      }
      fn.nvEncDestroyEncoder(session);
    }
    if(lib) FreeLibrary(lib);
  }
  void nv(NVENCSTATUS status, const char* name) {
    if (status == NV_ENC_SUCCESS) return;
    const char* detail = session && fn.nvEncGetLastErrorString ? fn.nvEncGetLastErrorString(session) : nullptr;
    throw std::runtime_error(std::string(name) + " NVENC status " + std::to_string(status) + (detail ? std::string(" ") + detail : ""));
  }
  void openDevice(HANDLE shared, Com<ID3D11Texture2D>& tex) {
    Com<IDXGIFactory1> factory;
    check(CreateDXGIFactory1(IID_PPV_ARGS(&factory.p)), "CreateDXGIFactory1");
    for (UINT i=0; ; ++i) {
      Com<IDXGIAdapter1> adapter;
      HRESULT hr=factory->EnumAdapters1(i,&adapter.p);
      if(hr == DXGI_ERROR_NOT_FOUND) break;
      check(hr,"EnumAdapters1");
      DXGI_ADAPTER_DESC1 desc{};
      check(adapter->GetDesc1(&desc),"GetDesc1");
      if(desc.Flags & 2u) continue; // DXGI_ADAPTER_FLAG_SOFTWARE
      Com<ID3D11Device> dev;
      Com<ID3D11DeviceContext> c;
      Com<ID3D11Device1> dev1;
      if(FAILED(D3D11CreateDevice(adapter.p, D3D_DRIVER_TYPE_UNKNOWN,nullptr,D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                                  nullptr,0,D3D11_SDK_VERSION,&dev.p,nullptr,&c.p))) continue;
      if(FAILED(dev->QueryInterface(IID_PPV_ARGS(&dev1.p)))) continue;
      if(FAILED(dev1->OpenSharedResource1(shared,IID_PPV_ARGS(&tex.p)))) continue;
      vendor=desc.VendorId; luid=desc.AdapterLuid; adapterIndex=i;
      require(vendor==0x10de, "texture opened on a non-NVIDIA adapter, NVENC requires same GPU (Intel needs QSV)");
      device.p=dev.p; dev.p=nullptr; d1.p=dev1.p; dev1.p=nullptr; ctx.p=c.p; c.p=nullptr;
      return;
    }
    throw std::runtime_error("OpenSharedResource1 failed on all hardware adapters");
  }
  void setup() {
    lib = LoadLibraryExW(L"nvEncodeAPI64.dll", nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);
    require(lib != nullptr, "nvEncodeAPI64.dll missing");
    auto create = reinterpret_cast<decltype(&NvEncodeAPICreateInstance)>(GetProcAddress(lib,"NvEncodeAPICreateInstance"));
    require(create != nullptr, "NvEncodeAPICreateInstance missing");
    fn.version=NV_ENCODE_API_FUNCTION_LIST_VER;
    nv(create(&fn), "create");
    NV_ENC_OPEN_ENCODE_SESSION_EX_PARAMS start{};
    start.version=NV_ENC_OPEN_ENCODE_SESSION_EX_PARAMS_VER;
    start.apiVersion=NVENCAPI_VERSION;
    start.deviceType=NV_ENC_DEVICE_TYPE_DIRECTX;
    start.device=device.p;
    nv(fn.nvEncOpenEncodeSessionEx(&start,&session),"open");
    NV_ENC_PRESET_CONFIG pc{};
    pc.version=NV_ENC_PRESET_CONFIG_VER;
    pc.presetCfg.version=NV_ENC_CONFIG_VER;
    auto preset=NV_ENC_PRESET_P3_GUID;
    auto tuning=NV_ENC_TUNING_INFO_LOW_LATENCY;
    nv(fn.nvEncGetEncodePresetConfigEx(session,NV_ENC_CODEC_H264_GUID,preset,tuning,&pc),"preset");
    auto& config=pc.presetCfg;
    config.profileGUID=NV_ENC_H264_PROFILE_HIGH_GUID;
    config.gopLength=120;
    config.frameIntervalP=1;
    auto& rc=config.rcParams;
    rc.rateControlMode=NV_ENC_PARAMS_RC_CONSTQP;
    rc.constQP.qpIntra=16; rc.constQP.qpInterP=18; rc.constQP.qpInterB=18;
    rc.enableLookahead=0; rc.lookaheadDepth=0; rc.zeroReorderDelay=1;
    auto& codec=config.encodeCodecConfig.h264Config;
    codec.idrPeriod=120;
    codec.repeatSPSPPS=1;
    codec.chromaFormatIDC=1;
    auto& vui=codec.h264VUIParameters;
    vui.videoSignalTypePresentFlag=1; vui.videoFullRangeFlag=0; vui.colourDescriptionPresentFlag=1;
    vui.colourPrimaries=NV_ENC_VUI_COLOR_PRIMARIES_BT709;
    vui.transferCharacteristics=NV_ENC_VUI_TRANSFER_CHARACTERISTIC_BT709;
    vui.colourMatrix=NV_ENC_VUI_MATRIX_COEFFS_BT709;
    NV_ENC_INITIALIZE_PARAMS init{};
    init.version=NV_ENC_INITIALIZE_PARAMS_VER;
    init.encodeGUID=NV_ENC_CODEC_H264_GUID;
    init.presetGUID=preset;
    init.encodeWidth=init.darWidth=w;
    init.encodeHeight=init.darHeight=h;
    init.frameRateNum=60; init.frameRateDen=1;
    init.enablePTD=1;
    init.tuningInfo=tuning;
    init.encodeConfig=&config;
    nv(fn.nvEncInitializeEncoder(session,&init),"initialize");
    D3D11_TEXTURE2D_DESC d{};
    d.Width=w; d.Height=h; d.MipLevels=1; d.ArraySize=1;
    d.Format=DXGI_FORMAT_B8G8R8A8_UNORM; d.SampleDesc.Count=1;
    d.Usage=D3D11_USAGE_DEFAULT;
    d.BindFlags=D3D11_BIND_RENDER_TARGET | D3D11_BIND_SHADER_RESOURCE;
    for(auto& s:slots) {
      check(device->CreateTexture2D(&d,nullptr,&s.image.p),"GPU texture");
      NV_ENC_REGISTER_RESOURCE r{};
      r.version=NV_ENC_REGISTER_RESOURCE_VER;
      r.resourceType=NV_ENC_INPUT_RESOURCE_TYPE_DIRECTX;
      r.width=w; r.height=h; r.resourceToRegister=s.image.p;
      r.bufferFormat=NV_ENC_BUFFER_FORMAT_ARGB; // little endian BGRA
      r.bufferUsage=NV_ENC_INPUT_IMAGE;
      nv(fn.nvEncRegisterResource(session,&r),"register");
      s.reg=r.registeredResource;
      NV_ENC_CREATE_BITSTREAM_BUFFER b{};
      b.version=NV_ENC_CREATE_BITSTREAM_BUFFER_VER;
      nv(fn.nvEncCreateBitstreamBuffer(session,&b),"bitstream");
      s.bits=b.bitstreamBuffer;
    }
    // A 32-cell strip outside the exported rectangle, each cell 8 CSS px.
    d.Width=256*scale; d.Height=1; d.Usage=D3D11_USAGE_STAGING;
    d.BindFlags=0; d.CPUAccessFlags=D3D11_CPU_ACCESS_READ;
    check(device->CreateTexture2D(&d,nullptr,&stamp.p),"frame stamp");
    D3D11_QUERY_DESC q{D3D11_QUERY_EVENT,0};
    check(device->CreateQuery(&q,&copied.p), "copy completion query");
    initialized=true;
  }
  int copyAndCheck(HANDLE shared, napi_env env, napi_value result) {
    auto t=Clock::now();
    Com<ID3D11Texture2D> tex;
    if(!device.p) openDevice(shared,tex);
    else check(d1->OpenSharedResource1(shared,IID_PPV_ARGS(&tex.p)),"OpenSharedResource1");
    D3D11_TEXTURE2D_DESC d{};
    tex->GetDesc(&d);
    require(d.Width==w && d.Height==h+8*scale && d.Format==DXGI_FORMAT_B8G8R8A8_UNORM &&
            d.ArraySize==1 && d.SampleDesc.Count==1, "expected exact BGRA size with 8 DIP guard strip");
    if(!initialized) setup();
    number(env,result,"openMs",ms(t)); t=Clock::now();
    require(sent-received < depth,"queue full");
    auto& s=slots[sent%depth];
    D3D11_BOX picture{0,0,0,w,h,1};
    ctx->CopySubresourceRegion(s.image.p,0,0,0,0,tex.p,0,&picture);
    D3D11_BOX tag{0,h+4*scale,0,256*scale,h+4*scale+1,1};
    ctx->CopySubresourceRegion(stamp.p,0,0,0,0,tex.p,0,&tag);
    ctx->End(copied.p);
    D3D11_MAPPED_SUBRESOURCE m{};
    // Map waits for the tag only. Also fence the full-frame copy before release.
    check(ctx->Map(stamp.p,0,D3D11_MAP_READ,0,&m),"Map frame stamp");
    auto row=static_cast<const unsigned char*>(m.pData);
    uint32_t word=0;
    bool valid=true;
    for(unsigned k=0;k<32;++k) {
      auto p=row+4*(8*k+4)*scale;
      if(p[0]<32 && p[1]<32 && p[2]<32) continue;
      if(p[0]>223 && p[1]>223 && p[2]>223) word|=1u<<k;
      else valid=false;
    }
    ctx->Unmap(stamp.p,0);
    HRESULT ready;
    while((ready=ctx->GetData(copied.p,nullptr,0,0))==S_FALSE) {
      require(ms(t)<2000, "D3D11 copy timeout");
      SwitchToThread();
    }
    check(ready,"copy completion");
    number(env,result,"copyMs",ms(t));
    return valid && (word>>24)==0xa5 ? int(word & 0xffffff) : -1;
  }
  void submit() {
    auto& s=slots[sent%depth];
    NV_ENC_MAP_INPUT_RESOURCE map{};
    map.version=NV_ENC_MAP_INPUT_RESOURCE_VER;
    map.registeredResource=s.reg;
    nv(fn.nvEncMapInputResource(session,&map),"map");
    s.input=map.mappedResource;
    NV_ENC_PIC_PARAMS p{};
    p.version=NV_ENC_PIC_PARAMS_VER;
    p.inputBuffer=s.input; p.bufferFmt=map.mappedBufferFmt;
    p.inputWidth=w; p.inputHeight=h;
    p.frameIdx=sent; p.inputTimeStamp=sent; p.inputDuration=1;
    p.pictureStruct=NV_ENC_PIC_STRUCT_FRAME;
    p.outputBitstream=s.bits;
    nv(fn.nvEncEncodePicture(session,&p),"encode");
    ++sent;
  }
  void receive(napi_env env,napi_value result) {
    auto& s=slots[received%depth];
    NV_ENC_LOCK_BITSTREAM lock{};
    lock.version=NV_ENC_LOCK_BITSTREAM_VER;
    lock.outputBitstream=s.bits;
    nv(fn.nvEncLockBitstream(session,&lock),"lock");
    napi_value data;
    auto status=napi_create_buffer_copy(env,lock.bitstreamSizeInBytes,lock.bitstreamBufferPtr,nullptr,&data);
    nv(fn.nvEncUnlockBitstream(session,s.bits),"unlock");
    nv(fn.nvEncUnmapInputResource(session,s.input),"unmap");
    s.input=nullptr;
    require(lock.outputTimeStamp==received && lock.bitstreamSizeInBytes>0,"bad encoder timestamp or empty packet");
    js(status);
    js(napi_set_named_property(env,result,"packet",data));
    number(env,result,"packetIndex",received++);
  }
};
std::unique_ptr<Export> encoder;
napi_value acquire(napi_env env, napi_callback_info info) {
  try {
    napi_value argv[5], result;
    size_t argc=5;
    js(napi_get_cb_info(env,info,&argc,argv,nullptr,nullptr));
    require(argc==5,"acquire(handle, width, height, scale, frame)");
    size_t size=0; void* raw=nullptr;
    js(napi_get_buffer_info(env,argv[0],&raw,&size));
    require(size==sizeof(HANDLE) && raw,"bad NT handle");
    HANDLE handle=nullptr;
    std::memcpy(&handle,raw,sizeof(handle));
    unsigned w=arg(env,argv[1]),h=arg(env,argv[2]),scale=arg(env,argv[3]),id=arg(env,argv[4]);
    if(!encoder) encoder=std::make_unique<Export>(w,h,scale);
    auto& e=*encoder;
    require(!e.pending,"previous texture not yet submitted");
    require(w==e.w && h==e.h && scale==e.scale && id<0x1000000,"bad dimensions or frame index");
    js(napi_create_object(env,&result));
    int actual=e.copyAndCheck(handle,env,result);
    number(env,result,"observed",actual);
    number(env,result,"adapter",e.adapterIndex);
    number(env,result,"vendor",e.vendor);
    number(env,result,"luidHi",static_cast<UINT>(e.luid.HighPart));
    number(env,result,"luidLo",e.luid.LowPart);
    e.pending=actual==static_cast<int>(id);
    number(env,result,"sent",e.sent);
    return result;
  } catch(const std::exception& error) {
    napi_throw_error(env,"osr-encode",error.what());
    return nullptr;
  }
}
napi_value submitOwned(napi_env env,napi_callback_info info) {
  try {
    require(encoder && encoder->pending,"no accepted texture");
    auto& e=*encoder;
    napi_value result;
    js(napi_create_object(env,&result));
    auto t=Clock::now();
    e.submit();
    e.pending=false;
    if(e.sent-e.received>=e.depth) e.receive(env,result);
    number(env,result,"encodeMs",ms(t));
    number(env,result,"sent",e.sent);
    return result;
  } catch(const std::exception& error) {
    napi_throw_error(env,"osr-submit",error.what()); return nullptr;
  }
}
napi_value drain(napi_env env, napi_callback_info info) {
  try {
    require(encoder && encoder->initialized && !encoder->pending,"no encoder or unsubmitted frame");
    auto& e=*encoder;
    napi_value result;
    js(napi_create_object(env,&result));
    if(e.received<e.sent) e.receive(env,result);
    else {
      NV_ENC_PIC_PARAMS eos{};
      eos.version=NV_ENC_PIC_PARAMS_VER; eos.encodePicFlags=NV_ENC_PIC_FLAG_EOS;
      e.nv(e.fn.nvEncEncodePicture(e.session,&eos),"EOS");
      number(env,result,"count",e.received);
      encoder.reset();
    }
    return result;
  } catch(const std::exception& error) {
    napi_throw_error(env,"osr-drain",error.what()); return nullptr;
  }
}
napi_value abortExport(napi_env env,napi_callback_info info) {
  encoder.reset();
  return nullptr;
}
}
NAPI_MODULE_INIT() {
  napi_property_descriptor properties[] = {
    {"acquire",nullptr,acquire,nullptr,nullptr,nullptr,napi_default,nullptr},
    {"submit",nullptr,submitOwned,nullptr,nullptr,nullptr,napi_default,nullptr},
    {"drain",nullptr,drain,nullptr,nullptr,nullptr,napi_default,nullptr},
    {"abort",nullptr,abortExport,nullptr,nullptr,nullptr,napi_default,nullptr}
  };
  if(napi_define_properties(env,exports,4,properties)!=napi_ok) return nullptr;
  return exports;
}
