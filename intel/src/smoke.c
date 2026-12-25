#include "frames.h"
int main(void){
 if(start_encoder(3840,2160,2,18,60)<0){fprintf(stderr,"%s\n",problem);return 1;}
 printf("device: %s\n",e.deviceName);
 FILE *out=fopen("smoke.h264","wb");
 ID3D11RenderTargetView *rt=NULL;
 if(FAILED(ID3D11Device_CreateRenderTargetView(e.device,(ID3D11Resource*)e.rgb,NULL,&rt)))return 2;
 unsigned char *p;unsigned size;
 for(unsigned n=0;;n++){
  if(n<64){
   FLOAT color[4]={n/64.0f,0.33f,0.1f,1.0f};
   ID3D11DeviceContext_ClearRenderTargetView(e.context,rt,color);e.copied=1;
  }
  if(get_packet(n>=64,&p,&size)<0){fprintf(stderr,"%s\n",problem);return 3;}
  if(size)fwrite(p,1,size,out);
  else if(n>=64)break;
 }
 fclose(out);RELEASE(rt);
 printf("Submitted=%u, packets=%u\n",e.submitted,e.synced);
 stop_encoder();
 return 0;
}
