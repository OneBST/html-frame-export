#include "frames.h"
// Dynamically resolve the small stable Node-API surface from the host.
// No version-specific Electron or Node import library is needed on Win64.
typedef void *Env,*Value,*Info;
typedef Value (*Callback)(Env,Info);
static int (*napi_get_cb_info)(Env,Info,size_t*,Value*,Value*,void**);
static int (*napi_throw_error)(Env,const char*,const char*);
static int (*napi_get_value_uint32)(Env,Value,uint32_t*);
static int (*napi_get_buffer_info)(Env,Value,void**,size_t*);
static int (*napi_create_buffer_copy)(Env,size_t,const void*,void**,Value*);
static int (*napi_create_uint32)(Env,uint32_t,Value*);
static int (*napi_create_string_utf8)(Env,const char*,size_t,Value*);
static int (*napi_create_function)(Env,const char*,size_t,Callback,void*,Value*);
static int (*napi_set_named_property)(Env,Value,const char*,Value);
static Value error(Env env,const char *message){
 napi_throw_error(env,NULL,message);return NULL;
}
static Value start(Env env,Info info){
 size_t argc=5;Value a[5],ret;uint32_t n[5];
 if(napi_get_cb_info(env,info,&argc,a,NULL,NULL)||argc!=5)return error(env,"start(w,h,scale,quality,fps)");
 for(int i=0;i<5;i++)if(napi_get_value_uint32(env,a[i],n+i))return error(env,"Integer expected");
 if(start_encoder(n[0],n[1],n[2],n[3],n[4])<0){stop_encoder();return error(env,problem);}
 if(napi_create_string_utf8(env,e.deviceName,strlen(e.deviceName),&ret))return error(env,"Failed to return adapter name");
 return ret;
}
static Value take(Env env,Info info){
 size_t argc=2;Value a[2],ret;uint32_t id;
 void *p=NULL;size_t size=0;
 if(napi_get_cb_info(env,info,&argc,a,NULL,NULL)||argc!=2||napi_get_buffer_info(env,a[0],&p,&size)||size!=sizeof(HANDLE)||napi_get_value_uint32(env,a[1],&id)||id>0xffffffu)return error(env,"Invalid texture or frame ID");
 HANDLE tex=NULL;memcpy(&tex,p,sizeof tex);unsigned observed=0;
 if(acquire(tex,id,&observed)<0)return error(env,problem);
 if(napi_create_uint32(env,observed,&ret))return error(env,"Failed to return marker");
 return ret;
}
static Value step(Env env,int flush){
 unsigned char *data=NULL;unsigned size=0;
 if(get_packet(flush,&data,&size)<0)return error(env,problem);
 if(!size)return NULL;
 Value ret;if(napi_create_buffer_copy(env,size,data,NULL,&ret))return error(env,"Packet copy failed");
 return ret;
}
static Value submit(Env env,Info info){return step(env,0);}
static Value drain(Env env,Info info){return step(env,1);}
static Value close_encoder(Env env,Info info){stop_encoder();return NULL;}
#define BIND(f) f=(__typeof__(f))GetProcAddress(mod,#f);if(!f){fprintf(stderr,"Missing " #f "\n");return NULL;}
#define METHOD(f) if(napi_create_function(env,#f,sizeof(#f)-1,f,NULL,&v)||napi_set_named_property(env,exports,#f,v))return error(env,"Could not register " #f)
__declspec(dllexport) int32_t node_api_module_get_api_version_v1(void){return 8;}
__declspec(dllexport) Value napi_register_module_v1(Env env,Value exports){
 HMODULE mod=GetModuleHandleW(NULL);Value v;
 BIND(napi_get_cb_info) BIND(napi_throw_error) BIND(napi_get_value_uint32)
 BIND(napi_get_buffer_info) BIND(napi_create_buffer_copy) BIND(napi_create_uint32)
 BIND(napi_create_string_utf8) BIND(napi_create_function) BIND(napi_set_named_property)
 METHOD(start);METHOD(take);METHOD(submit);METHOD(drain);METHOD(close_encoder);return exports;
}
